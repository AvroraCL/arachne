use crate::transaction::{append, take_host_error, valid_project_id, HostReader};
use crate::{
    job_output::LOG,
    job_records::{job_file, Fields, JobKind},
    output,
    project_snapshot::{invalidate_jobs, record_job_progress},
};
use serde::{Deserialize, Serialize};
use serde_json::{json, value::RawValue, Value};
use std::{
    cell::RefCell,
    collections::{BTreeMap, HashMap, HashSet, VecDeque},
    io::Read,
    slice::from_raw_parts,
};

pub(crate) const RECORD_LIMIT: usize = 32 * 1024 * 1024;
const LOG_LIMIT: usize = 32 * 1024;

#[link(wasm_import_module = "files")]
extern "C" {
    fn regular_file_size(path: *const u8, length: usize) -> f64;
    fn job_file_stamp(path: *const u8, length: usize, bytes: *mut u8, capacity: usize) -> i32;
    fn replace_file(path: *const u8, length: usize, data: *const u8, bytes: usize) -> i32;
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
    #[serde(skip)]
    kind: JobKind,
    #[serde(skip)]
    revision: f64,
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

#[derive(Clone, Copy)]
enum JobQuery<'a> {
    All,
    Exact(&'a Value),
    Prefix(&'a str),
    ViewportBake,
    ReusableBakes(f64),
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RecordProbe<'a> {
    #[serde(borrow)]
    request_id: Option<&'a RawValue>,
    #[serde(borrow)]
    status: Option<&'a RawValue>,
    #[serde(rename = "type")]
    #[serde(borrow)]
    kind: Option<&'a RawValue>,
    #[serde(borrow)]
    revision: Option<&'a RawValue>,
    #[serde(borrow)]
    color_url: Option<&'a RawValue>,
}

impl JobQuery<'_> {
    fn might_match(self, bytes: &[u8]) -> bool {
        if matches!(self, Self::All) {
            return true;
        }
        // Full validation still handles malformed or ambiguous records. This
        // scan only rejects records whose valid header cannot match the query.
        let Ok(header) = serde_json::from_slice::<RecordProbe<'_>>(bytes) else {
            return true;
        };
        match self {
            Self::All => true,
            Self::Exact(_) | Self::Prefix(_) => {
                self.includes_request(header.request_id.map_or("", RawValue::get))
            }
            Self::ViewportBake | Self::ReusableBakes(_) => {
                let completed = header.status.is_some_and(|status| {
                    matches!(serde_json::from_str(status.get()), Ok(Status::Completed))
                });
                if !completed {
                    return false;
                }
                if let Self::ReusableBakes(limit) = self {
                    header.revision.is_some_and(|revision| {
                        serde_json::from_str::<f64>(revision.get()).is_ok_and(|number| number <= limit)
                    }) && header.kind.is_some_and(|kind| {
                        matches!(
                            serde_json::from_str(kind.get()),
                            Ok(JobKind::PaintPreview | JobKind::PaintRender)
                        )
                    })
                } else {
                    header.color_url.is_some()
                }
            }
        }
    }

    fn includes_request(self, raw: &str) -> bool {
        match self {
            Self::All | Self::ViewportBake | Self::ReusableBakes(_) => true,
            Self::Exact(expected) => match expected {
                Value::String(text) => serde_json::from_str::<String>(raw)
                    .is_ok_and(|candidate| candidate == *text),
                Value::Number(number) => serde_json::from_str::<f64>(raw)
                    .is_ok_and(|candidate| Some(candidate) == number.as_f64()),
                Value::Bool(flag) => serde_json::from_str::<bool>(raw)
                    .is_ok_and(|candidate| candidate == *flag),
                _ => false,
            },
            Self::Prefix(prefix) => serde_json::from_str::<String>(raw)
                .is_ok_and(|candidate| candidate.starts_with(prefix)),
        }
    }
}

fn check_record(
    project: &str,
    id: &str,
    bytes: Vec<u8>,
    request: JobQuery<'_>,
) -> Result<Option<Record>, String> {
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
    if !request.includes_request(read("requestId")) {
        return Ok(None);
    }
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
        Ok(Some(Record {
            raw: job,
            created: created.unwrap(),
            status: status.unwrap(),
            kind: kind.unwrap(),
            revision: revision.unwrap(),
        }))
    } else {
        Err(format!("字段缺失或无效：{}", invalid_fields.join("、")))
    }
}

