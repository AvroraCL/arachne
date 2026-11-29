//! Assemble the editable ZIP members from the frozen project snapshot.

use crate::archive_json::is_digest;
use crate::registration_fingerprint::{fingerprint, Source};
use indexmap::IndexMap;
use serde::{de::IgnoredAny, Deserialize, Serialize};
use serde_json::value::RawValue;
use arachne_paint::file_hash::digest_hex;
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
    "sceneCursor",
    "renderCamera",
    "renderBookmarks",
    "renderAppearance",
    "renderLighting",
    "renderOptics",
    "renderPreset",
    "renderRegion",
    "renderVisibility",
    "imageDocuments",
    "baseChannels",
    "layers",
    "assets",
    "textFonts",
    "materials",
    "brushes",
    "materialGraph",
    "surfaceBindings",
];
pub(crate) const REGISTRATION: [(&str, u64); 4] = [
    ("model.glb", 128),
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
struct Config {
    snapshot: PathBuf,
    asset_root: PathBuf,
    out: PathBuf,
}

#[derive(Deserialize)]
struct Snapshot<'a> {
    #[serde(borrow)]
    name: &'a RawValue,
    revision: u64,
    source: ArchiveSource,
    #[serde(borrow)]
    modeling: Option<&'a RawValue>,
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
    paint: Fields<'a>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Editable<'a> {
    manifest_path: &'static str,
    asset_count: usize,
    geometry: Geometry<'a>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Registration<'a> {
    version: u8,
    uv_sha256: &'a str,
    files: BTreeMap<String, &'a str>,
}

// The job snapshot was serialized by the editor. Removing only JSON whitespace
// keeps the original number spellings and object order, including in modeling hashes.
fn compact_json(bytes: &mut Vec<u8>) {
    let mut quoted = false;
    let mut escaped = false;
    bytes.retain(|&byte| {
        if quoted {
            if escaped {
                escaped = false;
            } else if byte == b'\\' {
                escaped = true;
            } else if byte == b'"' {
                quoted = false;
            }
            true
        } else {
            quoted = byte == b'"';
            !matches!(byte, b' ' | b'\t' | b'\r' | b'\n')
        }
    });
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
        if ["raster", "warp", "maskTransform"]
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
    if let Some(images) = paint.get("imageDocuments").filter(|value| truthy(value)) {
        for image in serde_json::from_str::<IndexMap<&str, Fields<'_>>>(images.get())?.values() {
            if has_items(image.get("selections"))
                || modern_layers(image.get("layers").ok_or(INVALID)?)?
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

pub(crate) fn write(config: &Path) -> Result<()> {
    let Config {
        snapshot,
        asset_root,
        out,
    } = serde_json::from_slice(&fs::read(config)?)?;
    let mut json = fs::read(snapshot)?;
    // Check syntax before removing whitespace so malformed numbers or literals
    // cannot become valid by being joined together.
    serde_json::from_slice::<&RawValue>(&json)?;
    compact_json(&mut json);
    let Snapshot {
        name,
        revision,
        source,
        modeling,
        paint,
    } = serde_json::from_slice(&json)?;
    let version = version(&paint)?;
    let mut files = Files::new();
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
        paint: archived_paint,
    };
    let mut metadata = serde_json::to_vec(&manifest)?;
    metadata.push(b'\n');
    if metadata.len() > 64 * 1024 * 1024 {
        return Err("可编辑工程清单超过 64 MiB，无法生成可恢复的 ZIP".into());
    }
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
        geometry,
    };
    let plan = serde_json::json!({"editable":editable,"files":files,"registration":registration});
    let mut output = OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(folder.join("inputs.json"))?;
    serde_json::to_writer(&mut output, &plan)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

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
