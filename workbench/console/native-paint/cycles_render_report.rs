//! Prepare and verify frozen inputs and reports for the legacy Cycles renderer.

use crate::blender_json::return_plan;
use crate::glb_surface_cache::{digest_file, read_json, write_json};
use crate::render_appearance_report::matches_appearance;
use crate::render_camera_math::matches_opts;
use serde::Deserialize;
use serde_json::{json, Value};
use std::collections::HashSet;
use std::{
    fs,
    path::{Path, PathBuf},
    slice::from_raw_parts,
};

type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;
const INVALID: &str = "Cycles 输出报告参数无效";

#[derive(Deserialize)]
#[serde(tag = "operation", rename_all = "camelCase")]
enum FrameIo {
    Prepare {
        config: PathBuf,
    },
    Finish {
        output: PathBuf,
        source: PathBuf,
        source_sha256: String,
        uv_before: String,
        uv_after: String,
        frame: [u32; 2],
        frozen: Value,
        actual: Value,
    },
}

fn prepare(config: &Path) -> Result<Value> {
    let mut input: Value = read_json(config)?;
    let output = Path::new(input["out"].as_str().ok_or(INVALID)?);
    if let Some(parent) = output
        .parent()
        .filter(|parent| !parent.as_os_str().is_empty())
    {
        fs::create_dir_all(parent)?;
    }
    fs::create_dir(output)?;
    let source = Path::new(input["source"]["reviewSource"].as_str().ok_or(INVALID)?);
    let source_hash = digest_file(source)?;
    if input
        .get("sourceSha256")
        .is_some_and(|expected| expected != &source_hash)
    {
        return Err("Frozen scene fingerprint changed".into());
    }
    let color = Path::new(input["color"].as_str().ok_or(INVALID)?);
    if input["texture"]["sha256"] != digest_file(color)? {
        return Err("Frozen UV texture fingerprint changed".into());
    }
    input["sourceHash"] = json!(source_hash);
    Ok(input)
}

fn report(
    frame: [u32; 2],
    source: String,
    uv: [String; 2],
    frozen: &Value,
    mut actual: Value,
) -> Value {
    let effective = actual["render_effective"].take();
    let exr = effective["fileFormat"] == "OPEN_EXR";
    let output = if exr { "cycles.exr" } else { "cycles.png" };
    let preview_depth = if exr {
        json!(8)
    } else {
        effective["bitDepth"].clone()
    };
    let region = actual["render_region"].take();
    let resolution = region
        .get("output")
        .cloned()
        .unwrap_or_else(|| json!(frame));
    let scope = if frozen["texture"]["kind"] == "paint" {
        "Render the baked paint revision and its registered model."
    } else {
        "Render existing frozen UV texture. Unbaked 2D edits are not included; this is not design/geometry acceptance."
    };
    let [uv_before, uv_after] = uv;
    let mut report = json!({
        "channels": actual["channels"].take(), "engine": actual["engine"].take(),
        "samples": actual["samples"].take(), "denoising": actual["denoising"].take(),
        "frame_resolution": frame, "resolution": resolution, "device": actual["device"].take(),
        "devices": actual["devices"].take(), "gpu_fallback": actual["gpu_fallback"].take(),
        "requested_device": frozen.get("device").cloned().unwrap_or(json!("auto")),
        "render_effective": effective,
        "output": {"file": output, "preview": "cycles.png", "previewBitDepth": preview_depth},
        "camera": frozen["camera"], "camera_framing": actual["camera_framing"].take(),
        "texture": frozen["texture"], "document_revision": frozen["revision"], "source_sha256": source,
        "uv_before": uv_before, "uv_after": uv_after, "uv_unchanged": true, "source_saved": false,
        "scope": scope,
        "display": "Full source-scene materials and lighting; realtime wireframe/unlit/solo toggles do not change the Cycles render."
    });
    for (key, value) in [
        ("passes", actual["passes"].take()),
        ("render_region", region),
        ("render_visibility", actual["render_visibility"].take()),
        ("nodeMaterial", actual["nodeMaterial"].take()),
        ("lighting", actual["lighting"].take()),
    ] {
        if value.as_object().is_some_and(|value| !value.is_empty()) {
            report[key] = value;
        }
    }
    if let Some(hidden) = frozen.get("hiddenObjects") {
        report["hidden_objects"] = hidden.clone();
    }
    report
}

fn run_frame_io(operation: FrameIo) -> Result<Value> {
    match operation {
        FrameIo::Prepare { config } => prepare(&config),
        FrameIo::Finish {
            output,
            source,
            source_sha256,
            uv_before,
            uv_after,
            frame,
            frozen,
            actual,
        } => {
            if !frozen.is_object() || !actual.is_object() {
                return Err(INVALID.into());
            }
            if uv_before != uv_after || digest_file(&source)? != source_sha256 {
                return Err("Source scene or UV changed".into());
            }
            let report = report(frame, source_sha256, [uv_before, uv_after], &frozen, actual);
            write_json(&output.join("validation.json"), report)?;
            Ok(Value::Null)
        }
    }
}