fn read_job_file(path: &str, limit: usize) -> Result<Option<Vec<u8>>, &'static str> {
    let size = unsafe { regular_file_size(path.as_ptr(), path.len()) };
    if size == -2.0 {
        return Ok(None);
    }
    if size == -1.0 {
        return Err("无法读取记录（读取失败）");
    }
    if !(0.0..=limit as f64).contains(&size) {
        return Err("记录文件类型或大小无效");
    }
    let Some(file) = HostReader::open(path).map_err(|_| "无法读取记录（读取失败）")?
    else {
        return Ok(None);
    };
    let mut bytes = Vec::with_capacity(size as usize);
    file.take(limit as u64 + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| "无法读取记录（读取失败）")?;
    if bytes.len() > limit {
        return Err("记录文件类型或大小无效");
    }
    Ok(Some(bytes))
}

struct UnsavedTerminal {
    status: Status,
    error: &'static str,
    updated: String,
}

impl UnsavedTerminal {
    fn apply(&self, record: &mut Record) -> Option<()> {
        // Expose the terminal outcome without changing the retained job record.
        let patch = serde_json::value::to_raw_value(&json!({
            "status":self.status,
            "stage":"任务结束状态未保存",
            "error":self.error,
            "updated":self.updated,
            "statusUnwritten":true,
        })).ok()?;
        let mut fields: BTreeMap<String, &RawValue> = serde_json::from_str(record.raw.get()).ok()?;
        fields.extend(serde_json::from_str::<BTreeMap<String, &RawValue>>(patch.get()).ok()?);
        fields.remove("progress");
        record.raw = serde_json::value::to_raw_value(&fields).ok()?;
        record.status = self.status;
        Some(())
    }
}

type UnsavedTerminals = BTreeMap<String, BTreeMap<String, UnsavedTerminal>>;

thread_local! {
    static UNSAVED_TERMINALS: RefCell<UnsavedTerminals> = RefCell::default();
}

fn remember_terminal(project: &str, id: &str, status: Status, code: Option<&str>, updated: String) {
    let error = match code {
        Some("ENOSPC") => "磁盘空间不足，任务结束状态未保存。释放空间后可重试。",
        Some("EACCES" | "EPERM" | "EROFS") => "任务目录不可写，结束状态未保存。恢复写入权限后可重试。",
        _ => "任务结束状态未保存。检查数据目录的空间和写入权限后可重试。",
    };
    UNSAVED_TERMINALS.with_borrow_mut(|projects| {
        projects
            .entry(project.into())
            .or_default()
            .insert(id.into(), UnsavedTerminal { status, error, updated });
    });
    invalidate_jobs(project);
}

fn job<'a>(project: &'a str, id: &'a str, request: JobQuery<'_>) -> Option<Job<'a>> {
    if !valid_project_id(id) {
        return None;
    }
    let bytes = read_job_file(&job_file(id), RECORD_LIMIT);
    if let Some(code) = take_host_error() {
        return Some(Job::Damaged(damaged(
            project,
            id,
            &format!("无法读取记录（{code}）"),
        )));
    }
    let record = match bytes {
        Ok(Some(bytes)) if request.might_match(&bytes) => check_record(project, id, bytes, request),
        Ok(_) => return None,
        Err(reason) => Err(reason.into()),
    };
    Some(match record {
        Ok(None) => return None,
        Ok(Some(mut record)) => {
            if record.status.pending() {
                UNSAVED_TERMINALS.with_borrow(|projects| {
                    if let Some(terminal) = projects.get(project).and_then(|records| records.get(id)) {
                        terminal.apply(&mut record)?;
                    }
                    Some(())
                })?;
            }
            Job::Valid(record)
        }
        Err(reason) => Job::Damaged(damaged(project, id, &reason)),
    })
}

fn compare_local_text(a: &str, b: &str) -> std::cmp::Ordering {
    unsafe { compare_local(a.as_ptr(), a.len(), b.as_ptr(), b.len()) }.cmp(&0)
}

