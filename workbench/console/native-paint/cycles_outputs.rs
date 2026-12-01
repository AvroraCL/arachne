//! Verify every artifact in a completed Cycles render against its frozen report.

use crate::{blender_json::return_plan, cycles_passes, cycles_render_report::matches_frozen_frame};
use crate::{render_exr::fingerprint_cycles_exr, render_png::fingerprint_render_png};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::path::Path;
use std::slice::from_raw_parts;
use std::{fs::File, io::BufReader};

pub(crate) const DISPLAY_FILE: &str = "cycles.png";
pub(crate) const DISPLAY_BIT_DEPTH: u8 = 8;
const FRAME_BOUNDS: &str = "Cycles 输出尺寸与相机边界不一致";

pub(crate) fn primary_file(format: &str) -> &'static str {
    if format == "OPEN_EXR" {
        "cycles.exr"
    } else {
        DISPLAY_FILE
    }
}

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
    let frame = json!([settings["width"], settings["height"]]);
    let region = &input["renderRegion"];
    if report["frame_resolution"] != frame || &report["render_region"] != region {
        return Err(FRAME_BOUNDS.into());
    }
    let resolution = serde_json::from_value(if region.is_null() {
        frame
    } else {
        region["output"].clone()
    })?;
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
        return Err(FRAME_BOUNDS.into());
    }
    let settings = &report["render_effective"];
    let output = &report["output"];
    let exr = format == "OPEN_EXR";
    let primary_file = primary_file(format);
    let preview_depth = if exr {
        json!(DISPLAY_BIT_DEPTH)
    } else {
        settings["bitDepth"].clone()
    };
    if settings["fileFormat"].as_str() != Some(format)
        || output["file"].as_str() != Some(primary_file)
        || output["preview"].as_str() != Some(DISPLAY_FILE)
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
        fingerprint_render_png(&directory.join(DISPLAY_FILE), resolution, Some(depth), rgba)?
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
    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct Setup {
        selected: Vec<String>,
        directory: String,
        view_layer: String,
        existing_compositor: bool,
    }

    let request = unsafe { from_raw_parts(input, length) };
    let reply = serde_json::from_slice::<Setup>(request)
        .map_err(|_| cycles_passes::INVALID)
        .and_then(|setup| {
            let selected = cycles_passes::select(setup.selected.iter().map(String::as_str))?;
            let layers: Vec<_> = std::iter::once(&cycles_passes::COMBINED)
                .chain(selected)
                .collect();
            let mut nodes = vec![json!({
                "kind": "CompositorNodeRLayers", "label": "Arachne · Render Layers",
                "attributes": [["layer", &setup.view_layer]]
            })];
            let mut links = Vec::new();
            let group = (!setup.existing_compositor).then(|| {
                links.push(json!([[0, "Image"], [nodes.len(), "Image"]]));
                nodes.push(json!({"kind": "NodeGroupOutput", "attributes": [["location", [315, 130]]]}));
                json!({"name": "Arachne · Render Passes", "kind": "CompositorNodeTree", "output": "Image"})
            });
            let file_node = nodes.len();
            nodes.push(json!({
                "kind": "CompositorNodeOutputFile", "label": "Arachne · Linear EXR Passes",
                "attributes": [
                    ["location", [315, -65]], ["directory", setup.directory],
                    ["file_name", cycles_passes::EXR_STEM], ["save_as_render", false],
                    ["use_file_extension", true]
                ]
            }));
            links.extend(layers.iter().map(|entry| json!([[0, entry.output], [file_node, entry.layer]])));
            let files: Vec<_> = layers.iter().map(|entry| (entry.kind, entry.layer)).collect();
            let enable: Vec<_> = layers.iter().filter_map(|entry| entry.enable).collect();
            let required: Vec<_> = layers.iter().map(|entry| entry.output).collect();
            Ok(serde_json::to_vec(&json!({
                "group": group,
                "nodes": nodes,
                "links": links,
                "enable": enable,
                "required": required,
                "fileNode": file_node,
                "files": files,
                "format": [
                    ["media_type", "MULTI_LAYER_IMAGE"],
                    ["exr_codec", "ZIP"],
                    ["color_depth", cycles_passes::BIT_DEPTH.to_string()],
                    ["use_exr_interleave", true]
                ],
                "report": {"file": cycles_passes::file_name(), "bitDepth": cycles_passes::BIT_DEPTH,
                    "selected": setup.selected, "viewLayer": setup.view_layer},
            })))
        });
    return_plan(reply, size)
}
