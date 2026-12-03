//! Resolve the viewport's files and version from the current model registration.

use crate::legacy_viewport_key;
use crate::transaction::{take_host_error, Failure, HostReader};
use serde::{de::DeserializeOwned, Deserialize, Serialize};
use serde_json::{json, value::RawValue, Value};
use std::io::Read;
use std::slice::from_raw_parts;
use typed_path::Utf8TypedPath;

const INVALID: &str = "三维模型登记路径或版本无效";
const MODEL: &str = "model.glb";
const METADATA: &str = "metadata.json";
const DEFAULT_TOP_UP: [f64; 3] = [0.0, 0.0, -1.0];

#[link(wasm_import_module = "viewport")]
extern "C" {
    fn exists(path: *const u8, length: usize) -> bool;
}

fn file_exists(path: &str) -> bool {
    // The path buffer remains valid for the synchronous host lookup.
    unsafe { exists(path.as_ptr(), path.len()) }
}

fn usable_legacy_cache(key: &str, source: &str) -> bool {
    let folder = format!("viewport/{key}");
    let check = || -> Option<()> {
        let mut model = HostReader::open(&format!("{folder}/{MODEL}")).ok()??;
        let mut header = [0; 20];
        model.read_exact(&mut header).ok()?;
        crate::glb_header::json_chunk_size(&header, Some(model.byte_len().ok()?))?;
        let metadata = read_file(&format!("{folder}/{METADATA}")).ok()??;
        crate::registered_viewport::check(&metadata, source).ok()?;
        Some(())
    };
    let ready = check().is_some();
    // One unreadable candidate must not hide a usable historical cache.
    take_host_error();
    ready
}

fn typed(windows: bool, path: &str) -> Utf8TypedPath<'_> {
    if windows {
        Utf8TypedPath::windows(path)
    } else {
        Utf8TypedPath::unix(path)
    }
}

