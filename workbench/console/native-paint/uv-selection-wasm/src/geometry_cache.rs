//! Stable identities and report checks for current and historical model surfaces.

use crate::file_hash::digest_hex;
use crate::legacy_viewport_key::{viewport_key, LEGACY_VIEWPORT_FORMATS};
use indexmap::IndexMap;
use serde::{Deserialize, Serialize};
use serde_json::{json, value::RawValue, Value};
use sha2::{Digest, Sha256};
use std::collections::HashMap;

const INVALID: &str = "建模缓存的修订或 UV 指纹不一致";
const INVALID_FILE: &str = "建模缓存文件清单无效";
const INVALID_VIEWPORT: &str = "三维模型与登记的原 UV 不一致";
const LEGACY_SCENE_VERSION: [&str; 7] = [
    "2d0a374558d7b49b4e71d7eb4228d2f5b1864c164025ecc8d9cfe8ac3e78708e", // project_model.py
    "d0a3938a866a10ea581bfb9edb4b8b38ade1d3168bd556e3efb0fc85a83ae5c3", // geometry.py
    "798eda5b8c1a1ba55da42dcedfaa0103d0d29ff705e73d8b513a162942a70aa3", // prepare_guides.py
    "56931ceb7238feb7abc4229c5afce09bbf14f27936bccc782b7400991e2e4bd6", // guide_raster.py
    "8abdbe8a21aecce9bc0439f1cd86eecd222f309c2542c7dacb1cbedde61e0f8d", // projection_scope.py
    "c718c5df706368310bc0d7695620d8401c2900a41736cccf9f034dcd42258427", // uv_raster.py
    "8f2b8f3b848138f1b014cbc451b5fab63d5534eb31f8ef6c0460ff264391c7a1", // view_select.py
];

#[no_mangle]
pub extern "C" fn model_geometry_cache_kind(
    edited: bool,
    texture_set: bool,
    native: bool,
    preserved: bool,
    local_registration: bool,
) -> u32 {
    if edited || texture_set {
        2
    } else if !native || preserved {
        0
    } else if local_registration {
        1
    } else {
        2
    }
}

fn digest(record: impl serde::Serialize) -> Result<String, &'static str> {
    let json = serde_json::to_vec(&record).map_err(|_| INVALID)?;
    Ok(digest_hex(Sha256::digest(json)))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Key<'a> {
    #[serde(borrow)]
    material: &'a RawValue,
    #[serde(borrow)]
    files: &'a RawValue,
    fingerprint: Option<String>,
    legacy_scene: bool,
    worker: Option<String>,
}

pub(super) fn model_key(bytes: &[u8]) -> Result<String, &'static str> {
    let request: Key = serde_json::from_slice(bytes).map_err(|_| INVALID)?;
    let worker = [request
        .worker
        .as_deref()
        .unwrap_or("native-surface-unavailable")];
    let version: &[&str] = if request.legacy_scene {
        &LEGACY_SCENE_VERSION
    } else {
        &worker
    };
    digest((
        request.material,
        request.files,
        request.fingerprint,
        version,
    ))
}

pub(super) fn viewport_keys(bytes: &[u8]) -> Result<Vec<String>, &'static str> {
    let (source_sha, material, bound): (&RawValue, &RawValue, Option<String>) =
        serde_json::from_slice(bytes).map_err(|_| INVALID)?;
    let mut keys = LEGACY_VIEWPORT_FORMATS
        .into_iter()
        .map(|format| viewport_key(source_sha, format, material).map_err(|_| INVALID))
        .collect::<Result<Vec<_>, _>>()?;
    if let Some(index) = bound.and_then(|bound| keys.iter().position(|key| *key == bound)) {
        keys[..=index].rotate_right(1);
    }
    Ok(keys)
}

pub(super) fn topology_tag(bytes: &[u8]) -> Result<String, &'static str> {
    // Preserve sidecars from the old model_topology.py annotation exporter.
    const ANNOTATION_VERSION: &str =
        "fba8f7ce7d187551b0e6dea34687cd2b416b0dd5fb2abfd1c98c30500a2259bb";
    let model: &RawValue = serde_json::from_slice(bytes).map_err(|_| INVALID_VIEWPORT)?;
    let key = digest((model, ANNOTATION_VERSION))?;
    Ok(format!("topology-{}", &key[..20]))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Expected {
    fingerprint: Option<String>,
    source_sha256: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Report<'a> {
    #[serde(borrow)]
    model_fingerprint: &'a RawValue,
    source_sha256: String,
    uv_unchanged: bool,
    #[serde(borrow)]
    files: &'a RawValue,
}

pub(super) fn check_report(bytes: &[u8], expected: &[u8]) -> Result<(), &'static str> {
    let expected: Expected = serde_json::from_slice(expected).map_err(|_| INVALID)?;
    let report: Report = serde_json::from_slice(bytes).map_err(|_| INVALID)?;
    let fingerprint: Option<String> =
        serde_json::from_str(report.model_fingerprint.get()).map_err(|_| INVALID)?;
    if fingerprint != expected.fingerprint
        || report.source_sha256 != expected.source_sha256
        || !report.uv_unchanged
    {
        return Err(INVALID);
    }
    let files: IndexMap<String, String> =
        serde_json::from_str(report.files.get()).map_err(|_| INVALID_FILE)?;
    for (file, hash) in files {
        if file.contains([':', '\0'])
            || !file
                .split(['/', '\\'])
                .all(|part| !matches!(part, "" | "." | ".."))
            || !super::model_state::hex(&hash, 64)
        {
            return Err(INVALID_FILE);
        }
    }
    Ok(())
}

#[derive(Deserialize)]
struct FileStamp<'a> {
    #[serde(borrow)]
    stamps: [&'a RawValue; 4],
    file: String,
    sha256: String,
    previous: Option<String>,
}

