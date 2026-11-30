//! Install an audited Blender export with its original projection surface.

use crate::document_png::open_raster;
use crate::file_hash::{digest_hex, HashWriter};
use crate::glb_binary::{split_glb, write_glb};
use crate::glb_registration::{field, set, Object};
use crate::glb_surface_cache::{digest_file, member, write_json};
use crate::glb_topology::write_model_topology;
use crate::legacy_gltf::LegacyGlb;
use crate::legacy_uv_audit::{verify_uv, AuditInput};
use crate::legacy_viewport::verified_viewport_uv;
use crate::registered_glb::RegisteredGlb;
use indexmap::IndexMap;
use serde::{Deserialize, Deserializer, Serialize};
use serde_json::{json, value::RawValue, Value};
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::fs::{self, File};
use std::io;
use std::path::{Path, PathBuf};

type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;
const BAD_COORDS: &str = "无法保留原涂装 UV 和材质的纹理坐标";

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Config {
    input: PathBuf,
    out: PathBuf,
    source: Source,
    source_sha256: String,
    base: Box<RawValue>,
    baseline: Option<PathBuf>,
    baseline_sha256: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Source {
    review_source: PathBuf,
    base_image: PathBuf,
    cache_run: PathBuf,
    bundle: PathBuf,
    material: String,
    files: HashMap<PathBuf, String>,
}

impl Source {
    fn check(&self, path: &Path, digest: String) -> Result<()> {
        if self.files.get(path) != Some(&digest) {
            let name = path
                .file_name()
                .unwrap_or(path.as_os_str())
                .to_string_lossy();
            return Err(format!("旧工程的登记文件缺失或指纹变化：{name}").into());
        }
        Ok(())
    }

    fn read(&self, path: &Path) -> Result<Vec<u8>> {
        let data = fs::read(path)?;
        self.check(path, digest_hex(Sha256::digest(&data)))?;
        Ok(data)
    }

    fn copy(&self, path: &Path, output: &Path) -> Result<()> {
        io::copy(&mut File::open(path)?, &mut File::create(output)?)?;
        // Check the exact bytes that will be published with the new project.
        self.check(path, digest_file(output)?)
    }
}

#[derive(Deserialize)]
struct Slot {
    name: String,
    file: String,
}

#[derive(Deserialize, Serialize)]
pub(crate) struct Design {
    #[serde(default, deserialize_with = "legacy_flag")]
    pub(crate) flip_u: bool,
    #[serde(default, deserialize_with = "legacy_flag")]
    pub(crate) flip_v: bool,
}

fn legacy_flag<'de, D: Deserializer<'de>>(source: D) -> std::result::Result<bool, D::Error> {
    Ok(match Value::deserialize(source)? {
        Value::Null => false,
        Value::Bool(value) => value,
        Value::Number(value) => value.as_f64().is_some_and(|value| value != 0.0),
        Value::String(value) => !value.is_empty(),
        Value::Array(value) => !value.is_empty(),
        Value::Object(value) => !value.is_empty(),
    })
}

fn projection_options(source: &Source, report: &Object, audit: &AuditInput) -> Result<Object> {
    let mut settings: Object =
        serde_json::from_slice(&source.read(&source.cache_run.join("resolved_config.json"))?)?;
    let views: Vec<String> = field(report, "view_names")?.ok_or("旧表面缺少登记的投影视角")?;
    let designs: IndexMap<String, Design> =
        field(&settings, "designs")?.ok_or("旧表面缺少投影设置")?;
    if !designs.contains_key("top") || !designs.keys().eq(&views) {
        return Err("旧表面的投影视角与登记不一致".into());
    }
    settings.retain(|key, _| {
        matches!(
            key.as_str(),
            "mode"
                | "angle_margin"
                | "min_projection_cos"
                | "grazing_cos"
                | "projection_exclude_objects"
                | "projection_exclude_regions"
                | "projection_exclude_materials"
                | "guide"
        )
    });
    set(&mut settings, "designs", designs)?;
    set(&mut settings, "registered_objects", &audit.objects)?;
    Ok(settings)
}

fn swap_coordinate(object: &mut Object, channel: u32, default: Option<u32>) -> Result<()> {
    match field::<u32>(object, "texCoord")?.or(default) {
        Some(0) => set(object, "texCoord", channel),
        Some(value) if value == channel => set(object, "texCoord", 0),
        _ => Ok(()),
    }
}

fn remap_textures(material: &mut Object, channel: u32) -> Result<()> {
    for (key, raw) in material {
        if key == "extras" || !raw.get().starts_with('{') {
            continue;
        }
        let mut item: Object = serde_json::from_str(raw.get())?;
        if key.ends_with("Texture") && item.contains_key("index") {
            swap_coordinate(&mut item, channel, Some(0))?;
            if let Some(mut extensions) = field::<Object>(&item, "extensions")? {
                if let Some(mut transform) = field::<Object>(&extensions, "KHR_texture_transform")?
                {
                    swap_coordinate(&mut transform, channel, None)?;
                    set(&mut extensions, "KHR_texture_transform", transform)?;
                    set(&mut item, "extensions", extensions)?;
                }
            }
        } else {
            remap_textures(&mut item, channel)?;
        }
        *raw = serde_json::value::to_raw_value(&item)?;
    }
    Ok(())
}

fn swap_uv(metadata: &[u8], material: &str, channel: u32) -> Result<Vec<u8>> {
    let mut scene: Object = serde_json::from_slice(metadata)?;
    let mut materials: Vec<Object> = field(&scene, "materials")?.ok_or(BAD_COORDS)?;
    let mut matching = vec![false; materials.len()];
    for (slot, selected) in materials.iter_mut().zip(&mut matching) {
        let extras: Object = field(slot, "extras")?.unwrap_or_default();
        let name: Option<String> = field(&extras, "sourceMaterial")?;
        let name = name.or(field(slot, "name")?);
        if name.as_deref() == Some(material) {
            *selected = true;
            remap_textures(slot, channel)?;
        }
    }
    if !matching.contains(&true) {
        return Err(BAD_COORDS.into());
    }
    let uv = format!("TEXCOORD_{channel}");
    let mut meshes: Vec<Object> = field(&scene, "meshes")?.ok_or(BAD_COORDS)?;
    for mesh in &mut meshes {
        let mut primitives: Vec<Object> = field(mesh, "primitives")?.ok_or(BAD_COORDS)?;
        for primitive in &mut primitives {
            if !field::<usize>(primitive, "material")?
                .is_some_and(|slot| matching.get(slot) == Some(&true))
            {
                continue;
            }
            let mut attributes: Object = field(primitive, "attributes")?.ok_or(BAD_COORDS)?;
            let authored = attributes.get(&uv).ok_or(BAD_COORDS)?.clone();
            let default = attributes.get_mut("TEXCOORD_0").ok_or(BAD_COORDS)?;
            let default = std::mem::replace(default, authored);
            attributes.insert(uv.clone(), default);
            set(primitive, "attributes", attributes)?;
        }
        set(mesh, "primitives", primitives)?;
    }
    set(&mut scene, "meshes", meshes)?;
    set(&mut scene, "materials", materials)?;
    Ok(serde_json::to_vec(&scene)?)
}

pub fn install_legacy_glb(config_path: &Path) -> Result<()> {
    install(serde_json::from_slice(&fs::read(config_path)?)?)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct MigrationRequest {
    scratch: PathBuf,
    source: Source,
    source_sha256: String,
    base: Box<RawValue>,
    baseline: Option<PathBuf>,
    baseline_sha256: Option<String>,
}

pub struct LegacyMigration {
    config: Config,
    capture: PathBuf,
}

impl LegacyMigration {
    pub fn prepare(request: &str) -> Result<Self> {
        let MigrationRequest {
            scratch,
            source,
            source_sha256,
            base,
            baseline,
            baseline_sha256,
        } = serde_json::from_str(request)?;
        let report: Object =
            serde_json::from_slice(&source.read(&source.cache_run.join("geometry_report.json"))?)?;
        let before: Option<String> = field(&report, "uv_before_sha256")?;
        if field::<bool>(&report, "uv_unchanged")? != Some(true)
            || !before.as_deref().is_some_and(|digest| {
                digest.len() == 64
                    && digest
                        .bytes()
                        .all(|byte| matches!(byte, b'0'..=b'9' | b'a'..=b'f'))
            })
            || field::<String>(&report, "uv_after_sha256")? != before
        {
            return Err("旧工程的原 UV 尚未通过登记校验".into());
        }
        let settings: Box<RawValue> =
            serde_json::from_slice(&source.read(&source.cache_run.join("resolved_config.json"))?)?;
        let input = scratch.join("converted");
        let out = scratch.join("registration");
        let capture = scratch.join("blend-input.json");
        write_json(
            &capture,
            json!({
                "source": source.review_source, "out": input, "material": source.material,
                "settings": settings,
            }),
        )?;
        Ok(Self {
            config: Config {
                input,
                out,
                source,
                source_sha256,
                base,
                baseline,
                baseline_sha256,
            },
            capture,
        })
    }

    pub fn capture(&self) -> &Path {
        &self.capture
    }

    pub fn finish(self) -> Result<()> {
        fs::create_dir(&self.config.out)?;
        install(self.config)
    }
}

fn install(config: Config) -> Result<()> {
    let Config {
        input,
        out,
        source,
        source_sha256,
        base,
        baseline,
        baseline_sha256,
    } = config;
    let mut audit: AuditInput =
        serde_json::from_slice(&fs::read(input.join("migration-source.json"))?)?;
    verified_viewport_uv(&source.review_source, &source_sha256, &input)?;
    let legacy_digest = digest_file(&input.join("migration-uv.bin"))?;
    let mut raw = fs::read(input.join("model.glb"))?;
    let mut raw_digest = digest_hex(Sha256::digest(&raw));
    if let Some(expected) = baseline_sha256.filter(|digest| digest != &raw_digest) {
        let cached = baseline.ok_or("无法确认旧建模记录的网格编号；原工程未修改")?;
        raw = fs::read(cached)?;
        raw_digest = digest_hex(Sha256::digest(&raw));
        if raw_digest != expected {
            return Err("无法确认旧建模记录的网格编号；原工程未修改".into());
        }
    }
    let glb = LegacyGlb::parse(&raw)?;
    let verified = verify_uv(
        &glb,
        &audit,
        &fs::read(input.join("migration-triangles.bin"))?,
        &source.material,
    )?;
    let named: std::collections::HashSet<_> = glb
        .scene
        .nodes
        .iter()
        .filter(|node| node.mesh.is_some())
        .filter_map(|node| node.name.as_deref())
        .collect();
    audit
        .render_visibility
        .retain(|name, _| named.contains(name.as_str()));
    let cache = &source.cache_run;
    let guides = &source.bundle;
    let mut report: Object =
        serde_json::from_slice(&source.read(&cache.join("geometry_report.json"))?)?;
    let legacy = legacy_digest.as_str();
    if field::<bool>(&report, "uv_unchanged")? != Some(true)
        || field::<String>(&report, "uv_before_sha256")?.as_deref() != Some(legacy)
        || field::<String>(&report, "uv_after_sha256")?.as_deref() != Some(legacy)
    {
        return Err("旧表面缓存与原 UV 指纹不一致".into());
    }
    let slots: Vec<Slot> = field(&report, "materials")?.ok_or("旧表面缺少材质登记")?;
    let slot = slots
        .iter()
        .find(|slot| slot.name == source.material)
        .ok_or("旧表面缺少当前材质")?;
    let stem = member(&slot.file)?;
    let options = projection_options(&source, &report, &audit)?;
    let cameras: Box<RawValue> =
        serde_json::from_slice(&source.read(&guides.join("cameras.json"))?)?;

    let final_path = out.join("model.glb");
    let (data, digest) = if verified.channel == 0 {
        fs::write(&final_path, &raw)?;
        (raw, raw_digest.clone())
    } else {
        let (metadata, binary) = split_glb(&raw).map_err(|_| "迁移模型不是有效 GLB")?;
        write_glb(
            &final_path,
            &swap_uv(metadata, &source.material, verified.channel)?,
            binary,
        )?;
        drop(raw);
        let data = fs::read(final_path)?;
        let digest = digest_hex(Sha256::digest(&data));
        (data, digest)
    };
    let model = RegisteredGlb::parse(&data)?;
    let uv = model.uv_digest()?;
    let vertices = model.plan.primitives.iter().try_fold(0, |count, part| {
        model
            .primitive(part)
            .map(|mesh| count + mesh.positions.shape.count)
    })?;

    let base_path = out.join("base.png");
    source.copy(&source.base_image, &base_path)?;
    let mut png = open_raster(base_path).map_err(|_| "旧登记工程的底图不是有效 PNG")?;
    let (width, height) = png.info().size();
    if crate::glb_image::checked_size(width, height).is_err() || png.finish().is_err() {
        return Err("旧登记工程的底图不是有效 PNG".into());
    }
    let save_cache = out.join("surface/cache");
    let save_guides = out.join("surface/guides");
    fs::create_dir_all(save_cache.join("mapping"))?;
    fs::create_dir_all(save_guides.join("top"))?;
    source.copy(
        &cache.join("mapping").join(format!("{stem}.npz")),
        &save_cache.join("mapping/surface.npz"),
    )?;
    for file in ["mapping/faces.npz", "mapping/edges.npz"] {
        source.copy(&cache.join(file), &save_cache.join(file))?;
    }
    for file in [
        "surfaces.npz",
        "top/receiver.png",
        "top/protected.png",
        "top/silhouette.png",
    ] {
        source.copy(&guides.join(file), &save_guides.join(file))?;
    }
    report.shift_remove("blender");
    set(
        &mut report,
        "materials",
        json!([{"name": source.material, "file": "surface"}]),
    )?;
    set(&mut report, "legacy_uv_sha256", legacy)?;
    set(&mut report, "uv_before_sha256", &uv)?;
    set(&mut report, "uv_after_sha256", &uv)?;
    set(&mut report, "engine", "migrated-glb")?;
    write_json(&save_cache.join("geometry_report.json"), report)?;
    write_json(&save_cache.join("resolved_config.json"), &options)?;
    write_json(&save_guides.join("cameras.json"), &cameras)?;
    // Serialize the ordered view map directly so subsequent cache rebuilds see the same order.
    #[derive(Serialize)]
    struct Registration<'a> {
        cameras: &'a RawValue,
        settings: &'a Object,
    }
    write_json(
        &out.join("registration.json"),
        Registration {
            cameras: &cameras,
            settings: &options,
        },
    )?;
    write_model_topology(&model, &digest, &out.join("topology.json"))?;
    write_json(
        &out.join("metadata.json"),
        json!({
            "source_sha256": digest, "uv_before": uv, "uv_after": uv, "uv_unchanged": true,
            "legacySurface": true, "legacyUvSha256": legacy, "legacyModelSha256": source_sha256,
            "rawGlbSha256": raw_digest, "verifiedTriangles": verified.triangles,
            "render_visibility": audit.render_visibility, "mesh_count": model.plan.primitives.len(),
            "vertex_count": vertices, "material": source.material, "base": base
        }),
    )
}

pub fn copy_migrated_assets(config: &Path, destination: &Path) -> Result<()> {
    #[derive(Deserialize)]
    struct Asset {
        file: String,
    }
    #[derive(Deserialize)]
    struct Request {
        source: PathBuf,
        assets: IndexMap<String, Asset>,
    }

    let request: Request = serde_json::from_reader(io::BufReader::new(File::open(config)?))?;
    for (id, asset) in request.assets {
        let valid_id = id.len() == 64
            && id
                .bytes()
                .all(|byte| matches!(byte, b'0'..=b'9' | b'a'..=b'f'));
        let name = format!("paint-{id}.png");
        if !valid_id || asset.file != name {
            return Err("旧工程素材登记无效".into());
        }
        let mut input = File::open(request.source.join(&name))?;
        let output = File::create_new(destination.join(name))?;
        let mut verified = HashWriter::new(output);
        io::copy(&mut input, &mut verified)?;
        if verified.finish()? != id {
            return Err("迁移时涂装素材指纹变化".into());
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn legacy_projection_flags_keep_view_order_and_original_truthiness() {
        let views: IndexMap<String, Design> = serde_json::from_str(
            r#"{"top":{"flip_u":true,"image":"legacy-path"},"left":{"flip_u":1,"flip_v":0},"back":{"flip_v":null}}"#,
        ).unwrap();
        assert_eq!(
            serde_json::to_string(&views).unwrap(),
            r#"{"top":{"flip_u":true,"flip_v":false},"left":{"flip_u":true,"flip_v":false},"back":{"flip_u":false,"flip_v":false}}"#
        );
    }

    #[test]
    fn secondary_paint_uv_preserves_default_and_transformed_texture_sampling() {
        let scene = json!({
            "materials": [
                {"name": "GLB 名称", "extras": {"sourceMaterial": "旧材质"},
                    "pbrMetallicRoughness": {"baseColorTexture": {"index": 0},
                        "metallicRoughnessTexture": {"index": 1, "texCoord": 2}},
                    "normalTexture": {"index": 2, "texCoord": 0, "extensions": {
                        "KHR_texture_transform": {"offset": [0.1, 0.2], "texCoord": 2}
                    }},
                    "extensions": {"KHR_materials_clearcoat": {
                        "clearcoatTexture": {"index": 3, "texCoord": 1}
                    }}},
                {"name": "另一个材质", "emissiveTexture": {"index": 1}}
            ],
            "meshes": [{"primitives": [
                {"material": 0, "attributes": {"POSITION": 0, "TEXCOORD_0": 1, "TEXCOORD_1": 2, "TEXCOORD_2": 3}},
                {"material": 1, "attributes": {"POSITION": 0, "TEXCOORD_0": 1, "TEXCOORD_2": 3}}
            ]}]
        });
        let bytes = serde_json::to_vec(&scene).unwrap();
        let migrated: Value =
            serde_json::from_slice(&swap_uv(&bytes, "旧材质", 2).unwrap()).unwrap();
        let slot = &migrated["materials"][0];
        assert_eq!(
            slot["pbrMetallicRoughness"]["baseColorTexture"]["texCoord"],
            2
        );
        assert_eq!(
            slot["pbrMetallicRoughness"]["metallicRoughnessTexture"]["texCoord"],
            0
        );
        assert_eq!(slot["normalTexture"]["texCoord"], 2);
        assert_eq!(
            slot["normalTexture"]["extensions"]["KHR_texture_transform"],
            json!({"offset":[0.1,0.2],"texCoord":0})
        );
        assert_eq!(slot["extensions"], scene["materials"][0]["extensions"]);
        let parts = &migrated["meshes"][0]["primitives"];
        assert_eq!(
            parts[0]["attributes"],
            json!({"POSITION":0,"TEXCOORD_0":3,"TEXCOORD_1":2,"TEXCOORD_2":1})
        );
        assert_eq!(parts[1], scene["meshes"][0]["primitives"][1]);
        assert_eq!(migrated["materials"][1], scene["materials"][1]);
        assert!(swap_uv(&bytes, "旧材质", 3).is_err());
    }
}
