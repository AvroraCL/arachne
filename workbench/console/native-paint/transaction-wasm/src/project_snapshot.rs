//! Plan and serve the conditional project snapshot endpoint.

use crate::{file_hash::digest_hex, jobs::project_jobs, output, transaction::parse_project_revision};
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
    Progress(ProgressPatch),
    Reload,
}

#[derive(Serialize)]
struct ProgressPatch {
    id: String,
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

pub(super) fn record_job_progress(project: &str, id: &str, progress: &RawValue, updated: &RawValue) {
    SNAPSHOTS.with_borrow_mut(|state| {
        let Some(entry) = state.entries.get_mut(project) else { return };
        match &entry.jobs {
            JobChange::Reload => {}
            JobChange::Progress(previous) if previous.id != id => entry.jobs = JobChange::Reload,
            _ => entry.jobs = JobChange::Progress(ProgressPatch {
                id: id.to_owned(),
                progress: progress.to_owned(),
                updated: updated.to_owned(),
            }),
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
    #[serde(borrow)]
    document: Option<&'a RawValue>,
    #[serde(borrow)]
    job_ids: Option<Vec<&'a str>>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Head<'a> {
    #[serde(borrow)]
    revision: Option<&'a RawValue>,
    workflow_type: Option<String>,
}

#[derive(Serialize)]
struct Body<'a, Jobs> {
    document: Option<&'a RawValue>,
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
                    JobChange::Progress(progress) if request.progress_delta => {
                        let etag = format!("\"{}\"", digest_hex(Sha256::digest(
                            serde_json::to_vec(&(&hit.etag, progress)).ok()?,
                        )));
                        let body = serde_json::to_vec(&json!({"document":null,"jobProgress":progress})).ok()?;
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
        let head = request
            .document
            .map(|raw| serde_json::from_str::<Head>(raw.get()))
            .transpose()
            .ok()?;
        let revision = match head.as_ref().and_then(|head| head.revision) {
            Some(raw) => Some(parse_project_revision(raw.get())?),
            None => None,
        };
        if head
            .as_ref()
            .is_some_and(|head| head.workflow_type.as_deref() != Some("pbr_paint"))
        {
            return packet(
                json!({"status":404}),
                serde_json::to_vec(&json!({"error":"接口不存在"})).ok(),
            );
        }
        let jobs = &project_jobs(&request.id, &ids);
        let Some(known) = request.known.as_deref() else {
            return packet(
                json!({"status":200}),
                Some(
                    serde_json::to_vec(&Body {
                        document: request.document,
                        jobs,
                    })
                    .ok()?,
                ),
            );
        };
        let revision = revision
            .map(|revision| revision.to_string())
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
        let body = Body {
            document: request.document.filter(|_| known != revision),
            jobs,
        };
        packet(
            json!({"status":200,"etag":etag}),
            Some(serde_json::to_vec(&body).ok()?),
        )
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
