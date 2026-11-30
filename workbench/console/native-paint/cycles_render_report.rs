//! Compare a legacy preview report with the exact job input supplied to Cycles.

use crate::render_appearance_report::matches_appearance;
use crate::render_camera_math::matches_opts;
use serde_json::Value;
use std::collections::HashSet;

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
