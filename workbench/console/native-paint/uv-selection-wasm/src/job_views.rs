//! Select jobs for the workbench without sending output data across the ABI.

use super::render_options::{recorded_legacy_render, LEGACY_RENDER_RETRY};
use serde::Deserialize;
use serde_json::{json, Value};

#[derive(Clone, Copy, Default, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
enum Status {
    Queued,
    Running,
    Completed,
    Failed,
    Cancelled,
    Interrupted,
    Corrupt,
    #[default]
    #[serde(other)]
    Unknown,
}

impl Status {
    fn active(self) -> bool {
        matches!(self, Self::Queued | Self::Running)
    }

    fn retryable(self) -> bool {
        matches!(self, Self::Failed | Self::Cancelled | Self::Interrupted)
    }
}

#[derive(Default, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "kebab-case")]
enum Kind {
    PaintDraft,
    PaintPreview,
    PaintRender,
    PaintBackup,
    PaintExport,
    PaintTextureExport,
    PaintGlbExport,
    #[default]
    #[serde(other)]
    Unknown,
}

#[derive(Deserialize)]
struct Progress<'a> {
    #[serde(default)]
    phase: &'a str,
    total: Option<f64>,
    sample: Option<f64>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Job<'a> {
    id: &'a str,
    status: Status,
    #[serde(default, rename = "type")]
    kind: Kind,
    revision: Option<u64>,
    #[serde(borrow)]
    progress: Option<Progress<'a>>,
    #[serde(default)]
    has_render: bool,
    #[serde(default)]
    outputs: [bool; 5],
    #[serde(default)]
    pixels: [f64; 2],
    crop: Option<[Value; 2]>,
    #[serde(default)]
    legacy_render: bool,
    #[serde(default)]
    external: bool,
    retry_of: Option<&'a str>,
    #[serde(default)]
    paint_settings: Value,
}

impl Job<'_> {
    fn can_render(&self) -> bool {
        matches!(self.kind, Kind::PaintRender | Kind::PaintExport)
    }

    fn retry_notice(&self, jobs: &[Job<'_>]) -> Option<&'static str> {
        if !self.status.retryable() {
            return None;
        }
        if self.external {
            return Some("请从插件重新授权并提交渲染");
        }
        if self.can_render() && recorded_legacy_render(self.legacy_render, &self.paint_settings) {
            return Some(LEGACY_RENDER_RETRY);
        }
        jobs.iter().any(|j| j.status.active() && j.retry_of == Some(self.id))
            .then_some("此任务正在重试")
    }

    fn has_result(&self) -> bool {
        self.status == Status::Completed && self.has_render
    }

    fn sampling(&self) -> Option<&Progress<'_>> {
        self.progress
            .as_ref()
            .filter(|progress| progress.phase == "sample")
    }
}

#[no_mangle]
pub extern "C" fn render_sample_percent(sample: f64, total: f64) -> i32 {
    if !sample.is_finite() || !total.is_finite() || total <= 0.0 {
        return -1;
    }
    (100.0 * sample / total).round().clamp(0.0, 100.0) as i32
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
enum Filter {
    Active,
    Completed,
    Stopped,
    #[serde(other)]
    All,
}

#[derive(Deserialize)]
#[serde(tag = "view", rename_all = "camelCase")]
enum View<'a> {
    Monitor {
        filter: Filter,
        revision: Option<u64>,
    },
    Render {
        project: bool,
        details: bool,
    },
    Result {
        reference: Option<&'a str>,
        slots: Option<[Option<&'a str>; 4]>,
    },
}

#[derive(Deserialize)]
struct Request<'a> {
    #[serde(flatten)]
    view: View<'a>,
    selected: Option<&'a str>,
    #[serde(borrow)]
    jobs: Vec<Job<'a>>,
}

