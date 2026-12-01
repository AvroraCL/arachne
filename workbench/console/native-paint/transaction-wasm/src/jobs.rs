use crate::{job_output::LOG, output};
use crate::transaction::{
    append, clear_stage, clone_snapshot, create_stage, path_exists, prepare_directory, replace,
    replace_staged_file, take_host_error, valid_project_id, write, Failure, HostReader,
};
use indexmap::IndexMap;
use serde::{Deserialize, Deserializer, Serialize};
use serde_json::{json, value::RawValue};
use std::{
    cell::{Cell, RefCell},
    collections::{BTreeMap, VecDeque},
    io::Read,
    slice::from_raw_parts,
};

const RECORD_LIMIT: usize = 32 * 1024 * 1024;
const LOG_LIMIT: usize = 32 * 1024;

#[link(wasm_import_module = "files")]
extern "C" {
    fn regular_file_size(path: *const u8, length: usize) -> f64;
}

#[link(wasm_import_module = "text")]
extern "C" {
    fn compare_local(a: *const u8, a_length: usize, b: *const u8, b_length: usize) -> i32;
}

#[link(wasm_import_module = "clock")]
extern "C" {
    fn valid_timestamp(text: *const u8, length: usize) -> bool;
}

#[derive(Clone, Copy, Deserialize, Serialize)]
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

#[derive(Clone, Copy, Deserialize)]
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

impl Status {
    fn pending(self) -> bool {
        matches!(self, Self::Queued | Self::Running)
    }
}

#[derive(Serialize)]
#[serde(transparent)]
struct Record {
    raw: Box<RawValue>,
    #[serde(skip)]
    created: String,
    #[serde(skip)]
    status: Status,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Damaged<'a> {
    id: &'a str,
    project_id: &'a str,
    status: &'static str,
    stage: &'static str,
    error: String,
}

#[derive(Serialize)]
#[serde(untagged)]
enum Job<'a> {
    Valid(Record),
    Damaged(Damaged<'a>),
}

fn damaged<'a>(project: &'a str, id: &'a str, reason: &str) -> Damaged<'a> {
    Damaged {
        id,
        project_id: project,
        status: "corrupt",
        stage: "任务记录无法恢复",
        error: format!("任务 {id} 无法恢复：{reason}。原始 job.json 已保留。"),
    }
}

fn check_record(project: &str, id: &str, bytes: Vec<u8>) -> Result<Record, String> {
    let job = String::from_utf8(bytes)
        .ok()
        .and_then(|mut text| {
            text.truncate(text.trim_end_matches([' ', '\n', '\r', '\t']).len());
            RawValue::from_string(text).ok()
        })
        .ok_or("JSON 格式无效或文件不完整")?;
    let Ok(fields) = serde_json::from_str::<BTreeMap<String, &RawValue>>(job.get()) else {
        return Err("记录必须是 JSON 对象".into());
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
            created
                .as_ref()
                .is_some_and(|text| unsafe { valid_timestamp(text.as_ptr(), text.len()) }),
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
        Ok(Record {
            raw: job,
            created: created.unwrap(),
            status: status.unwrap(),
        })
    } else {
        Err(format!("字段缺失或无效：{}", invalid_fields.join("、")))
    }
}

fn read_record(path: &str) -> Result<Option<Vec<u8>>, &'static str> {
    let size = unsafe { regular_file_size(path.as_ptr(), path.len()) };
    if size == -2.0 {
        return Ok(None);
    }
    if size == -1.0 {
        return Err("无法读取记录（读取失败）");
    }
    if !(0.0..=RECORD_LIMIT as f64).contains(&size) {
        return Err("记录文件类型或大小无效");
    }
    let Some(file) = HostReader::open(path).map_err(|_| "无法读取记录（读取失败）")?
    else {
        return Ok(None);
    };
    let mut bytes = Vec::with_capacity(size as usize);
    file.take(RECORD_LIMIT as u64 + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| "无法读取记录（读取失败）")?;
    if bytes.len() > RECORD_LIMIT {
        return Err("记录文件类型或大小无效");
    }
    Ok(Some(bytes))
}

type Failures = BTreeMap<String, BTreeMap<String, String>>;

thread_local! {
    static FAILED_RECOVERY: RefCell<Failures> = RefCell::default();
}

fn remember_failure(project: &str, id: &str, reason: String) {
    FAILED_RECOVERY.with_borrow_mut(|projects| {
        projects
            .entry(project.into())
            .or_default()
            .insert(id.into(), reason);
    });
}

fn job_file(id: &str) -> String {
    format!("{id}/job.json")
}

