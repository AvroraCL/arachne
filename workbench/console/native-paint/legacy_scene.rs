//! Publish a verified cache for an edited Blender scene.

use crate::glb_surface_cache::{
    collect_hashes, digest_file, member, read_json, remove_existing, stage, write_json,
};
use crate::legacy_atlas::build_legacy_atlases;
use serde::Deserialize;
use serde_json::json;
use std::collections::{BTreeMap, HashMap};
use std::fs;
use std::path::{Component, Path, PathBuf};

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
    material: String,
    files: HashMap<PathBuf, String>,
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

    pub fn finish(&self) -> Result<()> {
        stage("校验原 UV 与保护区")?;
        let before = self.out.join("scene-uv-before.bin");
        let after = self.out.join("scene-uv-after.bin");
        let uv = digest_file(&before)?;
        if digest_file(&after)? != uv {
            return Err("建模过程改变了原 UV".into());
        }
        let cache = self.out.join("cache");
        let baseline: Geometry = read_json(&self.source.cache_run.join("geometry_report.json"))?;
        let rebuilt: Geometry = read_json(&cache.join("geometry_report.json"))?;
        if !baseline.uv_unchanged
            || !rebuilt.uv_unchanged
            || baseline.uv_after_sha256 != baseline.uv_before_sha256
            || rebuilt.uv_after_sha256 != baseline.uv_before_sha256
            || rebuilt.uv_before_sha256 != baseline.uv_before_sha256
        {
            return Err("重建映射与登记模型的原 UV 不一致".into());
        }
        let atlas = baseline.atlas(&self.source.cache_run, &self.source.material)?;
        build_legacy_atlases(&cache, Some((&self.source.material, &atlas)))?;

        let model = digest_file(&self.out.join("model.blend"))?;
        let mut files = BTreeMap::from([("model.blend".to_string(), model.clone())]);
        for folder in [cache, self.out.join("guides")] {
            collect_hashes(&self.out, &folder, &mut files)?;
        }
        let source = self.verify_source()?;
        fs::remove_file(before)?;
        fs::remove_file(after)?;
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