/// # Safety
/// Input contains length readable bytes and size is writable and disjoint.
/// Release the response using arachne_free_document_png_v1.
#[no_mangle]
pub unsafe extern "C" fn arachne_cycles_frame_io_v1(
    input: *const u8,
    length: usize,
    size: &mut usize,
) -> *mut u8 {
    let input = unsafe { from_raw_parts(input, length) };
    let result = serde_json::from_slice(input)
        .map_err(Into::into)
        .and_then(run_frame_io)
        .unwrap_or_else(|error| json!({"error": error.to_string()}));
    return_plan(Ok(serde_json::to_vec(&result)), size)
}

// Blender's JSON uses float spellings for some numbers written as integers by
// JavaScript. Compare the values at the same precision the workbench uses.
fn equal_value(a: &Value, b: &Value) -> bool {
    match (a, b) {
        (Value::Number(a), Value::Number(b)) => a.as_f64() == b.as_f64(),
        (Value::Array(a), Value::Array(b)) => {
            a.len() == b.len() && a.iter().zip(b).all(|(a, b)| equal_value(a, b))
        }
        (Value::Object(a), Value::Object(b)) => {
            a.len() == b.len()
                && a.iter()
                    .all(|(key, a)| b.get(key).is_some_and(|b| equal_value(a, b)))
        }
        _ => a == b,
    }
}

fn matches_light_paths(expected: &Value, actual: &Value) -> bool {
    expected.as_object().is_some_and(|fields| {
        fields.iter().all(|(key, expected)| {
            if let Some(target) = expected.as_f64() {
                actual[key]
                    .as_f64()
                    .is_some_and(|value| (target - value).abs() <= 1e-6 * target.abs().max(1.0))
            } else {
                &actual[key] == expected
            }
        })
    })
}

fn matches_visibility(input: &Value, report: &Value) -> bool {
    let visibility = input["renderVisibility"].as_object();
    if report.is_null() {
        return visibility.is_none_or(|flags| flags.is_empty());
    }
    let Some(actual) = report.as_object() else {
        return false;
    };
    let Some(visibility) = visibility else {
        return actual.is_empty();
    };
    let Some(hidden) = input["hiddenObjects"].as_array() else {
        return false;
    };
    let hidden: HashSet<_> = hidden.iter().filter_map(Value::as_str).collect();
    visibility.len() == actual.len()
        && visibility.iter().all(|(name, visible)| {
            let enabled = visible.as_bool().unwrap_or(false) && !hidden.contains(name.as_str());
            actual.get(name).and_then(Value::as_bool) == Some(enabled)
        })
}

pub(crate) fn matches_frozen_frame(input: &Value, report: &Value) -> bool {
    let settings = &input["settings"];
    let effective = &report["render_effective"];
    let node = &input["nodeMaterial"];
    let device = settings["device"].as_str();
    report["engine"] == "CYCLES"
        && report["uv_unchanged"] == true
        && report["source_saved"] == false
        && equal_value(&report["document_revision"], &input["revision"])
        && report["source_sha256"] == input["sourceSha256"]
        && equal_value(&report["texture"], &input["texture"])
        && equal_value(&report["camera"], &settings["camera"])
        && equal_value(&report["hidden_objects"], &input["hiddenObjects"])
        && equal_value(&report["samples"], &settings["samples"])
        && report["denoising"].as_bool() == Some(settings["denoise"].as_bool().unwrap_or(true))
        && settings
            .get("adaptive")
            .is_none_or(|expected| expected == &effective["adaptive"])
        && settings.get("noiseThreshold").is_none_or(|expected| {
            expected
                .as_f64()
                .zip(effective["noiseThreshold"].as_f64())
                .is_some_and(|(a, b)| (a - b).abs() <= 1e-6)
        })
        && (settings["lightPaths"].is_null()
            || matches_light_paths(&settings["lightPaths"], &effective["lightPaths"]))
        && (node.is_null() || report["nodeMaterial"]["fingerprint"] == node["fingerprint"])
        && matches_appearance(
            input.get("renderAppearance"),
            effective.get("colorManagement"),
        )
        && equal_value(&report["lighting"]["options"], &input["renderLighting"])
        && matches_visibility(input, &report["render_visibility"])
        && matches_opts(
            input.get("renderOptics"),
            report["camera_framing"].get("optics"),
        )
        && (device != Some("cpu") || report["device"] == "CPU")
        && (device != Some("gpu") || report["device"] != "CPU")
        && input["channels"].as_object().is_some_and(|channels| {
            channels.iter().all(|(key, expected)| {
                let actual = &report["channels"][key];
                actual["sha256"] == expected["sha256"] && actual["applied"] == expected["enabled"]
            })
        })
}