fn newest_first(a_id: &str, a_created: &str, b_id: &str, b_created: &str) -> std::cmp::Ordering {
    compare_local_text(b_created, a_created).then_with(|| compare_local_text(a_id, b_id))
}

fn job_list<'a>(
    project: &'a str,
    ids: &[&'a str],
    request: JobQuery<'_>,
    include: impl Fn(&Job<'a>) -> bool,
) -> Vec<(&'a str, Job<'a>)> {
    fn created<'a>(job: &'a Job<'_>) -> &'a str {
        match job {
            Job::Valid(record) => &record.created,
            Job::Damaged(_) => "",
        }
    }
    let mut jobs: Vec<_> = ids
        .iter()
        .filter_map(|&id| Some((id, job(project, id, request).filter(&include)?)))
        .collect();
    jobs.sort_by(|(a_id, a), (b_id, b)| {
        newest_first(a_id, created(a), b_id, created(b))
    });
    jobs
}

fn load_record(input: &[u8]) -> Option<Vec<u8>> {
    let (project, id): (&str, &str) = serde_json::from_slice(input).ok()?;
    serde_json::to_vec(&job(project, id, JobQuery::All)?).ok()
}

fn list_records(input: &[u8]) -> Option<Vec<u8>> {
    let (project, ids): (&str, Vec<&str>) = serde_json::from_slice(input).ok()?;
    serde_json::to_vec(&project_jobs(project, &ids)).ok()
}

pub(super) fn project_jobs<'a>(project: &'a str, ids: &[&'a str]) -> impl Serialize + 'a {
    job_list(project, ids, JobQuery::All, |_| true)
        .into_iter()
        .map(|(_, record)| record)
        .collect::<Vec<_>>()
}

fn find_request_records(input: &[u8]) -> Option<Vec<u8>> {
    #[derive(Deserialize)]
    #[serde(rename_all = "lowercase")]
    enum Mode {
        Exact,
        Prefix,
    }
    let (project, ids, key, mode): (&str, Vec<&str>, Value, Mode) =
        serde_json::from_slice(input).ok()?;
    // Preserve list ordering, including ties, for retries of older projects.
    let valid = |job: &Job<'_>| matches!(job, Job::Valid(_));
    match mode {
        Mode::Exact => {
            let best = job_list(project, &ids, JobQuery::Exact(&key), valid)
                .into_iter()
                .next()
                .map(|(_, job)| job);
            serde_json::to_vec(&best).ok()
        }
        Mode::Prefix => {
            let jobs: Vec<_> = job_list(project, &ids, JobQuery::Prefix(key.as_str()?), valid)
                .into_iter()
                .map(|(_, job)| job)
                .collect();
            serde_json::to_vec(&jobs).ok()
        }
    }
}

fn load_snapshot(input: &[u8]) -> Option<Vec<u8>> {
    #[derive(Deserialize)]
    struct Header {
        id: String,
        revision: f64,
    }
    let (project, revision, limit): (&str, f64, usize) = serde_json::from_slice(input).ok()?;
    let document = match read_job_file("snapshot.json", limit) {
        Ok(document) => document?,
        Err(_) => return Some(b"false".to_vec()),
    };
    Some(match serde_json::from_slice::<Header>(&document) {
        Ok(header) if header.id == project && header.revision == revision => document,
        Ok(_) => b"null".to_vec(),
        Err(_) => b"false".to_vec(),
    })
}

fn viewport_bake(record: &Record) -> Option<Vec<u8>> {
    #[derive(Serialize)]
    #[serde(rename_all = "camelCase")]
    struct Baked<'a> {
        status: &'static str,
        revision: f64,
        color_url: String,
        material_urls: Option<&'a RawValue>,
        paint_report: Report<'a>,
    }
    #[derive(Serialize)]
    #[serde(rename_all = "camelCase")]
    struct Report<'a> {
        #[serde(skip_serializing_if = "Option::is_none")]
        active_channels: Option<&'a RawValue>,
    }

    let fields: BTreeMap<String, &RawValue> = serde_json::from_str(record.raw.get()).ok()?;
    let color_url = serde_json::from_str::<String>(fields.get("colorUrl")?.get()).ok()?;
    if color_url.is_empty() {
        return None;
    }
    let active_channels = fields
        .get("paintReport")
        .and_then(|report| serde_json::from_str::<BTreeMap<String, &RawValue>>(report.get()).ok())
        .and_then(|report| report.get("activeChannels").copied());
    serde_json::to_vec(&Baked {
        status: "completed",
        revision: record.revision,
        color_url,
        material_urls: fields.get("materialUrls").copied(),
        paint_report: Report { active_channels },
    })
    .ok()
}