pub(crate) fn join(windows: bool, directory: &str, name: &str) -> String {
    typed(windows, directory)
        .join(name)
        .normalize()
        .into_string()
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
enum Operation {
    Location,
    File,
    Topology,
}

#[derive(Deserialize)]
struct Request<'a> {
    operation: Operation,
    #[serde(borrow)]
    args: &'a RawValue,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Locate<'a> {
    windows: bool,
    data: String,
    project_id: String,
    review_source: String,
    bundle: Option<String>,
    native: bool,
    #[serde(default)]
    for_topology: bool,
    registered_sha: Option<String>,
    legacy_sha: Option<String>,
    #[serde(borrow)]
    material: &'a RawValue,
    bound: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct File {
    key: String,
    file: String,
    metadata_file: String,
    name: String,
    expected_key: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Topology {
    windows: bool,
    dir: String,
    key: String,
    model_sha256: String,
    native: bool,
    project_id: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Location<'a> {
    dir: String,
    key: String,
    file: String,
    metadata_file: String,
    cache_files: Vec<String>,
    model_url: String,
    registered_sha: Option<&'a str>,
    source_sha256: Option<&'a str>,
    glb_source: bool,
    ready: bool,
}

fn request(bytes: &[u8]) -> Result<Value, &'static str> {
    let request: Request<'_> = serde_json::from_slice(bytes).map_err(|_| INVALID)?;
    let args = request.args.get();
    Ok(match request.operation {
        Operation::Location => {
            let Locate {
                windows,
                data,
                project_id,
                review_source,
                bundle,
                native,
                for_topology,
                registered_sha,
                legacy_sha,
                material,
                bound,
            } = serde_json::from_str(args).map_err(|_| INVALID)?;
            let viewport_dir = join(windows, &data, "viewport");
            let candidates = if native {
                let dir = typed(windows, &review_source)
                    .parent()
                    .ok_or(INVALID)?
                    .as_str()
                    .to_owned();
                vec![(
                    dir,
                    registered_sha
                        .as_deref()
                        .and_then(|sha| sha.get(..32))
                        .ok_or(INVALID)?
                        .to_owned(),
                )]
            } else {
                let sha = legacy_sha.as_deref().ok_or(INVALID)?;
                legacy_viewport_key::viewport_keys(sha, material, bound.as_deref())
                    .map_err(|_| INVALID)?
                    .into_iter()
                    .map(|key| (join(windows, &viewport_dir, &key), key))
                    .collect()
            };
            let mut entries = candidates.into_iter().map(|(dir, key)| {
                let file = join(windows, &dir, MODEL);
                let metadata_file = join(windows, &dir, METADATA);
                let ready = if native {
                    for_topology && file_exists(&metadata_file) && file_exists(&file)
                } else {
                    legacy_sha.as_deref().is_some_and(|source| usable_legacy_cache(&key, source))
                };
                (dir, key, file, metadata_file, ready)
            });
            let first = entries.next().ok_or(INVALID)?;
            let (dir, key, file, metadata_file, ready) = if first.4 {
                first
            } else {
                entries.find(|entry| entry.4).unwrap_or(first)
            };
            let mut cache_files = vec![file.clone(), metadata_file.clone()];
            if let Some(bundle) = bundle.filter(|bundle| !bundle.is_empty()) {
                cache_files.extend(
                    ["cameras.json", "resolved_config.json"]
                        .map(|name| join(windows, &bundle, name)),
                );
            }
            let model_url = format!("/api/projects/{project_id}/viewport/files/{MODEL}?key={key}");
            serde_json::to_value(Location {
                dir,
                key,
                file,
                metadata_file,
                cache_files,
                model_url,
                registered_sha: registered_sha.as_deref(),
                source_sha256: legacy_sha.as_deref(),
                glb_source: native,
                ready,
            })
            .map_err(|_| INVALID)?
        }
        Operation::File => {
            let File {
                key,
                file,
                metadata_file,
                name,
                expected_key,
            } = serde_json::from_str(args).map_err(|_| INVALID)?;
            let path = match name.as_str() {
                MODEL => file,
                METADATA => metadata_file,
                _ => return Err("三维文件不存在"),
            };
            if expected_key.is_some_and(|expected| !expected.is_empty() && expected != key) {
                json!({"error":"视口模型版本已改变", "status":409})
            } else {
                json!(path)
            }
        }
        Operation::Topology => {
            let Topology {
                windows,
                dir,
                key,
                model_sha256,
                native,
                project_id,
            } = serde_json::from_str(args).map_err(|_| INVALID)?;
            let tag = if native {
                "topology".into()
            } else {
                legacy_viewport_key::topology_tag(model_sha256).map_err(|_| INVALID)?
            };
            let out = join(windows, &dir, &format!("{tag}.json"));
            json!({
                "key":format!("{key}/{tag}"), "available":file_exists(&out), "out":out,
                "log":join(windows,&dir,&format!("{tag}.log")),
                "url":format!("/api/projects/{project_id}/viewport/topology/file"),
            })
        }
    })
}

/// The request is readable for length initialized bytes.
#[no_mangle]
pub unsafe extern "C" fn project_viewport_paths(
    _operation: u32,
    pointer: *const u8,
    length: usize,
) -> u64 {
    let bytes = unsafe { from_raw_parts(pointer, length) };
    let reply = request(bytes).unwrap_or_else(|error| json!({"error":error}));
    crate::output(serde_json::to_vec(&reply).ok())
}

fn read_file(name: &str) -> Result<Option<Vec<u8>>, Failure> {
    let Some(mut file) = HostReader::open(name)? else {
        return Ok(None);
    };
    let mut bytes = Vec::new();
    file.read_to_end(&mut bytes).map_err(|_| Failure::Host)?;
    Ok(Some(bytes))
}

fn viewport_metadata() -> Option<Vec<u8>> {
    let Some(bytes) = read_file(METADATA).ok()? else {
        return Some(b"null".to_vec());
    };
    let raw: &RawValue = serde_json::from_slice(&bytes).ok()?;
    // A present report can contain the JSON literal null.
    serde_json::to_vec(&[raw]).ok()
}

fn bundle_file<T: DeserializeOwned>(name: &str) -> Option<T> {
    let bytes = read_file(name);
    // Camera and layout files are optional even when a bundle is registered.
    take_host_error();
    serde_json::from_slice(&bytes.ok()??).ok()
}

fn viewport_top_up() -> [f64; 3] {
    #[derive(Deserialize)]
    struct Top<T> {
        top: T,
    }
    #[derive(Deserialize)]
    struct Cameras {
        views: Top<Camera>,
    }
    #[derive(Deserialize)]
    struct Camera {
        up: [f64; 3],
    }
    #[derive(Deserialize)]
    struct Layout {
        designs: Top<Design>,
    }
    #[derive(Deserialize)]
    struct Design {
        #[serde(default)]
        flip_v: bool,
    }
    let Some(cameras) = bundle_file::<Cameras>("cameras.json") else {
        return DEFAULT_TOP_UP;
    };
    let Some(layout) = bundle_file::<Layout>("resolved_config.json") else {
        return DEFAULT_TOP_UP;
    };
    let [x, y, z] = cameras.views.top.up;
    let flip = if layout.designs.top.flip_v { -1.0 } else { 1.0 };
    [x * flip, z * flip, -y * flip]
}

#[no_mangle]
pub extern "C" fn project_viewport_files(operation: u32, _input: *const u8, _length: usize) -> u64 {
    crate::output(match operation {
        0 => viewport_metadata(),
        1 => serde_json::to_vec(&viewport_top_up()).ok(),
        2 => serde_json::to_vec(&DEFAULT_TOP_UP).ok(),
        _ => None,
    })
}
