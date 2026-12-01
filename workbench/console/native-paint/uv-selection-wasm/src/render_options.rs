//! Normalize render requests with the same catalog used by the output panels.

use super::vector_geometry::{length, vector};
use crate::{cycles_light_paths, cycles_passes};
use indexmap::IndexMap;
use serde::Deserialize;
use serde_json::{json, Value};

type Result<T> = std::result::Result<T, String>;
const INVALID: &str = "Cycles 参数无效";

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
        .ok_or_else(|| "Cycles 数值参数超出范围".into())
}

pub(super) fn render_passes(raw: &Value, width: f64, height: f64) -> Result<Vec<&'static str>> {
    let names: Vec<&str> = Deserialize::deserialize(raw).map_err(|_| cycles_passes::INVALID)?;
    let selected = cycles_passes::select(names)?;
    if !selected.is_empty() {
        let channels = cycles_passes::COMBINED.channels.len()
            + selected
                .iter()
                .map(|pass| pass.channels.len())
                .sum::<usize>();
        let bytes = f64::from(cycles_passes::BIT_DEPTH / 8);
        if width * height * bytes * channels as f64 > cycles_passes::BUDGET as f64 {
            return Err("当前分辨率的渲染通道占用较大，请减少通道或降低分辨率".into());
        }
    }
    Ok(cycles_passes::AVAILABLE
        .iter()
        .filter(|pass| selected.iter().any(|entry| entry.id == pass.id))
        .map(|pass| pass.id)
        .collect())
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

pub(super) fn options(raw: &Value, min_dimension: f64, catalog: &Catalog) -> Result<Value> {
    let raw = raw.as_object().ok_or(INVALID)?;
    let Limits {
        max_dimension,
        max_samples,
        ..
    } = catalog.limits;
    let num = |key, default, low, high| number(raw.get(key), default, low, high);
    let width = num("width", 1200.0, min_dimension, max_dimension)?;
    let height = num("height", 900.0, min_dimension, max_dimension)?;
    let samples = num("samples", 64.0, 1.0, max_samples)?;
    if [width, height, samples]
        .iter()
        .any(|value| value.fract() != 0.0)
    {
        return Err("Cycles 分辨率与采样必须为整数".into());
    }
    if raw.get("denoise").is_some_and(|value| !value.is_boolean()) {
        return Err("Cycles 降噪开关无效".into());
    }
    if raw
        .get("device")
        .is_some_and(|value| !matches!(value.as_str(), Some("auto" | "cpu" | "gpu")))
    {
        return Err("Cycles 渲染设备无效".into());
    }
    let format = raw
        .get("fileFormat")
        .map_or(Some("PNG"), Value::as_str)
        .ok_or("Cycles 输出格式无效")?;
    let depths = catalog.depths(format).ok_or("Cycles 输出格式无效")?;
    for (key, kind, error) in [
        ("pngSpace", "PNG", "PNG 输出颜色空间无效"),
        ("exrSpace", "OPEN_EXR", "EXR 输出颜色空间无效"),
    ] {
        if raw
            .get(key)
            .is_some_and(|value| format != kind || !catalog.supports_profile(key, value))
        {
            return Err(error.into());
        }
    }
    if raw
        .get("bitDepth")
        .is_some_and(|value| !value.as_f64().is_some_and(|depth| depths.contains(&depth)))
    {
        return Err("位深与 Cycles 输出格式不匹配".into());
    }
    if ["adaptive", "transparent"]
        .into_iter()
        .any(|key| raw.get(key).is_some_and(|value| !value.is_boolean()))
    {
        return Err("Cycles 开关无效".into());
    }
    num("noiseThreshold", 0.0, 0.0, 1.0)?;
    if num("maxBounces", 12.0, 0.0, 64.0)?.fract() != 0.0 {
        return Err("Cycles 光线反弹次数必须为整数".into());
    }
    let paths = raw
        .get("lightPaths")
        .map(cycles_light_paths::checked)
        .transpose()?;
    let passes = raw
        .get("renderPasses")
        .map(|raw| render_passes(raw, width, height))
        .transpose()?
        .filter(|values| !values.is_empty());
    let texture_job = raw.get("textureJobId").unwrap_or(&Value::Null);
    if !texture_job.is_null()
        && !texture_job.as_str().is_some_and(|name| {
            (1..=100).contains(&name.len())
                && name
                    .bytes()
                    .all(|c| c.is_ascii_alphanumeric() || c == b'_' || c == b'-')
        })
    {
        return Err("贴图任务编号无效".into());
    }
    let camera = camera(raw.get("camera"))?;
    let base = json!({ "width":width, "height":height, "samples":samples, "textureJobId":texture_job, "camera":camera });
    let mut result = match base {
        Value::Object(object) => object,
        _ => unreachable!(),
    };
    for key in [
        "denoise",
        "device",
        "adaptive",
        "noiseThreshold",
        "maxBounces",
        "transparent",
        "fileFormat",
        "bitDepth",
        "pngSpace",
        "exrSpace",
    ] {
        if let Some(value) = raw.get(key) {
            result.insert(key.into(), value.clone());
        }
    }
    if let Some(paths) = paths {
        result.insert("lightPaths".into(), Value::Object(paths));
    }
    if let Some(passes) = passes {
        result.insert("renderPasses".into(), json!(passes));
    }
    if format == "OPEN_EXR" && !raw.contains_key("bitDepth") {
        result.insert("bitDepth".into(), json!(16));
    }
    Ok(Value::Object(result))
}

