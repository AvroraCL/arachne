//! Assemble the editable ZIP members from the frozen project snapshot.

use crate::archive_json::is_digest;
use crate::compact_json::compact_json;
use crate::registration_fingerprint::{fingerprint, Source};
use indexmap::IndexMap;
use serde::{de::IgnoredAny, Deserialize, Serialize};
use serde_json::value::RawValue;
use serde_json::Value;
use crate::file_hash::digest_hex;
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, BTreeSet};
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};

pub(crate) const MANIFEST: &str = "editable/manifest.json";
pub(crate) const PROJECT_FORMAT: &str = "arachne-pbr-paint-project";
pub(crate) const PAINT_FIELDS: &[&str] = &[
    "base",
    "textureSets",
    "sourceMaterials",
    "objectNames",
    "objectShading",
    "assetLinks",
    "sceneCollections",
    "animation",
    "textureLayout",
    "sceneCursor",
    "renderCamera",
    "renderBookmarks",
    "renderAppearance",
    "renderLighting",
    "renderOptics",
    "renderPreset",
    "renderRegion",
    "renderViewLayers",
    "renderVisibility",
    "imageDocuments",
    "workingColorSpace",
    "baseChannels",
    "layers",
    "assets",
    "textFonts",
    "materials",
    "brushes",
    "drawingPalette",
    "materialGraph",
    "surfaceBindings",
    "uvTransfers",
];
pub(crate) const REGISTRATION: [(&str, u64); 4] = [
    ("model.glb", crate::capacity::MODEL_MIB as u64),
    ("base.png", 72),
    ("metadata.json", 1),
    ("registration.json", 1),
];
pub(crate) const SURFACE: [(&str, u64); 10] = [
    ("cache/geometry_report.json", 8),
    ("cache/resolved_config.json", 8),
    ("cache/mapping/surface.npz", 320),
    ("cache/mapping/faces.npz", 128),
    ("cache/mapping/edges.npz", 64),
    ("guides/cameras.json", 8),
    ("guides/surfaces.npz", 160),
    ("guides/top/receiver.png", 8),
    ("guides/top/protected.png", 8),
    ("guides/top/silhouette.png", 8),
];

const INVALID: &str = "涂装 ZIP 的可编辑清单无效";
type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;
type Fields<'a> = IndexMap<&'a str, &'a RawValue>;
type Files = BTreeMap<String, PathBuf>;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Config {
    pub(crate) snapshot: PathBuf,
    pub(crate) asset_root: PathBuf,
    pub(crate) out: PathBuf,
}

#[derive(Deserialize)]
struct Snapshot<'a> {
    #[serde(borrow)]
    name: &'a RawValue,
    revision: u64,
    source: ArchiveSource,
    #[serde(borrow)]
    modeling: Option<&'a RawValue>,
    composition: Option<Value>,
    #[serde(borrow)]
    paint: Fields<'a>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ArchiveSource {
    #[serde(flatten)]
    record: Source,
    uv_sha256: Option<String>,
    #[serde(default)]
    preserved_surface: bool,
    #[serde(default)]
    history: Vec<String>,
}

#[derive(Deserialize)]
struct Asset<'a> {
    #[serde(borrow)]
    name: &'a RawValue,
    file: String,
    #[serde(borrow)]
    purpose: Option<&'a RawValue>,
}

#[derive(Serialize)]
struct ArchivedAsset<'a> {
    name: &'a RawValue,
    path: String,
    sha256: &'a str,
    #[serde(skip_serializing_if = "Option::is_none")]
    purpose: Option<&'a RawValue>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Geometry<'a> {
    material: &'a str,
    model_sha256: &'a str,
    registration_sha256: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    model_fingerprint: Option<Option<String>>,
}

#[derive(Serialize)]
struct Manifest<'a> {
    format: &'static str,
    version: u8,
    name: &'a RawValue,
    revision: u64,
    geometry: &'a Geometry<'a>,
    #[serde(skip_serializing_if = "Option::is_none")]
    modeling: Option<&'a RawValue>,
    #[serde(skip_serializing_if = "Option::is_none")]
    composition: Option<Value>,
    paint: Fields<'a>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Editable<'a> {
    manifest_path: &'static str,
    asset_count: usize,
    inventory: Value,
    environment: Value,
    geometry: Geometry<'a>,
}

// Count authored data before the archive field projection. File hashes alone
// cannot detect fields omitted by a writer before it computes the hashes.
#[derive(Default, Deserialize)]
#[serde(default)]
struct CollectionList {
    collections: Vec<IgnoredAny>,
    members: BTreeMap<String, IgnoredAny>,
}