#[derive(Default)]
struct ViewportBakes {
    project: String,
    jobs: HashMap<String, CachedBake>,
}

struct CachedBake {
    stamp: Vec<u8>,
    bake: Option<(String, Vec<u8>)>,
}

impl ViewportBakes {
    fn latest(&mut self, project: &str, ids: &[&str]) -> Vec<u8> {
        if self.project != project {
            self.project = project.to_owned();
            self.jobs.clear();
        }
        let listed: HashSet<_> = ids.iter().copied().collect();
        self.jobs.retain(|id, _| listed.contains(id.as_str()));
        // Device, inode, size and two nanosecond timestamps in decimal form.
        let mut bytes = [0u8; 128];
        for &id in ids.iter().filter(|id| valid_project_id(id)) {
            let file = job_file(id);
            let len = unsafe {
                job_file_stamp(file.as_ptr(), file.len(), bytes.as_mut_ptr(), bytes.len())
            };
            if len <= 0 {
                take_host_error();
                self.jobs.remove(id);
                continue;
            }
            let stamp = &bytes[..len as usize];
            if self.jobs.get(id).is_some_and(|entry| entry.stamp == stamp) {
                continue;
            }
            let bake = match job(project, id, JobQuery::ViewportBake) {
                Some(Job::Valid(record)) if matches!(record.status, Status::Completed) => {
                    viewport_bake(&record).map(|projection| (record.created, projection))
                }
                Some(Job::Damaged(_)) => {
                    self.jobs.remove(id);
                    continue;
                }
                _ => None,
            };
            self.jobs.insert(
                id.to_owned(),
                CachedBake { stamp: stamp.into(), bake },
            );
        }
        self.jobs
            .iter()
            .filter_map(|(id, entry)| {
                let (created, projection) = entry.bake.as_ref()?;
                Some((id, created, projection))
            })
            .min_by(|(a_id, a_created, _), (b_id, b_created, _)| {
                newest_first(a_id, a_created, b_id, b_created)
            })
            .map_or_else(|| b"null".to_vec(), |(_, _, projection)| projection.clone())
    }
}

thread_local! {
    static VIEWPORT_BAKES: RefCell<ViewportBakes> = RefCell::default();
}

fn latest_viewport_bake(input: &[u8]) -> Option<Vec<u8>> {
    let (project, ids): (&str, Vec<&str>) = serde_json::from_slice(input).ok()?;
    Some(VIEWPORT_BAKES.with_borrow_mut(|cache| cache.latest(project, &ids)))
}

fn reusable_bakes(input: &[u8]) -> Option<Vec<u8>> {
    let (project, ids, revision): (&str, Vec<&str>, f64) = serde_json::from_slice(input).ok()?;
    let mut candidates = Vec::new();
    for id in ids {
        if let Some(Job::Valid(record)) = job(project, id, JobQuery::ReusableBakes(revision)) {
            if matches!(record.status, Status::Completed)
                && matches!(record.kind, JobKind::PaintPreview | JobKind::PaintRender)
                && record.revision <= revision
            {
                candidates.push((id, record.created));
            }
        }
    }
    candidates.sort_by(|(a_id, a_created), (b_id, b_created)| {
        newest_first(a_id, a_created, b_id, b_created)
    });
    let ids: Vec<_> = candidates.into_iter().map(|(id, _)| id).collect();
    serde_json::to_vec(&ids).ok()
}

