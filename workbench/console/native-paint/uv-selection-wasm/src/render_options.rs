//! Normalize render requests with the same catalog used by the output panels.

use super::vector_geometry::{length, vector};
use indexmap::IndexMap;
use serde::Deserialize;
use serde_json::{json, Map, Value};
use std::collections::HashSet;

type Object = Map<String, Value>;
type Result<T> = std::result::Result<T, String>;
const INVALID: &str = "Cycles 参数无效";

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Limits {
    max_dimension: f64,
    max_samples: f64,
}

#[derive(Deserialize)]
struct Format {
    depths: Vec<f64>,
}

#[derive(Deserialize)]
struct LightField {
    label: String,
    default: Value,
    min: Option<f64>,
    max: Option<f64>,
    step: Option<f64>,
}

#[derive(Deserialize)]
struct Pass {
    channels: String,
}

type LightFields = IndexMap<String, LightField>;
type PassFields = IndexMap<String, Pass>;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Catalog {
    limits: Limits,
    formats: IndexMap<String, Format>,
    png_spaces: Vec<String>,
    exr_spaces: Vec<String>,
    light_paths: LightFields,
    render_passes: PassFields,
    pass_budget: f64,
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

fn light_paths(raw: &Value, fields: &LightFields) -> Result<Object> {
    let input = raw
        .as_object()
        .filter(|input| input.len() == fields.len())
        .ok_or("Cycles 光线路径设置无效")?;
    fields
        .iter()
        .map(|(key, field)| {
            let value = input.get(key).filter(|value| {
                if field.default.is_boolean() {
                    value.is_boolean()
                } else {
                    value.as_f64().is_some_and(|number| {
                        field
                            .min
                            .zip(field.max)
                            .is_some_and(|(min, max)| (min..=max).contains(&number))
                            && (field.step != Some(1.0) || number.fract() == 0.0)
                    })
                }
            });
            value
                .map(|value| (key.clone(), value.clone()))
                .ok_or_else(|| format!("Cycles 光线路径的{}设置无效", field.label))
        })
        .collect()
}

fn render_passes(
    raw: &Value,
    width: f64,
    height: f64,
    fields: &PassFields,
    budget: f64,
) -> Result<Vec<String>> {
    let invalid = "Cycles 渲染通道无效";
    let input = raw
        .as_array()
        .filter(|input| input.len() <= fields.len())
        .ok_or(invalid)?;
    let mut chosen = HashSet::with_capacity(input.len());
    for name in input {
        let name = name
            .as_str()
            .filter(|name| fields.contains_key(*name))
            .ok_or(invalid)?;
        if !chosen.insert(name) {
            return Err(invalid.into());
        }
    }
    let selected: Vec<_> = fields
        .iter()
        .filter(|(key, _)| chosen.contains(key.as_str()))
        .collect();
    if !selected.is_empty() {
        let channels = 4 + selected
            .iter()
            .map(|(_, pass)| pass.channels.len())
            .sum::<usize>();
        if width * height * 4.0 * channels as f64 > budget {
            return Err("当前分辨率的渲染通道占用较大，请减少通道或降低分辨率".into());
        }
    }
    Ok(selected.into_iter().map(|(name, _)| name.clone()).collect())
}

fn camera(raw: Option<&Value>) -> Result<Value> {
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

fn options(raw: &Value, min_dimension: f64, catalog: &Catalog) -> Result<Value> {
    let raw = raw.as_object().ok_or(INVALID)?;
    let Limits {
        max_dimension,
        max_samples,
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
    let depths = &catalog
        .formats
        .get(format)
        .ok_or("Cycles 输出格式无效")?
        .depths;
    for (key, kind, spaces, error) in [
        (
            "pngSpace",
            "PNG",
            &catalog.png_spaces,
            "PNG 输出颜色空间无效",
        ),
        (
            "exrSpace",
            "OPEN_EXR",
            &catalog.exr_spaces,
            "EXR 输出颜色空间无效",
        ),
    ] {
        if raw.get(key).is_some_and(|value| {
            format != kind
                || !value
                    .as_str()
                    .is_some_and(|space| spaces.iter().any(|name| name == space))
        }) {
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
        .map(|raw| light_paths(raw, &catalog.light_paths))
        .transpose()?;
    let passes = raw
        .get("renderPasses")
        .map(|raw| {
            render_passes(
                raw,
                width,
                height,
                &catalog.render_passes,
                catalog.pass_budget,
            )
        })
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
    LightPaths {
        raw: Value,
        fields: LightFields,
    },
    Passes {
        raw: Value,
        width: f64,
        height: f64,
        fields: PassFields,
        budget: f64,
    },
}

pub(super) fn process(payload: &[u8]) -> Result<Value> {
    match serde_json::from_slice::<Request>(payload).map_err(|_| INVALID)? {
        Request::Options {
            raw,
            min_dimension,
            catalog,
        } => options(&raw, min_dimension, &catalog),
        Request::LightPaths { raw, fields } => Ok(Value::Object(light_paths(&raw, &fields)?)),
        Request::Passes {
            raw,
            width,
            height,
            fields,
            budget,
        } => Ok(json!(render_passes(&raw, width, height, &fields, budget)?)),
    }
}
