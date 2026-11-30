use crate::output;
use crate::transaction::{
    append, clear_stage, clone_snapshot, create_stage, path_exists, prepare_directory, replace,
    valid_project_id, write, Failure, HostReader,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, value::RawValue};
use std::{
    cell::RefCell,
    collections::{BTreeMap, VecDeque},
    io::Read,
    slice::from_raw_parts,
};

const RECORD_LIMIT: usize = 32 * 1024 * 1024;
const LOG_LIMIT: usize = 32 * 1024;
const LOG: &str = "run.log";

#[link(wasm_import_module = "files")]
extern "C" {
    fn regular_file_size(path: *const u8, length: usize) -> f64;
}

#[link(wasm_import_module = "clock")]
extern "C" {
    fn valid_timestamp(text: *const u8, length: usize) -> bool;
}

#[derive(Deserialize)]
#[serde(rename_all = "kebab-case")]
enum JobKind {
    PaintRender,
    PaintExport,
    PaintPreview,
    PaintDraft,
    PaintBackup,
    PaintTextureExport,
    PaintGlbExport,
}

impl JobKind {
    fn output_key(&self) -> &'static str {
        match self {
            Self::PaintRender => "renderUrl",
            Self::PaintDraft | Self::PaintPreview => "colorUrl",
            Self::PaintBackup => "archiveUrl",
            Self::PaintExport | Self::PaintTextureExport => "packageUrl",
            Self::PaintGlbExport => "glbUrl",
        }
    }

    fn lane(&self) -> Lane {
        match self {
            Self::PaintRender | Self::PaintExport => Lane::Render,
            Self::PaintDraft | Self::PaintPreview => Lane::Bake,
            Self::PaintBackup | Self::PaintTextureExport | Self::PaintGlbExport => Lane::File,
        }
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
enum Status {
    Queued,
    Running,
    Completed,
    Failed,
    Cancelled,
    Interrupted,
    #[serde(other)]
    Unknown,
}

#[derive(Serialize)]
#[serde(untagged)]
enum JobRecord<'a> {
    Valid { job: &'a RawValue },
    Invalid { reason: String },
}

fn invalid(reason: impl Into<String>) -> JobRecord<'static> {
    JobRecord::Invalid {
        reason: reason.into(),
    }
}

fn check_record<'a>(project: &str, id: &str, bytes: &'a [u8]) -> JobRecord<'a> {
    let Ok(job) = serde_json::from_slice::<&RawValue>(bytes) else {
        return invalid("JSON 格式无效或文件不完整");
    };
    let Ok(fields) = serde_json::from_str::<BTreeMap<String, &RawValue>>(job.get()) else {
        return invalid("记录必须是 JSON 对象");
    };
    let read = |key: &str| fields.get(key).map(|value| value.get()).unwrap_or_default();
    let string = |key: &str| serde_json::from_str::<String>(read(key)).ok();
    let kind = serde_json::from_str::<JobKind>(read("type")).ok();
    let status = serde_json::from_str::<Status>(read("status")).ok();
    let revision = serde_json::from_str::<f64>(read("revision")).ok();
    let created = string("created");
    let checks = [
        ("id", string("id").as_deref() == Some(id)),
        ("projectId", string("projectId").as_deref() == Some(project)),
        ("type", kind.is_some()),
        (
            "status",
            status
                .as_ref()
                .is_some_and(|status| !matches!(status, Status::Unknown)),
        ),
        (
            "revision",
            revision
                .is_some_and(|n| (0.0..=9_007_199_254_740_991.0).contains(&n) && n.fract() == 0.0),
        ),
        (
            "created",
            created.is_some_and(|text| unsafe { valid_timestamp(text.as_ptr(), text.len()) }),
        ),
        ("stage", string("stage").is_some()),
        (
            "progress",
            !fields.contains_key("progress") || read("progress").starts_with('{'),
        ),
        (
            "output",
            !matches!(status, Some(Status::Completed))
                || kind
                    .and_then(|kind| string(kind.output_key()))
                    .is_some_and(|url| {
                        url.starts_with(&format!("/api/projects/{project}/jobs/{id}/files/"))
                    }),
        ),
    ];
    let invalid_fields: Vec<_> = checks
        .into_iter()
        .filter_map(|(key, ok)| (!ok).then_some(key))
        .collect();
    if invalid_fields.is_empty() {
        JobRecord::Valid { job }
    } else {
        invalid(format!("字段缺失或无效：{}", invalid_fields.join("、")))
    }
}