#[derive(Serialize)]
struct FileCheck {
    file: String,
    key: String,
    sha256: String,
    changed: &'static str,
}

pub(super) fn file_checks(bytes: &[u8]) -> Result<Value, &'static str> {
    let files: Vec<FileStamp<'_>> = serde_json::from_slice(bytes).map_err(|_| INVALID_FILE)?;
    let checks = files
        .into_iter()
        .filter_map(|file| {
            let [inode, size, modified, changed] = file.stamps.map(RawValue::get);
            let key = format!("{inode}:{size}:{modified}:{changed}:{}", file.sha256);
            if file.previous.as_deref() == Some(key.as_str()) {
                return None;
            }
            Some(FileCheck {
                file: file.file,
                key,
                sha256: file.sha256,
                changed: "建模缓存文件指纹变化",
            })
        })
        .collect::<Vec<_>>();
    let in_flight = checks
        .iter()
        .map(|check| (&check.file, &check.key))
        .collect::<Vec<_>>();
    let signature = serde_json::to_string(&in_flight).map_err(|_| INVALID_FILE)?;
    Ok(json!({"checks":checks,"signature":signature}))
}

type ReadKey = Vec<Option<String>>;
type FileTimes = Vec<Option<[String; 4]>>;

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "camelCase")]
enum ReadCommand {
    Begin { key: ReadKey, files: FileTimes },
    Reject { key: ReadKey, lease: u64 },
}

struct CachedRead {
    files: FileTimes,
    lease: u64,
}

#[derive(Default)]
pub(super) struct ViewportReadCache {
    reads: HashMap<ReadKey, CachedRead>,
    next: u64,
}

#[derive(Deserialize)]
#[serde(
    tag = "operation",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
enum ViewportRequest {
    Manifest {
        project_id: String,
        revision: u64,
        native: bool,
        model_ready: bool,
        worker_status: Option<String>,
        jobs: Vec<Value>,
    },
    Start {
        status: String,
        running: bool,
        native: bool,
        workflow: String,
        source: String,
    },
    Topology {
        registered: bool,
        available: bool,
        start: bool,
        worker_status: Option<String>,
    },
}

pub(super) fn viewport_state(bytes: &[u8]) -> Result<Value, &'static str> {
    let request = serde_json::from_slice(bytes).map_err(|_| INVALID_VIEWPORT)?;
    Ok(match request {
        ViewportRequest::Manifest {
            project_id,
            revision,
            native,
            model_ready,
            worker_status,
            jobs,
        } => {
            let baked = jobs.iter().find(|job| {
                job["status"] == "completed"
                    && job["colorUrl"].as_str().is_some_and(|url| !url.is_empty())
            });
            let status = if model_ready {
                "ready"
            } else {
                worker_status.as_deref().unwrap_or("idle")
            };
            if let Some(baked) = baked {
                let texture_revision = &baked["revision"];
                let mut texture = json!({
                    "status": status, "materialUrls": baked["materialUrls"],
                    "textureUrl": baked["colorUrl"], "textureRevision": texture_revision,
                    "textureLabel": format!("已烘焙贴图 · r{texture_revision}"),
                    "textureCurrent": texture_revision.as_u64()==Some(revision),
                });
                if let Some(channels) = baked["paintReport"].get("activeChannels") {
                    texture["activeChannels"] = channels.clone();
                }
                texture
            } else {
                json!({
                    "status": status, "materialUrls": null, "textureRevision": null,
                    "textureUrl": (!native).then(|| format!("/api/projects/{project_id}/viewport/base")),
                    "textureLabel": "原始 UV 贴图", "textureCurrent": false,
                })
            }
        }
        ViewportRequest::Start {
            status,
            running,
            native,
            workflow,
            source,
        } => {
            if matches!(status.as_str(), "ready" | "running") {
                json!({"reuse":true})
            } else if running {
                json!({"status":"running"})
            } else if native {
                return Err("已登记的 GLB 文件缺失");
            } else if workflow == "pbr_paint"
                && source
                    .rsplit_once('.')
                    .is_some_and(|(_, suffix)| suffix.eq_ignore_ascii_case("blend"))
            {
                json!({"status":"migration-required",
                    "error":"旧工程没有视口 GLB。请使用「文件 → 迁移为 GLB 工程」继续。"})
            } else {
                json!({"launch":true})
            }
        }
        ViewportRequest::Topology {
            registered,
            available,
            start,
            worker_status,
        } => {
            if !registered {
                json!({"status":"waiting"})
            } else if available {
                json!({"status":"ready"})
            } else if !start || worker_status.as_deref() == Some("running") {
                json!({"status":worker_status.as_deref().unwrap_or("idle")})
            } else {
                json!({"status":"running","launch":true})
            }
        }
    })
}

impl ViewportReadCache {
    pub(super) fn command(&mut self, input: &[u8]) -> Result<Value, &'static str> {
        match serde_json::from_slice(input).map_err(|_| INVALID_FILE)? {
            ReadCommand::Begin { key, files } => {
                if let Some(hit) = self.reads.get(&key).filter(|entry| entry.files == files) {
                    return Ok(json!({"lease":hit.lease,"read":false}));
                }
                self.next += 1;
                let lease = self.next;
                let replaced = self.reads.insert(key, CachedRead { files, lease });
                Ok(json!({"lease":lease,"read":true,"replaced":replaced.map(|entry| entry.lease)}))
            }
            ReadCommand::Reject { key, lease } => {
                if self
                    .reads
                    .get(&key)
                    .is_some_and(|entry| entry.lease == lease)
                {
                    self.reads.remove(&key);
                }
                Ok(Value::Null)
            }
        }
    }
}
