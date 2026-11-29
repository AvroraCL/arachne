use crate::output;
use serde::{Deserialize, Serialize};
use serde_json::{json, value::RawValue};
use std::{collections::BTreeMap, slice::from_raw_parts};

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
    let delimiter = input.iter().position(|&byte| byte == b'\n')?;
    let (header, body) = input.split_at(delimiter);
    let (project, id): (&str, &str) = serde_json::from_slice(header).ok()?;
    serde_json::to_vec(&check_record(project, id, &body[1..])).ok()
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
    index: usize,
    lane: Lane,
}

#[derive(Serialize)]
struct Schedule {
    keep: Vec<usize>,
    start: Vec<ReadyJob>,
}

fn schedule(input: &[u8]) -> Option<Vec<u8>> {
    let (active, queued): (Vec<Lane>, Vec<(JobKind, bool)>) = serde_json::from_slice(input).ok()?;
    let mut file = false;
    let mut heavy = false;
    for lane in active {
        match lane {
            Lane::File => file = true,
            _ => heavy = true,
        }
    }
    let mut next = Schedule {
        keep: Vec::new(),
        start: Vec::new(),
    };
    for (index, (kind, cancelled)) in queued.into_iter().enumerate() {
        if cancelled {
            continue;
        }
        let lane = kind.lane();
        let slot = match lane {
            Lane::File => &mut file,
            _ => &mut heavy,
        };
        if *slot {
            next.keep.push(index);
        } else {
            *slot = true;
            next.start.push(ReadyJob { index, lane });
        }
    }
    serde_json::to_vec(&next).ok()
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
        1 => schedule(bytes),
        2 => transition(bytes),
        _ => None,
    })
}