fn load_record(input: &[u8]) -> Option<Vec<u8>> {
    let (project, id): (&str, &str) = serde_json::from_slice(input).ok()?;
    let path = "job.json";
    let size = unsafe { regular_file_size(path.as_ptr(), path.len()) };
    if size == -1.0 || size == -2.0 {
        return None;
    }
    if !(0.0..=RECORD_LIMIT as f64).contains(&size) {
        return serde_json::to_vec(&invalid("记录文件类型或大小无效")).ok();
    }
    let file = HostReader::open(path).ok()??;
    let mut bytes = Vec::with_capacity(size as usize);
    file.take(RECORD_LIMIT as u64 + 1)
        .read_to_end(&mut bytes)
        .ok()?;
    let result = if bytes.len() > RECORD_LIMIT {
        invalid("记录文件类型或大小无效")
    } else {
        check_record(project, id, &bytes)
    };
    serde_json::to_vec(&result).ok()
}

fn load_snapshot(input: &[u8]) -> Option<Vec<u8>> {
    #[derive(Deserialize)]
    struct Header {
        id: String,
        revision: f64,
    }
    let (project, revision): (&str, f64) = serde_json::from_slice(input).ok()?;
    let mut file = HostReader::open("snapshot.json").ok()??;
    let mut document = Vec::new();
    file.read_to_end(&mut document).ok()?;
    Some(match serde_json::from_slice::<Header>(&document) {
        Ok(header) if header.id == project && header.revision == revision => document,
        Ok(_) => b"null".to_vec(),
        Err(_) => b"false".to_vec(),
    })
}

fn log_tail() -> Option<Vec<u8>> {
    let (bytes, truncated) = match HostReader::open(LOG).ok()? {
        Some(file) => file.tail(LOG_LIMIT).ok()?,
        None => (Vec::new(), false),
    };
    let offset = if truncated {
        bytes
            .iter()
            .position(|&byte| byte == b'\n')
            .map_or(0, |end| end + 1)
    } else {
        0
    };
    serde_json::to_vec(&json!({
        "text": String::from_utf8_lossy(&bytes[offset..]),
        "truncated": truncated,
    }))
    .ok()
}

fn publish_jobs(input: &[u8]) -> Result<Vec<u8>, Failure> {
    #[derive(Deserialize)]
    struct Queued<'a> {
        id: &'a str,
        record: &'a RawValue,
    }
    #[derive(Deserialize)]
    struct Batch<'a> {
        snapshot: &'a RawValue,
        #[serde(borrow)]
        jobs: Vec<Queued<'a>>,
    }
    let Batch { snapshot, jobs } = serde_json::from_slice(input).map_err(|_| Failure::Invalid)?;
    if jobs.iter().any(|job| !valid_project_id(job.id)) {
        return Err(Failure::Invalid);
    }
    prepare_directory("")?;
    let mut published = Vec::with_capacity(jobs.len());
    let mut frozen = None::<String>;
    for job in jobs {
        let result = (|| {
            if path_exists(job.id) {
                return Err(Failure::Host);
            }
            let stage = create_stage()?;
            let snapshot_path = format!("{stage}/snapshot.json");
            let result = match &frozen {
                Some(source) => clone_snapshot(source, &snapshot_path),
                None => write(&snapshot_path, snapshot.get().as_bytes(), false),
            }
            .and_then(|()| {
                write(
                    &format!("{stage}/job.json"),
                    job.record.get().as_bytes(),
                    false,
                )
            })
            .and_then(|()| replace(&stage, job.id));
            if result.is_err() {
                clear_stage(&stage, true);
            }
            result
        })();
        if let Err(error) = result {
            for directory in published {
                clear_stage(directory, true);
            }
            return Err(error);
        }
        published.push(job.id);
        frozen.get_or_insert_with(|| format!("{}/snapshot.json", job.id));
    }
    Ok(b"true".to_vec())
}