#[derive(Default, Deserialize)]
#[serde(default)]
struct Stack {
    layers: Vec<IgnoredAny>,
}

fn inventory(paint: &Fields<'_>) -> Result<Value> {
    fn read<T: serde::de::DeserializeOwned + Default>(paint: &Fields<'_>, key: &str) -> Result<T> {
        match paint.get(key).filter(|raw| truthy(raw)) {
            Some(raw) => Ok(serde_json::from_str(raw.get())?),
            None => Ok(T::default()),
        }
    }
    let groups: CollectionList = read(paint, "sceneCollections")?;
    let slots: BTreeMap<String, Stack> = read(paint, "textureSets")?;
    let layers: Vec<IgnoredAny> = read(paint, "layers")?;
    let bookmarks: Vec<IgnoredAny> = read(paint, "renderBookmarks")?;
    let materials: BTreeMap<String, IgnoredAny> = read(paint, "materials")?;
    let source_materials: BTreeMap<String, IgnoredAny> = read(paint, "sourceMaterials")?;
    let present = |name: &str| paint.get(name).is_some_and(|v| truthy(v));
    Ok(serde_json::json!({
        "collections": groups.collections.len(), "members": groups.members.len(),
        "materials": materials.len(), "sourceMaterials": source_materials.len(),
        "textureSets": slots.len() + usize::from(present("base")),
        "base": present("base"), "materialGraph": present("materialGraph"),
        "layers": layers.len() + slots.values().map(|s| s.layers.len()).sum::<usize>(),
        "bookmarks": bookmarks.len(), "camera": present("renderCamera"),
        "lighting": present("renderLighting")
    }))
}

pub(crate) fn check_inventory(bytes: &[u8], expected: &Value) -> Result<()> {
    let manifest: Fields<'_> = serde_json::from_slice(bytes)?;
    let paint: Fields<'_> = serde_json::from_str(manifest.get("paint").ok_or(INVALID)?.get())?;
    let actual = inventory(&paint)?;
    for (key, label) in [
        ("collections", "集合"), ("members", "集合成员"), ("materials", "材质"),
        ("sourceMaterials", "源材质"), ("base", "基础材质"), ("materialGraph", "材质节点"),
        ("textureSets", "纹理集"), ("layers", "材质图层"), ("bookmarks", "机位"),
        ("camera", "摄像机"), ("lighting", "布光"),
    ] {
        if actual[key] != expected[key] {
            return Err(format!("工程完整性检查失败：{label}与打包前不一致").into());
        }
    }
    Ok(())
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Registration<'a> {
    version: u8,
    uv_sha256: &'a str,
    files: BTreeMap<String, &'a str>,
}

fn truthy(value: &RawValue) -> bool {
    !matches!(value.get(), "null" | "false" | "0" | "\"\"")
}

