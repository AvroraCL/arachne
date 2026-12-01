//! Validate saved display settings and derive uniforms without reading pixels.

use crate::render_appearance_report::matches_appearance;
use serde::Deserialize;
use serde_json::{json, Value};

const TRANSFORMS: [&str; 5] = ["AgX", "Standard", "Khronos PBR Neutral", "Filmic", "Raw"];
const LOOKS: [&str; 3] = [
    "None",
    "AgX - Medium Low Contrast",
    "AgX - Medium High Contrast",
];
const EXPOSURE: [f64; 2] = [-8.0, 8.0];
const GAMMA: [f64; 2] = [0.1, 5.0];
const INVALID: &str = "渲染色彩设置无效";

pub(super) fn check(value: &Value, keys: &[String]) -> Result<Value, &'static str> {
    if !value.is_object()
        || keys
            .iter()
            .any(|key| !["viewTransform", "look", "exposure", "gamma"].contains(&key.as_str()))
    {
        return Err(INVALID);
    }
    let error = "渲染色彩变换或对比度无效";
    let transform = value["viewTransform"]
        .as_str()
        .filter(|name| TRANSFORMS.contains(name))
        .ok_or(error)?;
    let allowed = if transform == "AgX" {
        &LOOKS[..]
    } else {
        &LOOKS[..1]
    };
    let look = value["look"]
        .as_str()
        .filter(|name| allowed.contains(name))
        .ok_or(error)?;
    let number = |key: &str, [low, high]: [f64; 2]| {
        value[key]
            .as_f64()
            .filter(|n| (low..=high).contains(n))
            .ok_or("渲染色彩数值超出范围")
    };
    Ok(json!({"viewTransform":transform,"look":look,
        "exposure":number("exposure",EXPOSURE)?,"gamma":number("gamma",GAMMA)?}))
}

#[derive(Deserialize)]
#[serde(tag = "operation", rename_all = "camelCase")]
enum Request {
    Catalog,
    Check {
        value: Option<Value>,
        keys: Vec<String>,
    },
    Match {
        expected: Option<Value>,
        actual: Option<Value>,
    },
}

pub(super) fn process(input: &[u8]) -> Result<Value, &'static str> {
    match serde_json::from_slice(input).map_err(|_| INVALID)? {
        Request::Catalog => Ok(json!({"looks":LOOKS,"limits":{"exposure":EXPOSURE,"gamma":GAMMA}})),
        Request::Check { value, keys } => check(value.as_ref().ok_or(INVALID)?, &keys),
        Request::Match { expected, actual } => Ok(json!(matches_appearance(
            expected.as_ref(),
            actual.as_ref()
        ))),
    }
}

#[no_mangle]
pub extern "C" fn resolve_render_display(
    exposure: f64,
    gamma: f64,
    look: usize,
    output: &mut [f64; 3],
) {
    let contrast = [1.0, 0.8, 1.2].get(look).copied().unwrap_or(1.0);
    *output = [exposure.exp2(), gamma.recip(), contrast];
}