pub(super) fn path_trace(raw: &Value, catalog: &Catalog) -> Result<Value> {
    let settings = options(raw, catalog.limits.min_dimension, catalog)?;
    if !settings["textureJobId"].is_null() {
        return Err("工程渲染使用冻结修订的贴图".into());
    }
    let format = settings["fileFormat"].as_str().unwrap_or("PNG");
    let mut result = json!({
        "width": settings["width"], "height": settings["height"], "samples": settings["samples"],
        "camera": settings["camera"],
        "maxBounces": settings.get("maxBounces").cloned().unwrap_or(json!(12)),
        "transparent": settings.get("transparent").cloned().unwrap_or(json!(false)),
        "device": settings["device"].as_str().unwrap_or("auto"),
        "fileFormat": format,
        "bitDepth": settings.get("bitDepth").cloned().unwrap_or(json!(8))
    });
    for key in ["exrSpace", "pngSpace"] {
        if let Some(value) = settings.get(key) {
            result[key] = value.clone();
        }
    }
    Ok(result)
}

#[derive(Deserialize)]
struct ViewportProfile {
    pixels: f64,
    samples: f64,
}

fn viewport(
    raw: &Value,
    min_dimension: f64,
    catalog: &Catalog,
    profiles: &IndexMap<String, ViewportProfile>,
) -> Result<Value> {
    let quality = raw["quality"]
        .as_str()
        .or_else(|| raw["quality"].is_null().then_some("draft"));
    let (quality, profile) = quality
        .and_then(|quality| profiles.get_key_value(quality))
        .ok_or("Cycles 视口质量无效")?;
    let empty = json!({});
    let mut settings = options(
        raw.get("settings").unwrap_or(&empty),
        min_dimension,
        catalog,
    )?;
    let invalid = || {
        format!(
            "Cycles 视口需要当前相机，画面最大 {} 像素、{} 次采样，使用 8 位 PNG",
            profile.pixels, profile.samples
        )
    };
    if settings["camera"].is_null()
        || settings["width"].as_f64().unwrap() > profile.pixels
        || settings["height"].as_f64().unwrap() > profile.pixels
        || settings["samples"].as_f64().unwrap() > profile.samples
        || !settings["textureJobId"].is_null()
        || settings["fileFormat"] == "OPEN_EXR"
        || settings["bitDepth"].as_f64() == Some(16.0)
        || !settings["renderPasses"].is_null()
    {
        return Err(invalid());
    }
    let mut hidden: Vec<&str> = if raw["hiddenObjects"].is_null() {
        Vec::new()
    } else {
        Deserialize::deserialize(&raw["hiddenObjects"]).map_err(|_| invalid())?
    };
    if hidden.len() > 4096
        || hidden
            .iter()
            .any(|name| name.is_empty() || name.encode_utf16().count() > 256)
    {
        return Err(invalid());
    }
    hidden.sort_unstable_by(|a, b| a.encode_utf16().cmp(b.encode_utf16()));
    hidden.dedup();
    settings["bitDepth"] = json!(8);
    Ok(json!({"quality":quality, "settings":settings, "hiddenObjects":hidden}))
}

#[derive(Deserialize)]
#[serde(
    tag = "operation",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
enum Request {
    Options {
        raw: Value,
        min_dimension: f64,
        catalog: Catalog,
    },
    Viewport {
        raw: Value,
        min_dimension: f64,
        catalog: Catalog,
        profiles: IndexMap<String, ViewportProfile>,
    },
    PathTrace {
        raw: Value,
        catalog: Catalog,
    },
    JobSubmission {
        request: super::job_submission::Request,
        catalog: Catalog,
    },
    LightPaths {
        raw: Value,
    },
    LightPathCatalog,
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
    Passes {
        raw: Value,
        width: f64,
        height: f64,
    },
    PassCatalog,
}

pub(super) fn process(payload: &[u8]) -> Result<Value> {
    match serde_json::from_slice::<Request>(payload).map_err(|_| INVALID)? {
        Request::Options {
            raw,
            min_dimension,
            catalog,
        } => options(&raw, min_dimension, &catalog),
        Request::Viewport {
            raw,
            min_dimension,
            catalog,
            profiles,
        } => viewport(&raw, min_dimension, &catalog, &profiles),
        Request::PathTrace { raw, catalog } => path_trace(&raw, &catalog),
        Request::JobSubmission { request, catalog } => request.plan(&catalog),
        Request::LightPaths { raw } => Ok(Value::Object(cycles_light_paths::checked(&raw)?)),
        Request::LightPathCatalog => Ok(cycles_light_paths::schema()),
        Request::Delivery { request, catalog } => request.apply(&catalog),
        Request::Bookmarks { request } => request.apply(),
        Request::Project { request, catalog } => request.apply(&catalog),
        Request::ProjectRegion { value } => super::render_project::region(&value),
        Request::PendingJob { jobs, revision, settings } => {
            Ok(json!(super::render_project::pending_job(&jobs, &revision, &settings)))
        }
        Request::Output { request } => Ok(request.apply()?),
        Request::Passes { raw, width, height } => Ok(json!(render_passes(&raw, width, height)?)),
        Request::PassCatalog => {
            let passes: IndexMap<_, _> = cycles_passes::AVAILABLE
                .iter()
                .map(|pass| {
                    (
                        pass.id,
                        json!({
                            "label": pass.label, "layer": pass.layer, "channels": pass.channels,
                        }),
                    )
                })
                .collect();
            Ok(json!({"passes": passes, "budget": cycles_passes::BUDGET}))
        }
    }
}