fn has_items(value: Option<&&RawValue>) -> bool {
    value.is_some_and(|value| value.get().starts_with('[') && value.get() != "[]")
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct StrokeFormat {
    #[serde(default, deserialize_with = "present")]
    stroke_block: bool,
}

fn present<'de, D: serde::Deserializer<'de>>(value: D) -> std::result::Result<bool, D::Error> {
    IgnoredAny::deserialize(value).map(|_| true)
}

fn modern_layers(layers: &RawValue) -> Result<bool> {
    for raw in serde_json::from_str::<Vec<&RawValue>>(layers.get())? {
        let layer: Fields<'_> = serde_json::from_str(raw.get())?;
        if ["raster", "warp", "maskTransform", "maskRaster"]
            .iter()
            .any(|key| layer.get(key).is_some_and(|value| truthy(value)))
            || ["maskDensity", "maskFeather", "maskLinked"]
                .iter()
                .any(|key| layer.contains_key(key))
            || [
                "maskWarpSteps",
                "selectionSources",
                "brushSources",
                "cloneSources",
            ]
            .iter()
            .any(|key| has_items(layer.get(key)))
        {
            return Ok(true);
        }
        for key in ["strokes", "maskStrokes"] {
            if let Some(strokes) = layer.get(key).filter(|raw| raw.get() != "null") {
                let strokes = serde_json::from_str::<Vec<StrokeFormat>>(strokes.get())?;
                if strokes.iter().any(|stroke| stroke.stroke_block) {
                    return Ok(true);
                }
            }
        }
    }
    Ok(false)
}

fn version(paint: &Fields<'_>) -> Result<u8> {
    if modern_layers(paint.get("layers").ok_or(INVALID)?)? {
        return Ok(2);
    }
    for key in ["textureSets", "imageDocuments"] {
        let Some(raw) = paint.get(key).filter(|value| truthy(value)) else {
            continue;
        };
        // Material names can contain escaped characters, unlike field names.
        let stacks = serde_json::from_str::<IndexMap<String, Fields<'_>>>(raw.get())?;
        for stack in stacks.values() {
            if (key == "imageDocuments" && has_items(stack.get("selections")))
                || modern_layers(stack.get("layers").ok_or(INVALID)?)?
            {
                return Ok(2);
            }
        }
    }
    Ok(1)
}

fn register_members<'a>(
    source: &'a ArchiveSource,
    files: &mut Files,
) -> Result<Option<Registration<'a>>> {
    let record = &source.record;
    if record.format.as_deref() != Some("glb") {
        return Ok(None);
    }
    let uv_sha256 = source
        .uv_sha256
        .as_deref()
        .filter(|value| is_digest(value))
        .ok_or("缺少登记模型的原 UV 指纹")?;
    let mut history = BTreeSet::new();
    for sha in &source.history {
        if !is_digest(sha) || !history.insert(sha) {
            return Err("历史投影模型清单无效".into());
        }
    }
    let root = Path::new(&record.review_source)
        .parent()
        .ok_or("缺少可恢复的 GLB 登记文件")?;
    let core = REGISTRATION.iter().map(|(file, _)| (*file).to_owned());
    let surface = SURFACE
        .iter()
        .filter(|_| source.preserved_surface)
        .map(|(file, _)| format!("surface/{file}"));
    let previous = history.into_iter().flat_map(|sha| {
        REGISTRATION
            .iter()
            .map(move |(file, _)| format!("history/{sha}/{file}"))
    });
    let mut hashes = BTreeMap::new();
    for relative in core.chain(surface).chain(previous) {
        // Join each component to keep the input key in native path spelling on Windows.
        let path = root.join(relative.split('/').collect::<PathBuf>());
        let hash = path
            .to_str()
            .and_then(|name| record.files.get(name))
            .filter(|value| is_digest(value))
            .ok_or("缺少可恢复的 GLB 登记文件")?;
        let member = format!("registration/{relative}");
        files.insert(member.clone(), path);
        hashes.insert(member, hash.as_str());
    }
    Ok(Some(Registration {
        version: 1,
        uv_sha256,
        files: hashes,
    }))
}

pub(crate) struct Prepared {
    pub(crate) revision: u64,
    pub(crate) editable: Value,
    pub(crate) files: Files,
    pub(crate) registration: Option<Value>,
    pub(crate) expected: BTreeMap<String, String>,
}

pub(crate) fn prepare_file(snapshot: &Path, asset_root: &Path, out: &Path) -> Result<Prepared> {
    let mut json = fs::read(snapshot)?;
    // Check syntax before removing whitespace so malformed numbers or literals
    // cannot become valid by being joined together.
    serde_json::from_slice::<&RawValue>(&json)?;
    compact_json(&mut json);
    prepare(&json, asset_root, out)
}

// Only content digests form file paths. A single resource may feed several tracks.
pub(crate) fn composition_hashes(value: &Value) -> std::result::Result<BTreeSet<&str>, &'static str> {
    const BAD: &str = "动画合成素材清单无效";
    let hashes = value["hashes"].as_object().ok_or(BAD)?;
    if hashes.len() > 179 || value["format"] != "arachne-composition" || value["version"] != 1 {
        return Err(BAD);
    }
    hashes.values().map(|v| v.as_str().filter(|id| is_digest(id)).ok_or(BAD)).collect()
}