#[derive(Clone, Copy, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
enum Lane {
    Render,
    Bake,
    File,
}

#[derive(Serialize)]
struct ReadyJob {
    id: String,
    lane: Lane,
}

impl Lane {
    fn slot(self) -> usize {
        usize::from(matches!(self, Self::File))
    }
}

#[derive(Default)]
struct JobQueue {
    waiting: VecDeque<ReadyJob>,
    slots: [Option<String>; 2],
}

impl JobQueue {
    fn add(&mut self, jobs: Vec<(String, JobKind)>) {
        self.waiting
            .extend(jobs.into_iter().map(|(id, kind)| ReadyJob {
                id,
                lane: kind.lane(),
            }));
    }

    fn start(&mut self) -> Vec<ReadyJob> {
        let mut ready = Vec::new();
        let mut index = 0;
        while index < self.waiting.len() && self.slots.iter().any(Option::is_none) {
            let slot = self.waiting[index].lane.slot();
            if self.slots[slot].is_some() {
                index += 1;
                continue;
            }
            let job = self.waiting.remove(index).unwrap();
            self.slots[slot] = Some(job.id.clone());
            ready.push(job);
        }
        ready
    }

    fn cancel_waiting(&mut self, id: &str) -> bool {
        let Some(index) = self.waiting.iter().position(|job| job.id == id) else {
            return false;
        };
        self.waiting.remove(index);
        true
    }

    fn finish(&mut self, id: &str) -> bool {
        if let Some(slot) = self
            .slots
            .iter_mut()
            .find(|slot| slot.as_deref() == Some(id))
        {
            *slot = None;
            return true;
        }
        false
    }
}

thread_local! {
    static QUEUE: RefCell<JobQueue> = RefCell::default();
}

#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
enum Event {
    Start,
    Interrupt,
    Cancel,
    Abort,
    Complete,
    Fail,
    Retry,
}

fn transition(input: &[u8]) -> Option<Vec<u8>> {
    let (event, status, reason): (Event, Option<Status>, Option<String>) =
        serde_json::from_slice(input).ok()?;
    let pending = matches!(status, Some(Status::Queued | Status::Running));
    let result = match event {
        Event::Start => json!({"status":"running"}),
        Event::Interrupt if pending => {
            json!({"status":"interrupted","stage":"服务重启，任务已中断；未自动重跑"})
        }
        Event::Cancel if pending => {
            json!({"status":"cancelled","stage":"已取消","cancelRequested":true})
        }
        Event::Abort => json!({"status":"cancelled","stage":"已取消"}),
        Event::Complete => json!({"status":"completed","stage":"已完成"}),
        Event::Fail => json!({"status":"failed","stage":reason,"error":reason}),
        Event::Retry => json!(matches!(
            status,
            Some(Status::Failed | Status::Cancelled | Status::Interrupted)
        )),
        Event::Interrupt | Event::Cancel => json!(null),
    };
    serde_json::to_vec(&result).ok()
}

/// # Safety
/// `input` must be readable for `length` initialized bytes.
#[no_mangle]
pub unsafe extern "C" fn jobs_call(operation: u32, input: *const u8, length: usize) -> u64 {
    let bytes = unsafe { from_raw_parts(input, length) };
    output(match operation {
        0 => load_record(bytes),
        1 => QUEUE.with_borrow_mut(|queue| serde_json::to_vec(&queue.start()).ok()),
        2 => transition(bytes),
        3 => publish_jobs(bytes).ok(),
        4 => load_snapshot(bytes),
        5 => log_tail(),
        6 => append(LOG, bytes).ok().map(|()| b"true".to_vec()),
        7 => serde_json::from_slice(bytes).ok().map(|jobs| {
            QUEUE.with_borrow_mut(|queue| queue.add(jobs));
            b"true".to_vec()
        }),
        8 | 9 => serde_json::from_slice(bytes).ok().and_then(|id: &str| {
            let removed = QUEUE.with_borrow_mut(|queue| {
                if operation == 8 {
                    queue.cancel_waiting(id)
                } else {
                    queue.finish(id)
                }
            });
            serde_json::to_vec(&removed).ok()
        }),
        _ => None,
    })
}
