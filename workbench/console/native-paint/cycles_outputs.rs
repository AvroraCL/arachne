//! Verify every artifact in a completed Cycles render against its frozen report.

use crate::{blender_json::return_plan, cycles_passes, cycles_render_report::matches_frozen_frame};
use crate::{render_exr::fingerprint_cycles_exr, render_png::fingerprint_render_png};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::path::Path;
use std::slice::from_raw_parts;
use std::{fs::File, io::BufReader};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Request {
    resolution: [u32; 2],
    format: String,
    passes: Vec<String>,
    report: Option<Value>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Fingerprints {
    render_sha256: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    output_sha256: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    passes_sha256: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    device: Option<String>,
}

pub fn verify_cycles_outputs(
    directory: &Path,
    request: &str,
    frame_input: Option<&Path>,
) -> Result<Fingerprints, Box<dyn std::error::Error>> {
    let Request {
        resolution,
        format,
        passes,
        report,
    } = serde_json::from_str(request)?;
    let (report, device) = if let Some(input) = frame_input {
        let input = serde_json::from_reader(BufReader::new(File::open(input)?))?;
        let report: Value = serde_json::from_reader(BufReader::new(File::open(
            directory.join("validation.json"),
        )?))?;
        let device = frame_device(&input, &report)?;
        (report, Some(device))
    } else {
        (report.ok_or("缺少 Cycles 渲染报告")?, None)
    };
    verify_outputs(directory, resolution, &format, &passes, &report, device)
}

fn frame_device(input: &Value, report: &Value) -> Result<String, &'static str> {
    const STALE: &str = "Cycles 视口画面与当前模型、材质或相机不一致";
    if !matches_frozen_frame(input, report) {
        return Err(STALE);
    }
    report["device"]
        .as_str()
        .filter(|device| !device.is_empty())
        .map(str::to_owned)
        .ok_or(STALE)
}

pub(crate) fn verify_frozen_outputs(
    directory: &Path,
    input: &Value,
    report: &Value,
) -> Result<Fingerprints, Box<dyn std::error::Error>> {
    let settings = &input["settings"];
    let resolution = serde_json::from_value(json!([settings["width"], settings["height"]]))?;
    let format = settings["fileFormat"].as_str().unwrap_or("PNG");
    let passes = settings
        .get("renderPasses")
        .filter(|value| !value.is_null())
        .map(Vec::<String>::deserialize)
        .transpose()?
        .unwrap_or_default();
    let device = frame_device(input, report)?;
    verify_outputs(directory, resolution, format, &passes, report, Some(device))
}

fn verify_outputs(
    directory: &Path,
    resolution: [u32; 2],
    format: &str,
    passes: &[String],
    report: &Value,
    device: Option<String>,
) -> Result<Fingerprints, Box<dyn std::error::Error>> {
    const PREVIEW: &str = "Cycles 输出格式、尺寸或位深与报告不一致";
    const EXR: &str = "OpenEXR 尺寸、通道或位深与 Cycles 报告不一致";
    const PASSES: &str = "多层 EXR 尺寸、位深或渲染通道不一致";

    if report["resolution"] != json!(resolution) {
        return Err("Cycles 输出尺寸与相机边界不一致".into());
    }
    let settings = &report["render_effective"];
    let output = &report["output"];
    let exr = format == "OPEN_EXR";
    let primary_file = if exr { "cycles.exr" } else { "cycles.png" };
    let preview_depth = if exr {
        json!(8)
    } else {
        settings["bitDepth"].clone()
    };
    if settings["fileFormat"].as_str() != Some(format)
        || output["file"].as_str() != Some(primary_file)
        || output["preview"].as_str() != Some("cycles.png")
        || output["previewBitDepth"] != preview_depth
    {
        return Err(PREVIEW.into());
    }
    let depth = preview_depth
        .as_u64()
        .and_then(|value| u8::try_from(value).ok())
        .ok_or(PREVIEW)?;
    let rgba = settings["colorMode"].as_str() == Some("RGBA");
    let render_sha256 =
        fingerprint_render_png(&directory.join("cycles.png"), resolution, Some(depth), rgba)?
            .ok_or(PREVIEW)?;
    let output_sha256 = if exr {
        let channels = if rgba { "RGBA" } else { "RGB" }
            .chars()
            .map(String::from)
            .collect();
        let depth = settings["bitDepth"]
            .as_u64()
            .and_then(|value| u8::try_from(value).ok())
            .ok_or(EXR)?;
        Some(
            fingerprint_cycles_exr(&directory.join(primary_file), resolution, depth, channels)?
                .ok_or(EXR)?,
        )
    } else {
        None
    };
    let pass_report = &report["passes"];
    let passes_sha256 = if passes.is_empty() {
        if !pass_report.is_null() {
            return Err("Cycles 返回了未请求的渲染通道".into());
        }
        None
    } else {
        let selected = cycles_passes::select(passes.iter().map(String::as_str))?;
        let file = cycles_passes::file_name();
        let bit_depth = cycles_passes::BIT_DEPTH;
        if pass_report["file"].as_str() != Some(file.as_str())
            || pass_report["bitDepth"].as_u64() != Some(u64::from(bit_depth))
            || pass_report["viewLayer"].as_str().is_none_or(str::is_empty)
            || pass_report["selected"] != json!(passes)
        {
            return Err(PASSES.into());
        }
        Some(
            fingerprint_cycles_exr(
                &directory.join(file),
                resolution,
                bit_depth,
                cycles_passes::exr_channels(&selected),
            )?
            .ok_or(PASSES)?,
        )
    };
    Ok(Fingerprints {
        render_sha256,
        output_sha256,
        passes_sha256,
        device,
    })
}

/// # Safety
/// Input has length readable bytes and size is writable and disjoint. Release
/// the result with arachne_free_document_png_v1 using the returned size.
#[no_mangle]
pub unsafe extern "C" fn arachne_blender_render_pass_plan_v1(
    input: *const u8,
    length: usize,
    size: &mut usize,
) -> *mut u8 {
    let request = unsafe { from_raw_parts(input, length) };
    let reply = serde_json::from_slice::<Vec<String>>(request)
        .map_err(|_| cycles_passes::INVALID)
        .and_then(|names| cycles_passes::select(names.iter().map(String::as_str)))
        .map(|selected| {
            let layers: Vec<_> = std::iter::once(&cycles_passes::COMBINED)
                .chain(selected)
                .collect();
            serde_json::to_vec(&json!({
                "layers": layers,
                "stem": cycles_passes::EXR_STEM,
                "file": cycles_passes::file_name(),
                "bitDepth": cycles_passes::BIT_DEPTH,
                "format": [
                    ["media_type", "MULTI_LAYER_IMAGE"],
                    ["exr_codec", "ZIP"],
                    ["color_depth", cycles_passes::BIT_DEPTH.to_string()],
                    ["use_exr_interleave", true]
                ]
            }))
        });
    return_plan(reply, size)
}
