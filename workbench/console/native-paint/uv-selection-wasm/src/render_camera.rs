//! Resolve workbench framing, clipping and lens properties from saved views.

use crate::render_camera_math::{matches_opts, resolve_lens};
use serde::Deserialize;
use serde_json::{json, Map, Value};

type Vector = [f64; 3];

const LIMITS: [(&str, [f64; 2]); 5] = [
    ("focusDistance", [0.001, 1e6]),
    ("fStop", [0.1, 64.0]),
    ("blades", [0.0, 16.0]),
    ("rotation", [-180.0, 180.0]),
    ("ratio", [0.1, 10.0]),
];
const INVALID: &str = "相机景深设置无效";

fn length(vector: Vector) -> f64 {
    vector.into_iter().map(|n| n * n).sum::<f64>().sqrt()
}

fn distance(a: Vector, b: Vector) -> f64 {
    length(std::array::from_fn(|i| a[i] - b[i]))
}

pub(super) fn check_optics(value: &Value, key_count: usize) -> Result<Value, &'static str> {
    let values = value
        .as_object()
        .filter(|_| key_count == 2 + LIMITS.len())
        .ok_or(INVALID)?;
    let enabled = values
        .get("enabled")
        .and_then(Value::as_bool)
        .ok_or(INVALID)?;
    let focus_mode = values
        .get("focusMode")
        .and_then(Value::as_str)
        .filter(|kind| matches!(*kind, "target" | "distance"))
        .ok_or(INVALID)?;
    let mut result = Map::from_iter([
        ("enabled".into(), json!(enabled)),
        ("focusMode".into(), json!(focus_mode)),
    ]);
    for (key, [min, max]) in LIMITS {
        let value = values.get(key).ok_or("相机景深数值无效")?;
        let n = value
            .as_f64()
            .filter(|n| (min..=max).contains(n))
            .ok_or("相机景深数值无效")?;
        if key == "blades" && (n.fract() != 0.0 || n != 0.0 && n < 3.0) {
            return Err("相机景深数值无效");
        }
        result.insert(key.into(), value.clone());
    }
    Ok(Value::Object(result))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Lens {
    focus_mode: String,
    focus_distance: f64,
    f_stop: f64,
    blades: f64,
    rotation: f64,
    ratio: f64,
}

fn lens_plan(optics: Lens, eye: Vector, target: Option<Vector>) -> Result<Value, &'static str> {
    let follow = optics.focus_mode == "target";
    let target_distance = if follow {
        distance(eye, target.ok_or("相机对焦目标无效")?)
    } else {
        0.0
    };
    let [focus, rotation] = resolve_lens(
        follow,
        target_distance,
        optics.focus_distance,
        optics.rotation,
    );
    Ok(json!({
        "focusDistance": focus, "fStop": optics.f_stop, "apertureBlades": optics.blades,
        "apertureRotation": rotation, "anamorphicRatio": optics.ratio,
    }))
}

fn frame(
    width: f64,
    height: f64,
    center: Vector,
    radius: f64,
    view: Option<Value>,
) -> Result<Value, &'static str> {
    let aspect = width / height;
    let view = view.unwrap_or_else(|| {
        let distance = radius / (19.0 * aspect.min(1.0)).to_radians().sin() * 1.12;
        let offset = [1.0, 0.75, 1.0];
        let scale = length(offset).recip();
        let eye: Vector = std::array::from_fn(|i| center[i] + (offset[i] * scale) * distance);
        json!({"projection":"perspective","eye":eye,"target":center,"up":[0,1,0],"fov":38})
    });
    let eye = serde_json::from_value::<Vector>(view["eye"].clone()).map_err(|_| "相机向量无效")?;
    let far = (distance(eye, center) + radius * 4.0).max(1.0);
    let near = (far / 1e7).max(0.00001);
    let half_y = view["orthoHeight"]
        .as_f64()
        .filter(|n| *n != 0.0)
        .unwrap_or(1.0)
        / 2.0;
    Ok(
        json!({"view":view, "aspect":aspect, "near":near, "far":far, "halfX": half_y * aspect, "halfY":half_y}),
    )
}

const DEFAULT_SENSOR_WIDTH_MM: f64 = 36.0;

fn focal_from_fov(fov_deg: f64, aspect: f64, sensor_width: Option<f64>) -> Result<f64, &'static str> {
    if !fov_deg.is_finite() || fov_deg <= 0.0 || fov_deg >= 180.0 || !aspect.is_finite() || aspect <= 0.0 {
        return Err("相机焦距参数无效");
    }
    let sensor = sensor_width.filter(|v| v.is_finite() && *v > 0.0).unwrap_or(DEFAULT_SENSOR_WIDTH_MM);
    let sensor_h = if aspect >= 1.0 { sensor / aspect } else { sensor };
    let half = (fov_deg * 0.5).to_radians().tan();
    Ok((sensor_h / (2.0 * half)).clamp(1.0, 5000.0))
}

fn fov_from_focal(focal_mm: f64, aspect: f64, sensor_width: Option<f64>) -> Result<f64, &'static str> {
    if !focal_mm.is_finite() || focal_mm <= 0.0 || !aspect.is_finite() || aspect <= 0.0 {
        return Err("相机焦距参数无效");
    }
    let sensor = sensor_width.filter(|v| v.is_finite() && *v > 0.0).unwrap_or(DEFAULT_SENSOR_WIDTH_MM);
    let sensor_h = if aspect >= 1.0 { sensor / aspect } else { sensor };
    let fov = (2.0 * (sensor_h / (2.0 * focal_mm)).atan()).to_degrees();
    Ok(fov.clamp(5.0, 120.0))
}

#[derive(Deserialize)]
#[serde(
    tag = "operation",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
enum Request {
    Limits,
    Check {
        value: Option<Value>,
        key_count: usize,
    },
    Match {
        expected: Option<Value>,
        actual: Option<Value>,
    },
    Lens {
        optics: Lens,
        eye: Vector,
        target: Option<Vector>,
    },
    Frame {
        width: f64,
        height: f64,
        center: Vector,
        radius: f64,
        view: Option<Value>,
    },
    FocalFromFov {
        fov: f64,
        aspect: f64,
        sensor_width: Option<f64>,
    },
    FovFromFocal {
        focal_length: f64,
        aspect: f64,
        sensor_width: Option<f64>,
    },
}

pub(super) fn process(input: &[u8]) -> Result<Value, &'static str> {
    match serde_json::from_slice(input).map_err(|_| INVALID)? {
        Request::Limits => Ok(Value::Object(Map::from_iter(
            LIMITS.map(|(key, bounds)| (key.into(), json!(bounds))),
        ))),
        Request::Check { value, key_count } => {
            check_optics(value.as_ref().ok_or(INVALID)?, key_count)
        }
        Request::Match { expected, actual } => {
            Ok(json!(matches_opts(expected.as_ref(), actual.as_ref())))
        }
        Request::Lens {
            optics,
            eye,
            target,
        } => lens_plan(optics, eye, target),
        Request::Frame {
            width,
            height,
            center,
            radius,
            view,
        } => frame(width, height, center, radius, view),
        Request::FocalFromFov {
            fov,
            aspect,
            sensor_width,
        } => Ok(json!(focal_from_fov(fov, aspect, sensor_width)?)),
        Request::FovFromFocal {
            focal_length,
            aspect,
            sensor_width,
        } => Ok(json!(fov_from_focal(focal_length, aspect, sensor_width)?)),
    }
}