fn selection(jobs: &[Job<'_>], indices: &[usize], id: Option<&str>) -> Option<usize> {
    id.and_then(|id| indices.iter().copied().find(|&index| jobs[index].id == id))
}

fn recent(indices: &[usize], limit: usize, selected: Option<usize>) -> Vec<usize> {
    let mut visible = indices.iter().take(limit).copied().collect::<Vec<_>>();
    if let Some(index) = selected.filter(|index| !visible.contains(index)) {
        visible.push(index);
    }
    visible
}

fn monitor(
    jobs: &[Job<'_>],
    selected: Option<&str>,
    filter: Filter,
    revision: Option<u64>,
) -> Value {
    let visible = jobs
        .iter()
        .enumerate()
        .filter_map(|(index, job)| {
            let included = match filter {
                Filter::Active => job.status.active(),
                Filter::Completed => job.status == Status::Completed,
                Filter::Stopped => job.status.retryable() || job.status == Status::Corrupt,
                Filter::All => true,
            };
            included.then_some(index)
        })
        .collect::<Vec<_>>();
    let selected = selection(jobs, &visible, selected).or_else(|| visible.first().copied());
    let job = selected.map(|index| &jobs[index]);
    let active = job.is_some_and(|job| job.status.active());
    let retry_notice = job.and_then(|j| j.retry_notice(jobs));
    let retry = retry_notice.is_none() && job.is_some_and(|job| {
        job.status.retryable()
            && job.kind != Kind::Unknown
            && (job.kind == Kind::PaintRender || job.revision == revision)
    });
    let sampling = job.is_some_and(|job| {
        job.status == Status::Running
            && job
                .sampling()
                .is_some_and(|progress| progress.total.is_some_and(|total| total > 0.0))
    });
    let output = job
        .filter(|job| job.status == Status::Completed)
        .and_then(|job| job.outputs.iter().position(|present| *present));

    with_retry_notice(json!({"visible": visible, "selected": selected, "active": active,
        "retry": retry, "sampling": sampling, "output": output}), retry_notice)
}

fn render(jobs: &[Job<'_>], selected: Option<&str>, project: bool, details: bool) -> Value {
    let mut first = None;
    let mut running = None;
    let mut count = 0;
    if project {
        for (index, job) in jobs
            .iter()
            .enumerate()
            .filter(|(_, job)| job.can_render() && job.status.active())
        {
            first.get_or_insert(index);
            count += 1;
            if job.status == Status::Running {
                running.get_or_insert(index);
            }
        }
    }
    let background = running.or(first).map(|index| {
        let percent = jobs[index].sampling().and_then(|progress| {
            let value = render_sample_percent(progress.sample?, progress.total?);
            (value >= 0).then_some(value)
        });
        json!({"index": index, "percent": percent, "others": count - 1})
    });
    if !details {
        return json!({"background": background});
    }

    let indices = jobs
        .iter()
        .enumerate()
        .filter_map(|(index, job)| {
            // Delivery frames can be inspected and downloaded here. Only
            // standalone renders may expose cancel or retry in this dialog.
            (job.kind == Kind::PaintRender || (job.kind == Kind::PaintExport && job.has_result()))
                .then_some(index)
        })
        .collect::<Vec<_>>();
    let selected = if selected.is_some() {
        // A vanished explicit selection must never redirect an action
        // to another image or to an unrelated running job.
        selection(jobs, &indices, selected)
    } else {
        running
            .filter(|index| indices.contains(index))
            .or_else(|| indices.first().copied())
    };
    // A different revision must never stand in for an unfinished render.
    let result = selected.filter(|&index| jobs[index].has_result());
    let job = selected.map(|index| &jobs[index]);
    let active = job.is_some_and(|job| job.status.active());
    let retry_notice = job.and_then(|j| j.retry_notice(jobs));
    let retry = retry_notice.is_none() && job.is_some_and(|job| job.status.retryable());
    let sampling = active && job.and_then(Job::sampling).is_some();
    let pending = indices.iter().any(|&index| jobs[index].status.active());

    with_retry_notice(json!({"background": background, "visible": recent(&indices, 12, selected),
        "selected": selected, "result": result, "active": active,
        "retry": retry, "sampling": sampling, "pending": pending}), retry_notice)
}

fn with_retry_notice(mut plan: Value, notice: Option<&str>) -> Value {
    if let Some(notice) = notice {
        plan["retryNotice"] = json!(notice);
    }
    plan
}

fn result(
    jobs: &[Job<'_>],
    selected: Option<&str>,
    reference: Option<&str>,
    slots: Option<[Option<&str>; 4]>,
) -> Value {
    let available = jobs
        .iter()
        .enumerate()
        .filter_map(|(index, job)| (job.can_render() && job.has_result()).then_some(index))
        .collect::<Vec<_>>();
    let selected = selection(jobs, &available, selected);
    let current = selected.or_else(|| available.first().copied());
    let pending = jobs
        .iter()
        .position(|job| job.can_render() && job.status.active());
    let candidates = current.map_or_else(Vec::new, |index| {
        let job = &jobs[index];
        available
            .iter()
            .copied()
            .filter(|&other| {
                let other = &jobs[other];
                other.id != job.id && other.pixels == job.pixels && other.crop == job.crop
            })
            .collect()
    });
    let reference = selection(jobs, &candidates, reference).or_else(|| candidates.first().copied());

    let mut plan = json!({"visible": recent(&available, 20, selected), "selected": selected,
        "current": current, "pending": pending,
        "references": recent(&candidates, 20, reference), "reference": reference,
        "pixels": current.map_or([0.0; 2], |index| jobs[index].pixels)});
    // Pinned jobs can fall outside the recent menu. Never substitute a
    // different image for an unavailable slot or mismatched crop.
    if let Some(slots) = slots {
        plan["slots"] = json!(slots.map(|id| selection(jobs, &available, id)
            .map(|index| (index, candidates.contains(&index)))));
    }
    plan
}

pub(super) fn process(input: &[u8]) -> Value {
    let Ok(Request {
        view,
        selected,
        jobs,
    }) = serde_json::from_slice(input)
    else {
        return json!({"error": "后台任务视图参数无效"});
    };
    match view {
        View::Monitor { filter, revision } => monitor(&jobs, selected, filter, revision),
        View::Render { project, details } => render(&jobs, selected, project, details),
        View::Result { reference, slots } => result(&jobs, selected, reference, slots),
    }
}
