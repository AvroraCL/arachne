//! Publish a verified cache for an edited Blender scene.

use crate::blender_json::return_plan;
use crate::glb_registration::{set, Object};
use crate::glb_surface_cache::{
    collect_hashes, digest_file, member, read_json, remove_existing, stage, write_json,
};
use crate::legacy_atlas::build_legacy_atlases;
use crate::legacy_guides::build_legacy_guides;
use crate::legacy_viewport::LegacyUvStreams;
use serde::{Deserialize, Serialize};
use serde_json::json;
use std::collections::{BTreeMap, HashMap};
use std::fs;
use std::path::{Component, Path, PathBuf};
use std::slice::from_raw_parts;

type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LegacyScene {
    source: Source,
    out: PathBuf,
    model_fingerprint: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Source {
    review_source: PathBuf,
    cache_run: PathBuf,
    bundle: PathBuf,
    material: String,
    files: HashMap<PathBuf, String>,
}

#[derive(Deserialize)]
struct CaptureRequest {
    request: PathBuf,
    objects: Vec<String>,
}

#[derive(Serialize)]
struct CaptureStage {
    folder: PathBuf,
    script: &'static str,
    stage: &'static str,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Published {
    source_sha256: String,
    model_fingerprint: Option<String>,
    uv_unchanged: bool,
    files: BTreeMap<PathBuf, String>,
}

#[derive(Deserialize)]
struct Geometry {
    uv_before_sha256: String,
    uv_after_sha256: String,
    uv_unchanged: bool,
    materials: Vec<Material>,
}

#[derive(Deserialize)]
struct Material {
    name: String,
    file: String,
}

impl Geometry {
    fn atlas(&self, cache: &Path, material: &str) -> Result<PathBuf> {
        let entry = self
            .materials
            .iter()
            .find(|entry| entry.name == material)
            .ok_or("旧表面缓存没有目标材质")?;
        Ok(cache
            .join("mapping")
            .join(format!("{}.npz", member(&entry.file)?)))
    }
}

impl LegacyScene {
    pub fn load(config: &Path) -> Result<Self> {
        read_json(config)
    }

    pub fn lock_path(&self) -> PathBuf {
        self.out.join(".build.lock")
    }

    fn verify_source(&self) -> Result<&str> {
        let file = &self.source.review_source;
        let digest = self.source.files.get(file).ok_or("原模型没有登记指纹")?;
        if digest_file(file)? != *digest {
            return Err("原模型指纹变化".into());
        }
        Ok(digest)
    }

    /// Under the cache lock, return false if another worker already published it.
    pub fn prepare(&self) -> Result<bool> {
        let source_sha256 = self.verify_source()?;
        let report = self.out.join("report.json");
        if let Ok(published) = read_json::<Published>(&report) {
            if published.source_sha256 == source_sha256
                && published.model_fingerprint == self.model_fingerprint
                && published.uv_unchanged
                && published.files.contains_key(Path::new("model.blend"))
                && published.files.iter().all(|(file, digest)| {
                    file.components()
                        .all(|part| matches!(part, Component::Normal(_)))
                        && digest_file(&self.out.join(file)).is_ok_and(|actual| actual == *digest)
                })
            {
                return Ok(false);
            }
        }
        for name in [
            "report.json",
            "report.json.tmp",
            "model.blend",
            "scene-uv-before.bin",
            "scene-uv-after.bin",
        ] {
            remove_existing(fs::remove_file(self.out.join(name)))?;
        }
        for name in ["cache", "guides"] {
            remove_existing(fs::remove_dir_all(self.out.join(name)))?;
        }
        Ok(true)
    }

    fn prepare_capture(&self, objects: &[String]) -> Result<Vec<CaptureStage>> {
        let participating: Vec<_> = objects
            .iter()
            .filter(|name| {
                let lower = name.to_lowercase();
                !["ground", "floor", "backdrop"]
                    .iter()
                    .any(|prefix| lower.starts_with(prefix))
            })
            .collect();
        let model = self.out.join("model.blend");
        let cameras = self.source.bundle.join("cameras.json");
        let camera_data = fs::read(&cameras)?;
        let mut stages = Vec::with_capacity(2);
        for (name, baseline, script, stage) in [
            (
                "cache",
                &self.source.cache_run,
                "geometry.py",
                "计算投影与遮挡",
            ),
            (
                "guides",
                &self.source.bundle,
                "prepare_guides.py",
                "更新视图引导",
            ),
        ] {
            let folder = self.out.join(name);
            let mut settings: Object = read_json(&baseline.join("resolved_config.json"))?;
            set(&mut settings, "model", &model)?;
            set(&mut settings, "camera_file", &cameras)?;
            set(&mut settings, "include_objects", &participating)?;
            if name == "cache" {
                set(&mut settings, "mapping_materials", [&self.source.material])?;
            }
            fs::create_dir(&folder)?;
            write_json(&folder.join("resolved_config.json"), settings)?;
            fs::write(folder.join("cameras.json"), &camera_data)?;
            stages.push(CaptureStage {
                folder,
                script,
                stage,
            });
        }
        Ok(stages)
    }

    pub fn finish(&self) -> Result<()> {
        stage("校验原 UV 与保护区")?;
        let streams = LegacyUvStreams::new(&self.out, "scene");
        let uv = streams.verify("建模过程改变了原 UV")?;
        let cache = self.out.join("cache");
        let baseline: Geometry = read_json(&self.source.cache_run.join("geometry_report.json"))?;
        if !baseline.uv_unchanged || baseline.uv_after_sha256 != baseline.uv_before_sha256 {
            return Err("重建映射与登记模型的原 UV 不一致".into());
        }
        let atlas = baseline.atlas(&self.source.cache_run, &self.source.material)?;
        build_legacy_atlases(
            &cache,
            Some((&self.source.material, &atlas, &baseline.uv_before_sha256)),
        )?;

        let guides = self.out.join("guides");
        build_legacy_guides(&guides)?;
        let model = digest_file(&self.out.join("model.blend"))?;
        let mut files = BTreeMap::from([("model.blend".to_string(), model.clone())]);
        for folder in [cache, guides] {
            collect_hashes(&self.out, &folder, &mut files)?;
        }
        let source = self.verify_source()?;
        streams.remove()?;
        let report = self.out.join("report.json.tmp");
        write_json(
            &report,
            json!({
                "sourceSha256": source, "modelFingerprint": self.model_fingerprint,
                "modelSha256": model, "uvUnchanged": true, "uvSha256": uv, "files": files
            }),
        )?;
        fs::rename(report, self.out.join("report.json"))?;
        Ok(())
    }
}

/// Stage inputs for Blender while its owning process holds the cache lock.
///
/// # Safety
/// Input contains length readable bytes. Size is writable and disjoint.
#[no_mangle]
pub unsafe extern "C" fn arachne_prepare_legacy_capture_v1(
    input: *const u8,
    length: usize,
    size: &mut usize,
) -> *mut u8 {
    let result = (|| {
        let request: CaptureRequest =
            serde_json::from_slice(unsafe { from_raw_parts(input, length) })?;
        LegacyScene::load(&request.request)?.prepare_capture(&request.objects)
    })();
    let response = match result {
        Ok(stages) => serde_json::to_vec(&stages),
        Err(error) => {
            serde_json::to_vec(&json!({"error": format!("准备旧模型投影缓存失败：{error}")}))
        }
    };
    return_plan(Ok(response), size)
}