fn job<'a>(project: &'a str, id: &'a str) -> Option<Job<'a>> {
    if !valid_project_id(id) {
        return None;
    }
    let bytes = read_record(&job_file(id));
    if let Some(code) = take_host_error() {
        return Some(Job::Damaged(damaged(
            project,
            id,
            &format!("无法读取记录（{code}）"),
        )));
    }
    let record = match bytes {
        Ok(Some(bytes)) => check_record(project, id, bytes),
        Ok(None) => return None,
        Err(reason) => Err(reason.into()),
    };
    Some(match record {
        Ok(record) => FAILED_RECOVERY.with_borrow(|projects| {
            if let Some(reason) = projects.get(project).and_then(|records| records.get(id)) {
                Job::Damaged(damaged(project, id, reason))
            } else {
                Job::Valid(record)
            }
        }),
        Err(reason) => Job::Damaged(damaged(project, id, &reason)),
    })
}

fn compare_local_text(a: &str, b: &str) -> std::cmp::Ordering {
    unsafe { compare_local(a.as_ptr(), a.len(), b.as_ptr(), b.len()) }.cmp(&0)
}

fn job_list<'a>(project: &'a str, ids: &[&'a str]) -> Vec<(&'a str, Job<'a>)> {
    fn created<'a>(job: &'a Job<'_>) -> &'a str {
        match job {
            Job::Valid(record) => &record.created,
            Job::Damaged(_) => "",
        }
    }
    let mut jobs: Vec<_> = ids
        .iter()
        .filter_map(|&id| Some((id, job(project, id)?)))
        .collect();
    jobs.sort_by(|(a_id, a), (b_id, b)| {
        compare_local_text(created(b), created(a)).then_with(|| compare_local_text(a_id, b_id))
    });
    jobs
}

fn load_record(input: &[u8]) -> Option<Vec<u8>> {
    let (project, id): (&str, &str) = serde_json::from_slice(input).ok()?;
    serde_json::to_vec(&job(project, id)?).ok()
}

fn list_records(input: &[u8]) -> Option<Vec<u8>> {
    let (project, ids): (&str, Vec<&str>) = serde_json::from_slice(input).ok()?;
    let jobs: Vec<_> = job_list(project, &ids)
        .into_iter()
        .map(|(_, record)| record)
        .collect();
    serde_json::to_vec(&jobs).ok()
}

type Fields<'a> = IndexMap<&'a str, &'a RawValue>;

fn save_change(
    id: &str,
    record: &RawValue,
    patch: Fields<'_>,
    updated: &RawValue,
) -> Result<Vec<u8>, Failure> {
    let mut fields: Fields<'_> =
        serde_json::from_str(record.get()).map_err(|_| Failure::Invalid)?;
    fields.extend(patch);
    fields.insert("updated", updated);
    let bytes = serde_json::to_vec(&fields).map_err(|_| Failure::Invalid)?;
    replace_staged_file(&job_file(id), &bytes)?;
    Ok(bytes)
}

fn change_record(input: &[u8]) -> Option<Vec<u8>> {
    let (id, record, patch, updated): (&str, &RawValue, Fields<'_>, &RawValue) =
        serde_json::from_slice(input).ok()?;
    if !valid_project_id(id) {
        return None;
    }
    let record = save_change(id, record, patch, updated).ok()?;
    changed_jobs(1);
    Some(record)
}

fn recover_records(input: &[u8]) -> Option<Vec<u8>> {
    let (project, ids, timestamp): (&str, Vec<&str>, &RawValue) =
        serde_json::from_slice(input).ok()?;
    let patch: Fields<'_> = serde_json::from_str(
        r#"{"status":"interrupted","stage":"服务重启，任务已中断；未自动重跑"}"#,
    )
    .ok()?;
    let mut saved = 0;
    let mut warnings = Vec::new();
    for (id, record) in job_list(project, &ids) {
        match record {
            Job::Damaged(record) => warnings.push(record.error),
            Job::Valid(record) if record.status.pending() => {
                let result = save_change(id, &record.raw, patch.clone(), timestamp);
                let host_error = take_host_error();
                if result.is_ok() && host_error.is_none() {
                    saved += 1;
                } else {
                    let code = host_error.as_deref().unwrap_or("写入失败");
                    let reason = format!("无法写入中断状态（{code}）");
                    warnings.push(damaged(project, id, &reason).error);
                    remember_failure(project, id, reason);
                }
            }
            Job::Valid(_) => {}
        }
    }
    changed_jobs(saved);
    serde_json::to_vec(&json!({"saved":saved,"warnings":warnings})).ok()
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

fn publish_jobs(snapshot: &RawValue, jobs: &[QueuedJob<'_>]) -> Result<(), Failure> {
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
    Ok(())
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Submission<'a> {
    id: &'a str,
    #[serde(rename = "type")]
    kind: JobKind,
    created: &'a str,
    request_id: Option<&'a RawValue>,
    retry_of: Option<&'a str>,
    #[serde(default, borrow)]
    task: Option<Task<'a>>,
    #[serde(borrow)]
    fields: Fields<'a>,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct Task<'a> {
    #[serde(
        default,
        borrow,
        deserialize_with = "present",
        skip_serializing_if = "Option::is_none"
    )]
    lab_id: Option<&'a RawValue>,
    #[serde(
        default,
        borrow,
        deserialize_with = "present",
        skip_serializing_if = "Option::is_none"
    )]
    task_id: Option<&'a RawValue>,
    #[serde(
        default,
        borrow,
        deserialize_with = "present",
        skip_serializing_if = "Option::is_none"
    )]
    attempt_id: Option<&'a RawValue>,
}

