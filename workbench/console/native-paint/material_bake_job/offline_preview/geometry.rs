//! Resolve a registered GLB atlas, building missing native caches in isolation.
use super::{LiveFiles, Result, Source};
use crate::{file_hash, model_cache_report, model_surface_key};
use indexmap::IndexMap;
use serde::Deserialize;
use serde_json::json;
use std::{fs, path::Path};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Inputs {
    // Order participates in the identity used by the browser.
    files: IndexMap<String, String>,
    uv_sha256: Option<String>,
}

fn verify_cache(path: &Path, expected: &str, verified: &mut LiveFiles) -> Result<()> {
    let members =
        model_cache_report::checked_files(&fs::read(path.join("report.json"))?, None, expected)?;
    for name in [
        "cache/geometry_report.json",
        "cache/mapping/surface.npz",
        "cache/mapping/faces.npz",
        "guides/surfaces.npz",
    ] {
        if !members.contains_key(name) {
            return Err("模型缓存清单不完整".into());
        }
    }
    for (name, sha) in members {
        verified.check(&path.join(name), &sha)?;
    }
    Ok(())
}

// A cache miss may only create a new directory owned by this data root. The
// registered model and any existing surface remain read-only on this path.
struct CacheBuild<'a> {
    tools: &'a Path,
    source: &'a Source,
    model: &'a Path,
    expected: &'a str,
    inputs: &'a Inputs,
}

impl CacheBuild<'_> {
    fn create(&self, destination: &Path, verified: &mut LiveFiles) -> Result<bool> {
        let Some(folder) = self.model.parent() else {
            return Ok(false);
        };
        let Some(uv) = &self.inputs.uv_sha256 else {
            return Ok(false);
        };
        if !self.tools.is_file()
            || self
                .model
                .file_name()
                .is_none_or(|name| name != "model.glb")
            || !crate::registration_files::CORE_FILES.iter().all(|name| {
                folder
                    .join(name)
                    .to_str()
                    .is_some_and(|key| self.inputs.files.contains_key(key))
            })
        {
            return Ok(false);
        }
        let metadata = fs::read(folder.join("metadata.json"))?;
        if crate::registered_viewport::check(&metadata, self.expected)?.uv_before != uv {
            return Err("GLB UV 指纹与登记记录不一致".into());
        }
        let parent = destination.parent().ok_or("缓存目录无效")?;
        fs::create_dir_all(parent)?;
        if parent.canonicalize()? != parent || destination.try_exists()? {
            return Ok(false);
        }
        let stage = crate::glb_surface_cache::StageDir::create(parent, ".preview-")?;
        let output = stage.0.join("surface");
        fs::create_dir(&output)?;
        let config = stage.0.join("request.json");
        let source = self.source;
        let request = json!({
            "source":{
                "format":"glb", "reviewSource":self.model, "files":self.inputs.files,
                "bundle":source.bundle,"cacheRun":source.cache_run,
                "uvSha256":uv, "material":source.material
            },
            "model":self.model, "modelSha256":self.expected, "out":output
        });
        fs::write(&config, serde_json::to_vec(&request)?)?;
        // The exact worker whose hash participates in the cache key must do the build.
        let result = std::process::Command::new(self.tools)
            .arg("glb-surface")
            .arg(&config)
            .output()?;
        if !result.status.success() {
            return Err(format!(
                "生成模型表面失败：{}",
                String::from_utf8_lossy(&result.stderr).trim()
            )
            .into());
        }
        verify_cache(&output, self.expected, verified)?;
        for (file, sha) in &self.inputs.files {
            verified.check(Path::new(file), sha)?;
        }
        fs::write(output.join("build.log"), result.stdout)?;
        fs::rename(output, destination)?;
        Ok(true)
    }
}

pub(super) fn cached_source(
    data: &Path,
    tools: &Path,
    source: &mut Source,
    inputs: &Inputs,
    secondary: bool,
    verified: &mut LiveFiles,
) -> Result<bool> {
    let Some(model) = source.review_source.as_deref() else {
        return Ok(false);
    };
    let files = &inputs.files;
    let expected = model
        .to_str()
        .and_then(|key| files.get(key))
        .ok_or("工程缺少模型指纹")?;
    let Some(folder) = source.cache_run.parent() else {
        return Ok(false);
    };
    let local = folder != data && folder.starts_with(data);
    let path =
        match model_surface_key::model_geometry_cache_kind(false, secondary, true, false, local) {
            1 => {
                let Some(registration) = model.parent() else {
                    return Ok(false);
                };
                if registration.parent() != Some(data.join("model-sources").as_path())
                    || folder != registration.join("surface")
                {
                    return Ok(false);
                }
                folder.to_owned()
            }
            2 => {
                if !tools.is_file() {
                    return Ok(false);
                }
                let worker = file_hash::file_sha256(tools)?;
                let key = model_surface_key::surface_key(
                    &source.material,
                    files.iter().collect::<Vec<_>>(),
                    None,
                    &[&worker],
                )?;
                data.join("model-geometry").join(key)
            }
            _ => return Ok(false),
        };
    for (file, sha) in files {
        verified.check(Path::new(file), sha)?;
    }
    if path.join("report.json").try_exists()? {
        verify_cache(&path, expected, verified)?;
    } else {
        let build = CacheBuild {
            tools,
            source,
            model,
            expected,
            inputs,
        };
        if !build.create(&path, verified)? {
            return Ok(false);
        }
    }
    source.cache_run = path.join("cache");
    source.bundle = path.join("guides");
    Ok(true)
}
