//! Describe the files that make a GLB registration portable.

use crate::file_hash::sha256_reader;
use crate::glb_history::{is_digest, CORE_FILES, INVALID_HISTORY};
use indexmap::IndexMap;
use serde::{Deserialize, Serialize};
use serde_json::{json, value::RawValue, Value};
use std::{
    collections::HashSet,
    fs::File,
    io::{self, BufReader, Write},
    path::{Path, PathBuf},
};

type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;
const LEGACY_FILES: [&str; 10] = [
    "surface/cache/geometry_report.json",
    "surface/cache/resolved_config.json",
    "surface/cache/mapping/surface.npz",
    "surface/cache/mapping/faces.npz",
    "surface/cache/mapping/edges.npz",
    "surface/guides/cameras.json",
    "surface/guides/surfaces.npz",
    "surface/guides/top/receiver.png",
    "surface/guides/top/protected.png",
    "surface/guides/top/silhouette.png",
];

#[derive(Deserialize)]
struct Metadata {
    source_sha256: String,
    uv_before: String,
    material: String,
    base: Box<RawValue>,
    #[serde(rename = "legacySurface", default)]
    legacy: bool,
    #[serde(default)]
    history: Vec<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Source {
    format: &'static str,
    binding_version: u8,
    review_source: PathBuf,
    base_image: PathBuf,
    bundle: PathBuf,
    cache_run: PathBuf,
    material: String,
    uv_sha256: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    preserved_surface: Option<bool>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    history: Vec<String>,
    files: IndexMap<PathBuf, String>,
}

#[derive(Serialize)]
struct Description {
    source: Source,
    base: Box<RawValue>,
}

fn open(file: &Path) -> io::Result<File> {
    File::open(file).map_err(|error| {
        io::Error::new(
            error.kind(),
            format!(
                "无法读取登记文件 {}：{error}",
                file.file_name().unwrap_or_default().to_string_lossy()
            ),
        )
    })
}

fn add_file(
    hashes: &mut IndexMap<PathBuf, String>,
    folder: &Path,
    input: &Path,
    file: &Path,
    expected: Option<&str>,
) -> Result<()> {
    let sha = sha256_reader(open(&input.join(file))?)?;
    if expected.is_some_and(|value| value != sha) {
        return Err("模型登记文件指纹不一致".into());
    }
    hashes.insert(folder.join(file), sha);
    Ok(())
}

fn describe(folder: &Path, input: &Path) -> Result<Description> {
    let metadata: Metadata =
        serde_json::from_reader(BufReader::new(open(&input.join("metadata.json"))?))?;
    let mut seen = HashSet::new();
    if !metadata
        .history
        .iter()
        .all(|sha| is_digest(sha) && seen.insert(sha))
    {
        return Err(INVALID_HISTORY.into());
    }
    let mut files = IndexMap::new();
    for file in CORE_FILES {
        let expected = (file == "model.glb").then_some(metadata.source_sha256.as_str());
        add_file(&mut files, folder, input, Path::new(file), expected)?;
    }
    if metadata.legacy {
        for file in LEGACY_FILES {
            let relative: PathBuf = file.split('/').collect();
            add_file(&mut files, folder, input, &relative, None)?;
        }
    }
    for sha in &metadata.history {
        let relative = Path::new("history").join(sha);
        for file in CORE_FILES {
            let expected = (file == "model.glb").then_some(sha.as_str());
            add_file(&mut files, folder, input, &relative.join(file), expected)?;
        }
    }
    let surface = folder.join("surface");
    let source = Source {
        format: "glb",
        binding_version: 2,
        review_source: folder.join("model.glb"),
        base_image: folder.join("base.png"),
        bundle: surface.join("guides"),
        cache_run: surface.join("cache"),
        material: metadata.material,
        uv_sha256: metadata.uv_before,
        preserved_surface: metadata.legacy.then_some(true),
        history: metadata.history,
        files,
    };
    Ok(Description {
        source,
        base: metadata.base,
    })
}

pub(crate) fn describe_portable_demo(input: &Path) -> Result<(Value, Box<RawValue>)> {
    fn portable(relative: &str) -> String {
        format!("arachne-package:/workbench/console/.demo-native/{}", relative.replace('\\', "/"))
    }
    let Description { source, base } = describe(Path::new(""), input)?;
    let mut source = serde_json::to_value(source)?;
    for key in ["reviewSource", "baseImage", "bundle", "cacheRun"] {
        source[key] = json!(portable(source[key].as_str().ok_or("示例模型登记路径无效")?));
    }
    let files = source["files"].as_object_mut().ok_or("示例模型登记文件无效")?;
    *files = std::mem::take(files).into_iter().map(|(name, hash)| (portable(&name), hash)).collect();
    Ok((source, base))
}

pub(crate) fn project_document(folder: &Path, input: &Path, id: &str) -> Result<Value> {
    let Description { source, base } = describe(folder, input)?;
    let base: Value = serde_json::from_str(base.get())?;
    Ok(json!({
        "id": id, "schemaVersion": 1, "workflowType": "pbr_paint",
        "canvas": {"width": 4096, "height": 4096}, "source": source,
        "layers": [], "assets": {}, "fonts": {}, "guides": {},
        "basecoat": {"color": base["color"]},
        "paint": {"base": base, "layers": [], "assets": {}},
    }))
}

fn write_description<T: Serialize>(result: Result<T>, mut output: impl Write) -> Result<()> {
    match result {
        Ok(description) => serde_json::to_writer(&mut output, &description)?,
        Err(error) => {
            let missing = error
                .downcast_ref::<io::Error>()
                .is_some_and(|e| e.kind() == io::ErrorKind::NotFound);
            serde_json::to_writer(
                &mut output,
                &json!({
                    "error": error.to_string(),
                    "code": missing.then_some("ENOENT"),
                }),
            )?;
        }
    }
    output.flush()?;
    Ok(())
}

pub fn write_glb_description(folder: &Path, input: &Path, output: impl Write) -> Result<()> {
    write_description(describe(folder, input), output)
}

pub fn write_glb_project(folder: &Path, input: &Path, id: &str, output: impl Write) -> Result<()> {
    write_description(project_document(folder, input, id), output)
}