fn publish_record(
    project: &str,
    id: &str,
    record: &RawValue,
    patch: &Fields<'_>,
    updated: &RawValue,
) -> Option<Vec<u8>> {
    let mut fields: Fields<'_> = serde_json::from_str(record.get()).ok()?;
    fields.extend(patch.iter().map(|(&key, &value)| (key, value)));
    fields.insert("updated", updated);
    let bytes = serde_json::to_vec(&fields).ok()?;
    let target = job_file(id);
    let saved = unsafe { replace_file(target.as_ptr(), target.len(), bytes.as_ptr(), bytes.len()) };
    if saved != 0 {
        return None;
    }
    let progress = patch.get("progress").filter(|progress| {
        (patch.len() == 1 || (patch.len() == 2 && patch.contains_key("stage"))) && progress.get().starts_with('{')
            && fields.get("status").is_some_and(|status| status.get() == "\"running\"")
    });
    if let Some(progress) = progress {
        record_job_progress(project, id, progress, updated, patch.get("stage").copied());
    } else {
        invalidate_jobs(project);
    }
    Some(bytes)
}

fn write_update(input: &[u8]) -> Option<Vec<u8>> {
    let (project, id, record, patch, updated): (&str, &str, &RawValue, Fields<'_>, &RawValue) =
        serde_json::from_slice(input).ok()?;
    if !valid_project_id(project) || !valid_project_id(id) {
        return None;
    }
    publish_record(project, id, record, &patch, updated)
}

fn log_tail() -> Option<Vec<u8>> {
    // One extra byte distinguishes a full first line from a partial one.
    let (bytes, skipped) = match HostReader::open(LOG).ok()? {
        Some(file) => file.tail(LOG_LIMIT + 1).ok()?,
        None => (Vec::new(), false),
    };
    let truncated = skipped || bytes.len() > LOG_LIMIT;
    let mut offset = bytes.len().saturating_sub(LOG_LIMIT);
    if truncated && !bytes[..offset].ends_with(b"\n") {
        let tail = &bytes[offset..];
        if let Some(end) = tail.iter().position(|&b| b == b'\n').filter(|&i| i + 1 < tail.len()) {
            offset += end + 1;
        } else {
            // A single diagnostic can fill the entire window, even with a
            // trailing newline. Keep it and skip any split UTF-8 prefix.
            offset += tail.iter().take(3).take_while(|&&b| b & 0xc0 == 0x80).count();
        }
    }
    serde_json::to_vec(&json!({
        "text": String::from_utf8_lossy(&bytes[offset..]),
        "truncated": truncated,
    }))
    .ok()
}

#[derive(Clone, Copy)]
enum Slot {
    Device,
    File,
}

impl JobKind {
    fn slot(&self) -> Slot {
        match self {
            Self::PaintRender | Self::PaintExport | Self::PaintDraft | Self::PaintPreview => Slot::Device,
            Self::PaintBackup | Self::PaintTextureExport | Self::PaintGlbExport => Slot::File,
        }
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Published {
    id: String,
    project_id: String,
    #[serde(rename = "type")]
    kind: JobKind,
}

struct WaitingJob {
    identity: Published,
    job: Box<RawValue>,
}

#[derive(Default)]
struct JobQueue {
    waiting: VecDeque<WaitingJob>,
    slots: [Option<String>; 2],
    closing: bool,
}

impl JobQueue {
    // Count only work that competes for the same slot, across all projects.
    // Return no identities from another project.
    fn position(&self, project: &str, id: &str) -> Option<usize> {
        let mut waiting = [0usize; 2];
        for item in &self.waiting {
            let lane = item.identity.kind.slot() as usize;
            waiting[lane] += 1;
            if item.identity.project_id == project && item.identity.id == id {
                return Some(waiting[lane]);
            }
        }
        None
    }

    fn busy(&self) -> bool {
        !self.waiting.is_empty() || self.slots.iter().any(Option::is_some)
    }

    fn start(&mut self) -> Vec<Box<RawValue>> {
        let mut ready = Vec::new();
        if self.closing {
            return ready;
        }
        let mut index = 0;
        while index < self.waiting.len() && self.slots.iter().any(Option::is_none) {
            let slot = self.waiting[index].identity.kind.slot() as usize;
            if self.slots[slot].is_some() {
                index += 1;
                continue;
            }
            let job = self.waiting.remove(index).unwrap();
            self.slots[slot] = Some(job.identity.id.clone());
            ready.push(job.job);
        }
        ready
    }

    fn cancel_waiting(&mut self, project: &str, id: &str) -> Option<Box<RawValue>> {
        let index = self
            .waiting
            .iter()
            .position(|job| job.identity.id == id && job.identity.project_id == project)?;
        self.waiting.remove(index).map(|job| job.job)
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

// Keep queue ownership in the service. Only published jobs may enter it.
fn enqueue_published(input: &[u8]) -> Option<Vec<u8>> {
    let records: Vec<Box<RawValue>> = serde_json::from_slice(input).ok()?;
    let jobs: Vec<_> = records
        .into_iter()
        .map(|job| {
            let identity: Published = serde_json::from_str(job.get())?;
            Ok(WaitingJob { identity, job })
        })
        .collect::<Result<_, serde_json::Error>>()
        .ok()?;
    QUEUE.with_borrow_mut(|queue| {
        if queue.closing {
            return None;
        }
        for job in &jobs {
            invalidate_jobs(&job.identity.project_id);
        }
        queue.waiting.extend(jobs);
        Some(b"true".to_vec())
    })
}

fn recover_records(input: &[u8]) -> Option<Vec<u8>> {
    let (project, ids, updated): (&str, Vec<&str>, &RawValue) = serde_json::from_slice(input).ok()?;
    let timestamp: String = serde_json::from_str(updated.get()).ok()?;
    let patch: Fields<'_> = serde_json::from_str(
        r#"{"status":"interrupted","stage":"服务重启，任务已中断；未自动重跑"}"#,
    )
    .ok()?;
    let mut warnings = Vec::new();
    let mut failed_writes = Vec::new();
    for (id, record) in job_list(project, &ids, JobQuery::All, |job| {
        !matches!(job, Job::Valid(record) if !record.status.pending())
    }) {
        match record {
            Job::Damaged(record) => warnings.push(record.error),
            Job::Valid(record) if record.status.pending() => {
                if publish_record(project, id, &record.raw, &patch, updated).is_none() {
                    let code = take_host_error();
                    let reason = format!("无法写入中断状态（{}）", code.as_deref().unwrap_or("写入失败"));
                    failed_writes.push(damaged(project, id, &reason).error);
                    remember_terminal(project, id, Status::Interrupted, code.as_deref(), timestamp.clone());
                }
            }
            Job::Valid(_) => {}
        }
    }
    warnings.extend(failed_writes);
    serde_json::to_vec(&warnings).ok()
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
        3 => enqueue_published(bytes),
        4 => QUEUE.with_borrow(|queue| serde_json::to_vec(&queue.busy()).ok()),
        5 => log_tail(),
        6 => append(LOG, bytes).ok().map(|()| b"true".to_vec()),
        7 => QUEUE.with_borrow(|queue| serde_json::to_vec(&!queue.closing).ok()),
        8 => serde_json::from_slice(bytes)
            .ok()
            .and_then(|(project, id): (&str, &str)| {
                QUEUE.with_borrow_mut(|queue| {
                    serde_json::to_vec(&queue.cancel_waiting(project, id)).ok()
                })
            }),
        9 => serde_json::from_slice(bytes).ok().and_then(|id: &str| {
            QUEUE.with_borrow_mut(|queue| serde_json::to_vec(&queue.finish(id)).ok())
        }),
        10 => list_records(bytes),
        11 => recover_records(bytes),
        13 => serde_json::from_slice(bytes).ok().and_then(
            |(project, id, status, code, updated): (&str, &str, Status, Option<&str>, String)| {
                if !matches!(status, Status::Failed | Status::Cancelled) {
                    return None;
                }
                remember_terminal(project, id, status, code, updated);
                Some(b"true".to_vec())
            },
        ),
        14 => QUEUE.with_borrow_mut(|queue| {
            queue.closing = true;
            let waiting: Vec<_> = queue
                .waiting
                .iter()
                .map(|job| (&job.identity.project_id, &job.identity.id))
                .collect();
            serde_json::to_vec(&waiting).ok()
        }),
        15 => write_update(bytes),
        16 => find_request_records(bytes),
        17 => load_snapshot(bytes),
        18 => latest_viewport_bake(bytes),
        19 => reusable_bakes(bytes),
        20 => serde_json::from_slice(bytes).ok().and_then(|(project, id): (&str, &str)| {
            QUEUE.with_borrow(|q| serde_json::to_vec(&q.position(project, id)).ok())
        }),
        _ => None,
    })
}
