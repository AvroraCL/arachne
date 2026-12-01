//! Sampling options and frame decisions shared by the browser viewport.

use serde::Deserialize;
use serde_json::{json, Map, Value};

fn defaults() -> Map<String, Value> {
    [
        ("maxSamples", json!(24)),
        ("adaptive", json!(false)),
        ("noiseThreshold", json!(0.1)),
        ("minSamples", json!(0)),
        ("denoise", json!(true)),
        ("denoiseStart", json!(8)),
    ]
    .into_iter()
    .map(|(key, value)| (key.into(), value))
    .collect()
}

fn valid(key: &str, value: &Value, limit: u64) -> bool {
    match key {
        "adaptive" | "denoise" => value.is_boolean(),
        "noiseThreshold" => value.as_f64().is_some_and(|v| (0.0..=1.0).contains(&v)),
        "maxSamples" | "minSamples" | "denoiseStart" => value
            .as_u64()
            .is_some_and(|v| v <= limit && (v != 0 || key != "denoiseStart")),
        _ => false,
    }
}

#[derive(Deserialize)]
#[serde(tag = "operation", rename_all = "camelCase")]
enum Request {
    Normalize {
        raw: Option<Value>,
        limit: u64,
    },
    Update {
        current: Value,
        patch: Value,
        limit: u64,
    },
}

pub(super) fn process(bytes: &[u8]) -> Value {
    const INVALID: &str = "视口采样设置无效";
    let result = match serde_json::from_slice(bytes) {
        Ok(Request::Normalize { raw, limit }) => {
            let raw = raw.unwrap_or(Value::Null);
            let mut values = defaults();
            for (key, default) in &mut values {
                let value = match key.as_str() {
                    "maxSamples" if raw[key].is_null() => &raw["detailSamples"],
                    // The original Cycles preference did not enable viewport convergence.
                    "adaptive"
                        if raw.get("maxSamples").is_none() && raw.get("minSamples").is_none() =>
                    {
                        continue
                    }
                    _ => &raw[key],
                };
                if valid(key, value, limit) {
                    *default = value.clone();
                }
            }
            values
        }
        Ok(Request::Update {
            current,
            patch: Value::Object(patch),
            limit,
        }) if patch.iter().all(|(key, value)| valid(key, value, limit)) => {
            let mut current = current.as_object().cloned().unwrap_or_default();
            current.extend(patch);
            current
        }
        _ => return json!({"error": INVALID}),
    };
    Value::Object(result)
}

#[no_mangle]
pub extern "C" fn viewport_trace_scale(requested: f64, width: f64, height: f64) -> f64 {
    requested.min(960.0 / width.max(height))
}

#[no_mangle]
pub extern "C" fn viewport_convergence(
    output: &mut [f64; 2],
    mut threshold: f64,
    mut minimum: f64,
    budget: f64,
) {
    if threshold == 0.0 {
        let budget = if budget == 0.0 { 256.0 } else { budget };
        threshold = (1.0 / budget.sqrt()).min(0.1);
    }
    if minimum == 0.0 {
        minimum = (1.0 / threshold.sqrt()).ceil().clamp(8.0, 64.0);
    }
    *output = [threshold, minimum.max(3.0)];
}

fn reached_budget(samples: f64, budget: f64) -> bool {
    budget != 0.0 && samples >= budget
}

#[no_mangle]
pub extern "C" fn viewport_trace_pause(samples: f64, budget: f64, moving: bool) -> bool {
    moving || reached_budget(samples, budget)
}

#[no_mangle]
pub extern "C" fn viewport_trace_frame(
    output: &mut [f64; 5],
    progress: f64,
    compiling: bool,
    moving: bool,
    converged: bool,
    budget: f64,
    denoise_start: f64,
    width: f64,
    height: f64,
    draft_scale: f64,
) -> u32 {
    let samples = progress.floor();
    if compiling && samples == 0.0 {
        return 0;
    }
    let draft = samples == 0.0;
    let scale = if draft { draft_scale } else { 1.0 };
    *output = [
        samples,
        (width * scale).floor(),
        (height * scale).floor(),
        if draft { 1.0 } else { 0.0 },
        if samples >= denoise_start { 1.0 } else { 0.0 },
    ];
    if moving {
        1
    } else if converged || reached_budget(samples, budget) {
        3
    } else {
        2
    }
}

#[no_mangle]
pub extern "C" fn viewport_sample_tile(
    output: &mut [f64; 4],
    tile: u32,
    width: u32,
    height: u32,
    columns: u32,
    rows: u32,
) -> u32 {
    let (columns, rows) = (columns.min(width), rows.min(height));
    let count = columns * rows;
    if tile >= count {
        return 0;
    }
    let (x, y) = (tile % columns, tile / columns);
    let left = x * width / columns;
    let bottom = y * height / rows;
    *output = [
        left.into(),
        bottom.into(),
        ((x + 1) * width / columns - left).into(),
        ((y + 1) * height / rows - bottom).into(),
    ];
    if tile + 1 == count {
        2
    } else {
        1
    }
}