pub(crate) fn prepare(json: &[u8], asset_root: &Path, out: &Path) -> Result<Prepared> {
    let Snapshot {
        name,
        revision,
        source,
        modeling,
        composition,
        paint,
    } = serde_json::from_slice(json)?;
    let version = version(&paint)?;
    let mut files = Files::new();
    let sounds = crate::archive_sound::from_clip(paint.get("animation").copied())?;
    for id in &sounds {
        let path = asset_root.join(crate::archive_sound::file(id));
        let meta = fs::symlink_metadata(&path).map_err(|_| "工程音频缺失，请重新关联后再保存")?;
        if !meta.is_file() || !(1..=crate::archive_sound::MAX_BYTES).contains(&meta.len()) {
            return Err("工程音频文件无效".into());
        }
        files.insert(crate::archive_sound::member(id), path);
    }
    if let Some(value) = &composition {
        for sha in composition_hashes(value)? {
            let file = format!("composition-{sha}");
            files.insert(format!("editable/composition/{sha}"), asset_root.join(file));
        }
    }
    let source_assets: IndexMap<String, Asset<'_>> =
        serde_json::from_str(paint.get("assets").ok_or(INVALID)?.get())?;
    if source_assets.len() > 32000 {
        return Err("可编辑涂装素材数量超出打包限制".into());
    }
    let mut assets = IndexMap::new();
    for (id, asset) in &source_assets {
        if !is_digest(id) || asset.file != format!("paint-{id}.png") {
            return Err("涂装素材登记无效".into());
        }
        let path = format!("assets/{}", asset.file);
        files.insert(format!("editable/{path}"), asset_root.join(&asset.file));
        assets.insert(
            id,
            ArchivedAsset {
                name: asset.name,
                path,
                sha256: id,
                purpose: asset.purpose.filter(|raw| truthy(raw)),
            },
        );
    }
    let asset_json = serde_json::value::to_raw_value(&assets)?;
    let mut archived_paint = Fields::new();
    for &key in PAINT_FIELDS {
        if key == "assets" {
            archived_paint.insert(key, &asset_json);
        } else if let Some(value) = paint
            .get(key)
            .filter(|value| matches!(key, "base" | "baseChannels" | "layers") || truthy(value))
        {
            archived_paint.insert(key, value);
        }
    }
    let panorama = archived_paint.get("renderLighting")
        .map(|raw| crate::archive_panorama::detach(raw,out)).transpose()?.flatten();
    if let Some((lighting,_)) = &panorama {
        archived_paint.insert("renderLighting",lighting);
        let member = crate::archive_panorama::MEMBER;
        files.insert(member.into(),out.join(member));
    }
    let modeling = modeling.filter(|value| truthy(value));
    let model_fingerprint =
        modeling
            .map(|value| -> Result<_> {
                let fields: Fields<'_> = serde_json::from_str(value.get())?;
                Ok(has_items(fields.get("steps"))
                    .then(|| digest_hex(Sha256::digest(value.get()))))
            })
            .transpose()?;
    let geometry = Geometry {
        material: &source.record.material,
        model_sha256: source
            .record
            .files
            .get(&source.record.review_source)
            .filter(|value| is_digest(value))
            .ok_or(INVALID)?,
        registration_sha256: fingerprint(&source.record)?,
        model_fingerprint,
    };
    let manifest = Manifest {
        format: PROJECT_FORMAT,
        version,
        name,
        revision,
        geometry: &geometry,
        modeling,
        composition,
        paint: archived_paint,
    };
    // The large raw fields are already sized. Avoid doubling a full clip
    // buffer when the serializer appends the last few metadata fields.
    let raw_size = manifest.paint.values().map(|v| v.get().len()).sum::<usize>()
        + modeling.map_or(0, |v| v.get().len());
    let mut metadata = Vec::with_capacity(raw_size.saturating_add(4096).min(64 * 1024 * 1024));
    serde_json::to_writer(&mut metadata, &manifest)?;
    metadata.push(b'\n');
    if metadata.len() > 64 * 1024 * 1024 {
        return Err("可编辑工程清单超过 64 MiB，无法生成可恢复的 ZIP".into());
    }
    let inventory = inventory(&paint)?;
    check_inventory(&metadata, &inventory)?;
    let registration = register_members(&source, &mut files)?;
    let target = out.join(MANIFEST);
    let folder = target.parent().ok_or(INVALID)?.to_path_buf();
    fs::create_dir_all(&folder)?;
    OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&target)?
        .write_all(&metadata)?;
    files.insert(MANIFEST.to_owned(), target);
    let editable = Editable {
        manifest_path: MANIFEST,
        asset_count: assets.len(),
        inventory,
        environment: serde_json::json!({
            "schema":if !sounds.is_empty(){crate::archive_sound::SCHEMA}else if panorama.is_some(){2}else{1},
            "format":version, "storage":1, "api":crate::WORKBENCH_API,
            "application":include_str!("../public/app-version.mjs").lines().next().unwrap().split("'").nth(1),
            "build":std::env::var("ARACHNE_BUILD_ID").ok(),
            "platform":std::env::consts::OS, "arch":std::env::consts::ARCH,
            "engine":format!("{:016x}", crate::arachne_workbench_signature_v1())
        }),
        geometry,
    };
    let mut expected: BTreeMap<String,String> = registration.as_ref().into_iter().flat_map(|entry| &entry.files)
        .map(|(name, sha)| (name.clone(), (*sha).to_owned())).collect();
    if let Some((_,sha)) = panorama {
        expected.insert(crate::archive_panorama::MEMBER.into(),sha);
    }
    for id in sounds {
        expected.insert(crate::archive_sound::member(id),id.to_owned());
    }
    Ok(Prepared {
        revision,
        editable: serde_json::to_value(editable)?,
        files,
        registration: registration.map(serde_json::to_value).transpose()?,
        expected,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn composition_assets_use_distinct_verified_digests() {
        let digest = "a".repeat(64);
        let mut data = serde_json::json!({
            "format":"arachne-composition", "version":1,
            "hashes":{"plate":digest,"copy":digest}
        });
        assert_eq!(composition_hashes(&data).unwrap().len(), 1);
        data["hashes"]["plate"] = serde_json::json!("../file");
        assert!(composition_hashes(&data).is_err());
        data["hashes"]["plate"] = serde_json::json!(digest);
        data["version"] = serde_json::json!(2);
        assert!(composition_hashes(&data).is_err());
    }

    #[test]
    fn inventory_checks_project_content_before_and_after_projection() {
        let source = serde_json::json!({
            "sceneCollections": {"collections": [{}], "members": {"part": "group"}},
            "base": {}, "layers": [{}], "textureSets": {"metal": {"layers": [{}, {}]}},
            "materials": {"m": {}}, "sourceMaterials": {"part": {}}, "materialGraph": {},
            "renderBookmarks": [{}], "renderCamera": {}, "renderLighting": {}
        });
        let raw = source.to_string();
        let fields: Fields<'_> = serde_json::from_str(&raw).unwrap();
        let counts = inventory(&fields).unwrap();
        assert_eq!(counts["layers"], 3);
        assert_eq!(counts["textureSets"], 2);
        let manifest = serde_json::json!({"paint": source});
        check_inventory(&serde_json::to_vec(&manifest).unwrap(), &counts).unwrap();
        for key in source.as_object().unwrap().keys() {
            let mut broken = manifest.clone();
            broken["paint"].as_object_mut().unwrap().remove(key);
            assert!(check_inventory(&serde_json::to_vec(&broken).unwrap(), &counts).is_err(), "{key}");
        }
    }

    #[test]
    fn preserves_modeling_hash_input_when_compacting_snapshots() {
        let mut data = br#"{
          "z": 1e-7,
          "name": "spaces \\ \"inside\"",
          "a": [ 0, null, true ]
        }"#
        .to_vec();
        serde_json::from_slice::<&RawValue>(&data).unwrap();
        compact_json(&mut data);
        assert_eq!(
            data,
            br#"{"z":1e-7,"name":"spaces \\ \"inside\"","a":[0,null,true]}"#
        );
    }

    #[test]
    fn archive_version_tracks_existing_and_new_layer_representations() {
        let cases = [
            (
                r#"{"layers":[{"maskWarpSteps":[],"strokes":[{"stamps":[[1,2]]}]}],"imageDocuments":{"doc":{"layers":[],"selections":[]}}}"#,
                1,
            ),
            (
                r#"{"layers":[],"textureSets":{"Blue \"A\"":{"layers":[{"strokes":[]}]}}}"#,
                1,
            ),
            (
                r#"{"layers":[],"textureSets":{"A":{"layers":[]},"B":{"layers":[{"strokes":[{"strokeBlock":"AAAA"}]}]}}}"#,
                2,
            ),
            (
                r#"{"layers":[],"textureSets":{"B":{"layers":[{"maskStrokes":[{"strokeBlock":"AAAA"}]}]}}}"#,
                2,
            ),
            (r#"{"layers":[{"maskLinked":false}]}"#, 2),
            (
                r#"{"layers":[{"maskStrokes":[{"strokeBlock":"AAAA","count":2}]}]}"#,
                2,
            ),
            (
                r#"{"layers":[],"imageDocuments":{"doc":{"layers":[{"maskFeather":0}]}}}"#,
                2,
            ),
            (
                r#"{"layers":[],"imageDocuments":{"doc":{"layers":[],"selections":[{"id":"saved"}]}}}"#,
                2,
            ),
        ];
        for (input, expected) in cases {
            let paint: Fields<'_> = serde_json::from_str(input).unwrap();
            assert_eq!(version(&paint).unwrap(), expected, "{input}");
        }
    }
}