fn present<'de, D: Deserializer<'de>>(input: D) -> Result<Option<&'de RawValue>, D::Error> {
    <&RawValue>::deserialize(input).map(Some)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct JobRecord<'a> {
    id: &'a str,
    project_id: &'a str,
    #[serde(rename = "type")]
    kind: JobKind,
    revision: u64,
    retry_of: Option<&'a str>,
    request_id: &'a RawValue,
    task: Option<Task<'a>>,
    status: &'static str,
    stage: &'static str,
    created: &'a str,
    updated: &'a str,
    #[serde(flatten)]
    fields: Fields<'a>,
}

struct QueuedJob<'a> {
    id: &'a str,
    kind: JobKind,
    record: Box<RawValue>,
}

fn submit_jobs(input: &[u8]) -> Result<Vec<u8>, Failure> {
    #[derive(Deserialize)]
    struct Snapshot {
        id: String,
        revision: u64,
    }
    let (snapshot, submissions, updated): (&RawValue, Vec<Submission<'_>>, &str) =
        serde_json::from_slice(input).map_err(|_| Failure::Invalid)?;
    let project: Snapshot = serde_json::from_str(snapshot.get()).map_err(|_| Failure::Invalid)?;
    let null = RawValue::NULL;
    let jobs: Vec<_> = submissions
        .into_iter()
        .map(|mut item| {
            if !valid_project_id(item.id) {
                return Err(Failure::Invalid);
            }
            let request_id = item
                .fields
                .shift_remove("requestId")
                .or(item.request_id)
                .unwrap_or(null);
            let record = serde_json::value::to_raw_value(&JobRecord {
                id: item.id,
                project_id: &project.id,
                kind: item.kind,
                revision: project.revision,
                request_id,
                retry_of: item.retry_of,
                task: item.task,
                status: "queued",
                stage: "等待执行",
                created: item.created,
                updated,
                fields: item.fields,
            })
            .map_err(|_| Failure::Invalid)?;
            Ok(QueuedJob {
                id: item.id,
                kind: item.kind,
                record,
            })
        })
        .collect::<Result<_, Failure>>()?;
    let records: Vec<_> = jobs.iter().map(|job| job.record.as_ref()).collect();
    let reply = serde_json::to_vec(&records).map_err(|_| Failure::Invalid)?;
    publish_jobs(snapshot, &jobs)?;
    QUEUE.with_borrow_mut(|queue| queue.add(jobs.iter().map(|job| (job.id.to_owned(), job.kind))));
    changed_jobs(jobs.len());
    Ok(reply)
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
    fn add(&mut self, jobs: impl IntoIterator<Item = (String, JobKind)>) {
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
    static UPDATES: Cell<u64> = const { Cell::new(0) };
}

fn changed_jobs(count: usize) {
    UPDATES.with(|version| version.set(version.get() + count as u64));
}

#[no_mangle]
pub extern "C" fn job_updates() -> u64 {
    UPDATES.get()
}

#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
enum Event {
    Start,
    Cancel,
    Abort,
    Complete,
    Fail,
    Retry,
}

fn transition(input: &[u8]) -> Option<Vec<u8>> {
    let (event, status, reason): (Event, Option<Status>, Option<String>) =
        serde_json::from_slice(input).ok()?;
    let pending = status.is_some_and(Status::pending);
    let result = match event {
        Event::Start => json!({"status":"running"}),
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
        Event::Cancel => json!(null),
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
        3 => submit_jobs(bytes).ok(),
        4 => load_snapshot(bytes),
        5 => log_tail(),
        6 => append(LOG, bytes).ok().map(|()| b"true".to_vec()),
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
        10 => list_records(bytes),
        11 => recover_records(bytes),
        12 => change_record(bytes),
        13 => {
            serde_json::from_slice(bytes)
                .ok()
                .map(|(project, id, reason): (&str, &str, String)| {
                    remember_failure(project, id, reason);
                    changed_jobs(1);
                    b"true".to_vec()
                })
        }
        _ => None,
    })
}
