//! Prepare and verify frozen inputs and reports for the legacy Cycles renderer.

use crate::blender_json::{equal_value, return_plan};
use crate::cycles_outputs::{primary_file, verify_frozen_outputs, DISPLAY_BIT_DEPTH, DISPLAY_FILE};
use crate::glb_surface_cache::{digest_file, read_json, write_json};
use crate::render_appearance_report::matches_appearance;
use crate::render_camera_math::matches_opts;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashSet;
use std::{
    fs,
    path::{Path, PathBuf},
    slice::from_raw_parts,
};

type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;
const INVALID: &str = "Cycles 输出报告参数无效";

#[derive(Deserialize, Serialize)]
struct Observation {
    uv_before: String,
    uv_after: String,
    frame: [u32; 2],
    actual: Value,
}

/// # Safety
/// Input contains length readable bytes and size is writable and disjoint.
#[no_mangle]
pub unsafe extern "C" fn arachne_write_cycles_observation_v1(
    input: *const u8,
    length: usize,
    size: &mut usize,
) -> *mut u8 {
    #[derive(Deserialize)]
    struct Frame {
        out: PathBuf,
        observation: Observation,
    }
    let frame = unsafe { from_raw_parts(input, length) };
    let result = serde_json::from_slice::<Frame>(frame)
        .map_err(|_| INVALID)
        .and_then(|frame| {
            if !frame.observation.actual.is_object() {
                return Err(INVALID);
            }
            if frame.observation.uv_before != frame.observation.uv_after {
                return Err("Source scene or UV changed");
            }
            write_json(&frame.out.join("scene-observed.json"), frame.observation)
                .map_err(|_| "无法写入 Cycles 观察报告")?;
            Ok(serde_json::to_vec(&Value::Null))
        });
    return_plan(result, size)
}

pub struct LegacyCyclesFrame {
    input: Value,
    output: PathBuf,
    prepared: PathBuf,
}

impl LegacyCyclesFrame {
    pub fn prepare(config: &Path) -> Result<Self> {
        let input = prepare(config)?;
        let output = PathBuf::from(input["out"].as_str().ok_or(INVALID)?);
        let prepared = output.join("scene-input.json");
        write_json(&prepared, &input)?;
        Ok(Self {
            input,
            output,
            prepared,
        })
    }

    pub fn prepared(&self) -> &Path {
        &self.prepared
    }

    pub fn finish(self) -> Result<()> {
        let input = &self.input;
        let source = Path::new(input["source"]["reviewSource"].as_str().ok_or(INVALID)?);
        let source_sha256 = input["sourceHash"].as_str().ok_or(INVALID)?;
        let Observation {
            frame,
            uv_before,
            uv_after,
            actual,
        } = read_json(&self.output.join("scene-observed.json"))?;
        if !actual.is_object() {
            return Err(INVALID.into());
        }
        if uv_before != uv_after || digest_file(source)? != source_sha256 {
            return Err("Source scene or UV changed".into());
        }
        let settings = &input["settings"];
        let mut frozen = json!({
            "revision": input["revision"], "texture": input["texture"],
            "camera": settings["camera"], "device": settings.get("device").cloned().unwrap_or(json!("auto")),
        });
        if let Some(hidden) = input.get("hiddenObjects") {
            frozen["hiddenObjects"] = hidden.clone();
        }
        let report = report(
            frame,
            source_sha256.to_owned(),
            [uv_before, uv_after],
            &frozen,
            actual,
        );
        let verified = verify_frozen_outputs(&self.output, input, &report)?;
        write_json(&self.output.join("validation.json"), report)?;
        write_json(&self.output.join("frame-result.json"), verified)?;
        Ok(())
    }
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
    input["primaryOutput"] = json!(primary_file(
        input["settings"]["fileFormat"].as_str().unwrap_or("PNG")
    ));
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
    let format = effective["fileFormat"].as_str().unwrap_or("PNG");
    let exr = format == "OPEN_EXR";
    let output = primary_file(format);
    let preview_depth = if exr {
        json!(DISPLAY_BIT_DEPTH)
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
        "output": {"file": output, "preview": DISPLAY_FILE, "previewBitDepth": preview_depth},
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
