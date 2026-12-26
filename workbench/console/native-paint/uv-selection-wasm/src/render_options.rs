//! Normalize render requests with the same catalog used by the output panels.

use super::vector_geometry::{length, vector};
use indexmap::IndexMap;
use serde::Deserialize;
use serde_json::{json, Value};

type Result<T> = std::result::Result<T, String>;
const INVALID: &str = "路径追踪参数无效";

#[no_mangle]
pub extern "C" fn should_report_render_sample(
    previous: u32,
    sample: u32,
    total: u32,
    elapsed_ms: f64,
) -> bool {
    // Progress is polled every 1.5 seconds. Keep the first and final samples
    // immediate, and limit intermediate checkpoints to four per second.
    sample > previous && (previous == 0 || sample >= total || elapsed_ms >= 250.0)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Limits {
    pub min_dimension: f64,
    pub max_dimension: f64,
    pub max_samples: f64,
}

#[derive(Deserialize)]
struct Format {
    depths: Vec<f64>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Catalog {
    pub limits: Limits,
    formats: IndexMap<String, Format>,
    png_spaces: Vec<String>,
    exr_spaces: Vec<String>,
    pub default_exr_space: String,
}

impl Catalog {
    pub(super) fn depths(&self, format: &str) -> Option<&[f64]> {
        self.formats
            .get(format)
            .map(|format| format.depths.as_slice())
    }

    pub(super) fn supports_profile(&self, key: &str, value: &Value) -> bool {
        let spaces = if key == "pngSpace" {
            &self.png_spaces
        } else {
            &self.exr_spaces
        };
        value
            .as_str()
            .is_some_and(|space| spaces.iter().any(|name| name == space))
    }
}

fn number(value: Option<&Value>, fallback: f64, low: f64, high: f64) -> Result<f64> {
    let number = match value {
        None => Some(fallback),
        Some(value) => value.as_f64(),
    };
    number
        .filter(|number| (low..=high).contains(number))
        .ok_or_else(|| "路径追踪数值参数超出范围".into())
}

pub(super) fn camera(raw: Option<&Value>) -> Result<Value> {
    let Some(raw) = raw.filter(|raw| !raw.is_null()) else {
        return Ok(Value::Null);
    };
    let projection = raw["projection"]
        .as_str()
        .filter(|projection| matches!(*projection, "perspective" | "orthographic"))
        .ok_or("相机投影无效")?;
    let vec = |key: &str| vector(&raw[key], 1e6).ok_or("相机向量无效");
    let (eye, target, up) = (vec("eye")?, vec("target")?, vec("up")?);
    let [x, y, z] = std::array::from_fn(|i| eye[i] - target[i]);
    let [u, v, w] = up;
    let direction = length([x, y, z]);
    let up_length = length(up);
    let cross = length([y * w - z * v, z * u - x * w, x * v - y * u]);
    if direction < 1e-5 || up_length < 1e-5 || cross / (direction * up_length) < 1e-5 {
        return Err("相机方向或上方向退化".into());
    }
    Ok(json!({
        "projection":projection,"eye":eye,"target":target,"up":up,
        "fov":number(raw.get("fov"),38.0,5.0,120.0)?,
        "orthoHeight":number(raw.get("orthoHeight"),10.0,0.00001,1e6)?
    }))
}

// Old saved presets can contain these fields. Fresh render requests must
// not promise options the built-in backend cannot apply.
pub(super) const RETIRED_RENDER_FIELDS: [&str; 5] =
    ["denoise", "adaptive", "noiseThreshold", "lightPaths", "renderPasses"];

pub(super) const LEGACY_RENDER_RETRY: &str =
    "此任务来自旧版渲染器。请使用当前工程重新出图或导出。";

pub(super) fn recorded_legacy_render(reported: bool, settings: &Value) -> bool {
    reported || settings.as_object().is_some_and(|settings| {
        // The old job writer always stored textureJobId, including null.
        settings.contains_key("textureJobId")
            || RETIRED_RENDER_FIELDS.iter().any(|key| settings.contains_key(*key))
    })
}

pub(super) fn path_trace(raw: &Value, catalog: &Catalog) -> Result<Value> {
    let raw = raw.as_object().ok_or(INVALID)?;
    if let Some(key) = RETIRED_RENDER_FIELDS.iter().find(|key| raw.contains_key(**key)) {
        return Err(format!("内置出图不支持旧渲染设置：{key}"));
    }
    if raw.get("textureJobId").is_some_and(|id| !id.is_null()) {
        return Err("工程渲染使用冻结修订的贴图".into());
    }

    let Limits { min_dimension, max_dimension, max_samples } = catalog.limits;
    let num = |key, default, low, high| number(raw.get(key), default, low, high);
    let width = num("width", 1200.0, min_dimension, max_dimension)?;
    let height = num("height", 900.0, min_dimension, max_dimension)?;
    let samples = num("samples", 64.0, 1.0, max_samples)?;
    let bounces = num("maxBounces", 12.0, 0.0, 64.0)?;
    if [width, height, samples, bounces].iter().any(|value| value.fract() != 0.0) {
        return Err("分辨率、采样数和反弹次数必须为整数".into());
    }
    let device = raw.get("device").map_or(Some("auto"), Value::as_str)
        .filter(|device| matches!(*device, "auto" | "cpu" | "gpu"))
        .ok_or("渲染设备无效")?;
    let transparent = raw.get("transparent").map_or(Some(false), Value::as_bool)
        .ok_or("透明背景设置无效")?;
    let format = raw.get("fileFormat").map_or(Some("PNG"), Value::as_str)
        .ok_or("渲染输出格式无效")?;
    let depths = catalog.depths(format).ok_or("渲染输出格式无效")?;
    let depth = raw.get("bitDepth").map_or(Some(if format == "OPEN_EXR" { 16.0 } else { 8.0 }), Value::as_f64)
        .filter(|depth| depths.contains(depth))
        .ok_or("位深与渲染输出格式不匹配")?;
    let camera = camera(raw.get("camera"))?;
    let mut result = json!({
        "width": width, "height": height, "samples": samples, "camera": camera,
        "maxBounces": bounces, "transparent": transparent, "device": device,
        "fileFormat": format, "bitDepth": depth
    });
    if let Some(value) = raw.get("viewLayer") {
        let name = value.as_str().filter(|s| !s.trim().is_empty()).ok_or("视图层名称无效")?;
        result["viewLayer"] = json!(name);
    }
    if let Some(value)=raw.get("multilayer") {
        if value.as_bool().ok_or("多层输出设置无效")? {
            if format!="OPEN_EXR" {return Err("多层输出需要 OpenEXR".into());}
            result["multilayer"]=json!(true);
        }
    }
    if let Some(enabled) = raw.get("oidn") {
        if enabled.as_bool().ok_or("OIDN 降噪设置无效")? {
            result["oidn"] = json!(true);
        }
    }
    for (key, kind, error) in [
        ("pngSpace", "PNG", "PNG 输出颜色空间无效"),
        ("exrSpace", "OPEN_EXR", "EXR 输出颜色空间无效"),
    ] {
        if let Some(value) = raw.get(key) {
            if format != kind || !catalog.supports_profile(key, value) {
                return Err(error.into());
            }
            result[key] = value.clone();
        }
    }
    Ok(result)
}

#[derive(Deserialize)]
#[serde(
    tag = "operation",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
enum Request {
    PathTrace {
        raw: Value,
        catalog: Catalog,
    },
    JobSubmission {
        request: super::job_submission::Request,
        catalog: Catalog,
    },
    Delivery {
        request: super::render_preferences::Request,
        catalog: Catalog,
    },
    Bookmarks {
        request: super::render_bookmarks::Request,
    },
    Project {
        request: super::render_project::Request,
        catalog: Catalog,
    },
    ProjectRegion {
        value: Value,
    },
    PendingJob {
        jobs: Vec<Value>,
        revision: Value,
        settings: Value,
    },
    Output {
        request: super::render_output::Request,
    },
}

pub(super) fn process(payload: &[u8]) -> Result<Value> {
    match serde_json::from_slice::<Request>(payload).map_err(|_| INVALID)? {
        Request::PathTrace { raw, catalog } => path_trace(&raw, &catalog),
        Request::JobSubmission { request, catalog } => request.plan(&catalog),
        Request::Delivery { request, catalog } => request.apply(&catalog),
        Request::Bookmarks { request } => request.apply(),
        Request::Project { request, catalog } => request.apply(&catalog),
        Request::ProjectRegion { value } => super::render_project::region(&value),
        Request::PendingJob { jobs, revision, settings } => {
            Ok(json!(super::render_project::pending_job(&jobs, &revision, &settings)))
        }
        Request::Output { request } => Ok(request.apply()?),

    }
}
