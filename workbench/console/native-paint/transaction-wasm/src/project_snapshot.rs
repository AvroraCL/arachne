//! Plan and serve the conditional project snapshot endpoint.

use crate::{file_hash::digest_hex, jobs::project_jobs, output, SnapshotHead};
use indexmap::IndexMap;
use serde::{Deserialize, Serialize};
use serde_json::{json, value::RawValue, Value};
use sha2::{Digest, Sha256};
use std::{cell::RefCell, slice::from_raw_parts};

#[derive(Default)]
struct Snapshots {
    entries: IndexMap<String, Cached>,
}

struct Cached {
    version: String,
    revision: String,
    etag: String,
    jobs: JobChange,
}

enum JobChange {
    Current,
    Progress(Vec<ProgressPatch>),
    Reload,
}

#[derive(Serialize)]
struct ProgressPatch {
    id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    stage: Option<Box<RawValue>>,
    progress: Box<RawValue>,
    updated: Box<RawValue>,
}

thread_local! {
    static SNAPSHOTS: RefCell<Snapshots> = RefCell::default();
}

pub(super) fn invalidate_jobs(project: &str) {
    SNAPSHOTS.with_borrow_mut(|state| {
        if let Some(entry) = state.entries.get_mut(project) {
            entry.jobs = JobChange::Reload;
        }
    });
}

pub(super) fn record_job_progress(project: &str, id: &str, progress: &RawValue, updated: &RawValue, stage: Option<&RawValue>) {
    SNAPSHOTS.with_borrow_mut(|state| {
        let Some(entry) = state.entries.get_mut(project) else { return };
        if matches!(entry.jobs, JobChange::Current) {
            entry.jobs = JobChange::Progress(Vec::new());
        }
        let JobChange::Progress(changes) = &mut entry.jobs else { return };
        // Device and archive jobs can both advance between two polls. Keep
        // the last stage even if a sample-only update arrives after it.
        if let Some(change) = changes.iter_mut().find(|p| p.id == id) {
            if let Some(value) = stage {
                change.stage = Some(value.to_owned());
            }
            change.progress = progress.to_owned();
            change.updated = updated.to_owned();
        } else if changes.len() < 2 {
            changes.push(ProgressPatch {
                id: id.to_owned(),
                stage: stage.map(ToOwned::to_owned),
                progress: progress.to_owned(),
                updated: updated.to_owned(),
            });
        } else {
            entry.jobs = JobChange::Reload;
        }
    });
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Request<'a> {
    id: String,
    known: Option<String>,
    version: Option<&'a str>,
    client_tag: Option<String>,
    #[serde(default)]
    progress_delta: bool,
    #[serde(default)]
    task_deltas: bool,
    document: Option<SnapshotHead>,
    #[serde(borrow)]
    job_ids: Option<Vec<&'a str>>,
}

#[derive(Serialize)]
struct Body<'a, Jobs> {
    document: Option<()>,
    jobs: &'a Jobs,
}

fn packet(head: Value, body: Option<Vec<u8>>) -> Option<Vec<u8>> {
    let head = serde_json::to_vec(&head).ok()?;
    let mut result = Vec::with_capacity(4 + head.len() + body.as_ref().map_or(0, Vec::len));
    result.extend_from_slice(&(head.len() as u32).to_be_bytes());
    result.extend(head);
    if let Some(body) = body {
        result.extend(body);
    }
    Some(result)
}

fn snapshot_packet(jobs: &impl Serialize, etag: Option<String>, include_document: bool) -> Option<Vec<u8>> {
    let mut head = json!({"status":200});
    if let Some(etag) = etag {
        head["etag"] = Value::String(etag);
    }
    let body = if include_document {
        head["includeDocument"] = Value::Bool(true);
        serde_json::to_vec(jobs).ok()?
    } else {
        serde_json::to_vec(&Body { document: None, jobs }).ok()?
    };
    packet(head, Some(body))
}

impl Snapshots {
    fn respond(&mut self, mut request: Request<'_>) -> Option<Vec<u8>> {
        let mut cached = self.entries.get_mut(&request.id).filter(|entry| {
            request.version == Some(entry.version.as_str())
                && request.known.as_deref() == Some(entry.revision.as_str())
        });
        let Some(ids) = request.job_ids.take() else {
            if let Some(hit) = cached.as_mut().filter(|entry| {
                request.client_tag.as_deref() == Some(entry.etag.as_str())
            }) {
                match &hit.jobs {
                    JobChange::Current => return packet(json!({"status":304,"etag":hit.etag}), None),
                    JobChange::Progress(progress) if request.task_deltas || (request.progress_delta
                        && progress.len() == 1 && progress[0].stage.is_none()) => {
                        let etag = format!("\"{}\"", digest_hex(Sha256::digest(
                            serde_json::to_vec(&(&hit.etag, progress)).ok()?,
                        )));
                        let body = if request.task_deltas {
                            serde_json::to_vec(&json!({"document":null,"jobUpdates":progress}))
                        } else {
                            serde_json::to_vec(&json!({"document":null,"jobProgress":progress[0]}))
                        }.ok()?;
                        let response = packet(json!({"status":200,"etag":etag}), Some(body))?;
                        hit.etag = etag;
                        hit.jobs = JobChange::Current;
                        return Some(response);
                    }
                    _ => {}
                }
            }
            return packet(json!({"readDocument":cached.is_none()}), None);
        };
        if request.document.as_ref().is_some_and(|head| !head.paint) {
            return packet(
                json!({"status":404}),
                serde_json::to_vec(&json!({"error":"接口不存在"})).ok(),
            );
        }
        let jobs = &project_jobs(&request.id, &ids);
        let Some(known) = request.known.as_deref() else {
            return snapshot_packet(jobs, None, request.document.is_some());
        };
        let include_document = request.document.is_some();
        let revision = request.document.and_then(|head| head.revision)
            .or_else(|| cached.map(|entry| entry.revision.clone()))?;
        let etag = format!(
            "\"{}\"",
            digest_hex(Sha256::digest(
                serde_json::to_vec(&(&request.id, &revision, jobs)).ok()?,
            ))
        );
        if let Some(version) = request.version {
            self.entries.shift_remove(&request.id);
            self.entries.insert(
                request.id.clone(),
                Cached {
                    version: version.to_owned(),
                    revision: revision.clone(),
                    etag: etag.clone(),
                    jobs: JobChange::Current,
                },
            );
            if self.entries.len() > 32 {
                self.entries.shift_remove_index(0);
            }
        }
        if known == revision && request.client_tag.as_deref() == Some(etag.as_str()) {
            return packet(json!({"status":304,"etag":etag}), None);
        }
        snapshot_packet(jobs, Some(etag), include_document && known != revision)
    }
}

/// Input is readable for length bytes.
#[no_mangle]
pub unsafe extern "C" fn project_snapshot_call(
    _operation: u32,
    input: *const u8,
    length: usize,
) -> u64 {
    let request = unsafe { from_raw_parts(input, length) };
    output(
        serde_json::from_slice(request)
            .ok()
            .and_then(|request| SNAPSHOTS.with_borrow_mut(|state| state.respond(request))),
    )
}
