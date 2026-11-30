//! Validate Blender's exported viewport without loading the source scene into memory.

use crate::file_hash::sha256_reader;
use crate::glb_registration::{set, Object};
use crate::glb_surface_cache::write_json;
use indexmap::IndexMap;
use serde::Deserialize;
use serde_json::json;
use std::fs::{self, File};
use std::io::Read;
use std::path::{Path, PathBuf};

type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Config {
    source: PathBuf,
    source_sha256: String,
    out: PathBuf,
    destination: PathBuf,
    material: Option<String>,
}

pub(crate) struct LegacyUvStreams {
    before: PathBuf,
    after: PathBuf,
}

impl LegacyUvStreams {
    pub(crate) fn new(folder: &Path, name: &str) -> Self {
        Self {
            before: folder.join(format!("{name}-uv-before.bin")),
            after: folder.join(format!("{name}-uv-after.bin")),
        }
    }

    pub(crate) fn verify(&self, changed: &str) -> Result<String> {
        let before = sha256_reader(File::open(&self.before)?)?;
        let after = sha256_reader(File::open(&self.after)?)?;
        if before != after {
            return Err(changed.into());
        }
        Ok(before)
    }

    pub(crate) fn remove(self) -> Result<()> {
        fs::remove_file(self.before)?;
        fs::remove_file(self.after)?;
        Ok(())
    }

    pub(crate) fn fill_report(report: &mut Object, uv: &str) -> Result<()> {
        set(report, "uv_before_sha256", uv)?;
        set(report, "uv_after_sha256", uv)?;
        set(report, "uv_unchanged", true)
    }
}

pub(crate) fn verified_viewport_uv(
    source: &Path,
    expected: &str,
    exported: &Path,
) -> Result<String> {
    if sha256_reader(File::open(source)?)? != expected {
        return Err("旧模型文件在导出时变化".into());
    }
    LegacyUvStreams::new(exported, "viewport").verify("旧模型的原 UV 在导出时变化")
}

pub fn finish_legacy_viewport(config: &Path) -> Result<()> {
    publish_viewport(config, || Ok(()))
}

pub(crate) fn publish_viewport(
    config: &Path,
    before_publish: impl FnOnce() -> std::io::Result<()>,
) -> Result<()> {
    let config: Config = serde_json::from_slice(&fs::read(config)?)?;
    let uv = verified_viewport_uv(&config.source, &config.source_sha256, &config.out)?;
    let model = config.out.join("model.glb");
    let mut file = File::open(&model)?;
    let mut header = [0; 12];
    file.read_exact(&mut header)?;
    if &header[..8] != b"glTF\x02\0\0\0"
        || u64::from(u32::from_le_bytes(header[8..].try_into().unwrap())) != file.metadata()?.len()
    {
        return Err("导出的旧工程视口 GLB 无效".into());
    }
    drop(file);
    let mut metadata: Object =
        serde_json::from_slice(&fs::read(config.out.join("viewport-scene.json"))?)?;
    if let Some(slots) = metadata.shift_remove("material_slots") {
        let target = config.material.as_deref().ok_or("视口缺少登记的目标材质")?;
        let mut counts = IndexMap::<String, usize>::new();
        for name in serde_json::from_str::<Vec<String>>(slots.get())? {
            *counts.entry(name).or_default() += 1;
        }
        let materials: Vec<_> = counts.into_iter().map(|(name, objects)| {
            json!({"target": name == target, "name": name, "objects": objects})
        }).collect();
        set(&mut metadata, "materials", materials)?;
    }
    set(&mut metadata, "source_sha256", config.source_sha256)?;
    set(&mut metadata, "uv_before", &uv)?;
    set(&mut metadata, "uv_after", &uv)?;
    set(&mut metadata, "uv_unchanged", true)?;
    set(&mut metadata, "source_saved", false)?;
    set(&mut metadata, "limits", [
        "Viewport uses supported source PBR properties and textures; engine-specific shaders may differ.",
        "Target color uses the original UV texture or a completed bake, not a live planar projection.",
    ])?;
    let report = config.out.join("metadata.json");
    write_json(&report, metadata)?;
    fs::create_dir_all(&config.destination)?;
    before_publish()?;
    fs::rename(model, config.destination.join("model.glb"))?;
    // Readers use this file as the readiness marker for the verified model.
    fs::rename(report, config.destination.join("metadata.json"))?;
    Ok(())
}
