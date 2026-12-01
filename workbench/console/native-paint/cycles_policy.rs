//! Select Cycles defaults and fallback behavior before applying Blender RNA.

use crate::{
    blender_json::return_plan,
    cycles_light_paths,
    cycles_outputs::{DISPLAY_BIT_DEPTH, DISPLAY_FILE},
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::slice::from_raw_parts;

type Result<T> = std::result::Result<T, &'static str>;
const INVALID: &str = "Cycles 渲染参数无效";
pub(crate) const GPU_BACKENDS: &[&str] = &["OPTIX", "CUDA", "HIP", "ONEAPI"];
pub(crate) const METAL_BACKENDS: &[&str] = &["METAL"];
const GPU_REQUIRED: &str = "没有可用的 Cycles GPU 设备，请在渲染属性中选择自动或 CPU";

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum Device {
    Auto,
    Cpu,
    Gpu,
}

#[derive(Serialize)]
pub(crate) struct DevicePolicy {
    pub(crate) backends: &'static [&'static str],
    pub(crate) missing_device: Option<&'static str>,
    pub(crate) retry_gpu_failure: bool,
}

pub(crate) fn device_policy(platform: &str, request: Device) -> DevicePolicy {
    DevicePolicy {
        backends: match (platform, request) {
            (_, Device::Cpu) => &[],
            ("darwin", _) => METAL_BACKENDS,
            (_, _) => GPU_BACKENDS,
        },
        missing_device: matches!(request, Device::Gpu).then_some(GPU_REQUIRED),
        retry_gpu_failure: matches!(request, Device::Auto),
    }
}

type Assignment = (&'static str, &'static str, Value);
type Reading = (&'static str, &'static str, &'static str);

const EFFECTIVE: [Reading; 7] = [
    ("adaptive", "cycles", "use_adaptive_sampling"),
    ("noiseThreshold", "cycles", "adaptive_threshold"),
    ("maxBounces", "cycles", "max_bounces"),
    ("transparent", "render", "film_transparent"),
    ("colorMode", "image", "color_mode"),
    ("fileFormat", "image", "file_format"),
    ("bitDepth", "image", "color_depth"),
];

const APPEARANCE: [Reading; 5] = [
    ("viewTransform", "view", "view_transform"),
    ("look", "view", "look"),
    ("exposure", "view", "exposure"),
    ("gamma", "view", "gamma"),
    ("displayDevice", "display", "display_device"),
];

fn light_paths() -> impl Iterator<Item = Reading> {
    cycles_light_paths::FIELDS
        .iter()
        .map(|field| (field.key, "cycles", field.property))
}

fn read_values(
    properties: impl IntoIterator<Item = Reading>,
    values: &mut impl Iterator<Item = Value>,
) -> Value {
    Value::Object(
        properties
            .into_iter()
            .zip(values)
            .map(|((key, _, _), value)| (key.to_owned(), value))
            .collect(),
    )
}

fn observe(values: Vec<Value>) -> Result<Value> {
    if values.len() != EFFECTIVE.len() + cycles_light_paths::FIELDS.len() + APPEARANCE.len() {
        return Err(INVALID);
    }
    let mut values = values.into_iter();
    let mut effective = read_values(EFFECTIVE, &mut values);
    effective["lightPaths"] = read_values(light_paths(), &mut values);
    effective["colorManagement"] = read_values(APPEARANCE, &mut values);
    let depth = effective["bitDepth"]
        .as_str()
        .ok_or(INVALID)?
        .parse::<u8>()
        .map_err(|_| INVALID)?;
    effective["bitDepth"] = json!(depth);
    let color_mode = effective["colorMode"].as_str().ok_or(INVALID)?;
    let preview = (effective["fileFormat"] == "OPEN_EXR").then(|| {
        json!({
            "file": DISPLAY_FILE,
            "assignments": [["file_format", "PNG"], ["color_depth", &DISPLAY_BIT_DEPTH.to_string()],
                ["color_mode", color_mode],
                ["color_management", "FOLLOW_SCENE"]],
        })
    });
    Ok(json!({ "effective": effective, "preview": preview }))
}

#[derive(Serialize)]
struct RenderPolicy {
    assignments: Vec<Assignment>,
    observations: Vec<(&'static str, &'static str)>,
}

fn render_policy(
    settings: &Value,
    appearance: Option<&Value>,
    source_transparent: bool,
    preview: bool,
) -> Result<RenderPolicy> {
    let samples = settings["samples"].as_u64().ok_or(INVALID)?;
    let denoise = settings.get("denoise").cloned().unwrap_or(json!(true));
    let mut assignments = vec![
        ("render", "engine", json!("CYCLES")),
        ("cycles", "samples", json!(samples)),
        ("cycles", "use_denoising", denoise.clone()),
    ];
    let set_options = [
        ("adaptive", "use_adaptive_sampling"),
        ("noiseThreshold", "adaptive_threshold"),
        ("maxBounces", "max_bounces"),
    ];
    for (key, property) in set_options {
        if let Some(value) = settings.get(key) {
            assignments.push(("cycles", property, value.clone()));
        }
    }
    if let Some(paths) = settings.get("lightPaths") {
        let paths = cycles_light_paths::checked(paths).map_err(|_| INVALID)?;
        for field in &cycles_light_paths::FIELDS {
            assignments.push(("cycles", field.property, paths[field.key].clone()));
        }
    }
    let format = settings["fileFormat"].as_str().unwrap_or("PNG");
    let exr = format == "OPEN_EXR";
    assignments.push(("image", "file_format", json!(format)));
    let transparent = if let Some(value) = settings.get("transparent") {
        assignments.push(("render", "film_transparent", value.clone()));
        value.as_bool().ok_or(INVALID)?
    } else {
        source_transparent
    };
    if transparent || exr {
        assignments.push((
            "image",
            "color_mode",
            json!(if transparent { "RGBA" } else { "RGB" }),
        ));
    }
    if let Some(depth) = settings.get("bitDepth") {
        let depth = depth.as_u64().ok_or(INVALID)?;
        assignments.push(("image", "color_depth", json!(depth.to_string())));
    }
    if exr {
        assignments.extend([
            ("image", "exr_codec", json!("ZIP")),
            ("image", "color_management", json!("FOLLOW_SCENE")),
        ]);
    }
    assignments.extend([
        ("render", "use_stamp_filename", json!(false)),
        ("render", "use_stamp_hostname", json!(false)),
    ]);
    if let Some(device @ ("cpu" | "gpu")) = settings["device"].as_str() {
        assignments.push(("cycles", "device", json!(device.to_ascii_uppercase())));
    }
    if let Some(view) = appearance
        .and_then(Value::as_object)
        .filter(|view| !view.is_empty())
    {
        for (key, property) in [
            ("viewTransform", "view_transform"),
            ("look", "look"),
            ("exposure", "exposure"),
            ("gamma", "gamma"),
        ] {
            assignments.push(("view", property, view.get(key).ok_or(INVALID)?.clone()));
        }
    }
    if preview {
        assignments.extend([
            ("cycles", "preview_samples", json!(samples)),
            ("cycles", "use_preview_denoising", denoise.clone()),
        ]);
        if denoise.as_bool().ok_or(INVALID)? {
            // Display early samples before starting viewport denoising.
            assignments.push((
                "cycles",
                "preview_denoising_start_sample",
                json!(4.min(samples)),
            ));
        }
        for (key, property) in [
            ("adaptive", "use_preview_adaptive_sampling"),
            ("noiseThreshold", "preview_adaptive_threshold"),
        ] {
            if let Some(value) = settings.get(key) {
                assignments.push(("cycles", property, value.clone()));
            }
        }
        // Encode the viewport PNG quickly for loopback transport.
        assignments.extend([
            ("image", "color_mode", json!("RGBA")),
            ("image", "compression", json!(5)),
        ]);
    }
    Ok(RenderPolicy {
        assignments,
        observations: EFFECTIVE
            .into_iter()
            .chain(light_paths())
            .chain(APPEARANCE)
            .map(|(_, target, property)| (target, property))
            .collect(),
    })
}

#[derive(Deserialize)]
#[serde(tag = "operation", rename_all = "camelCase")]
enum Request {
    Device {
        platform: String,
        requested: Device,
    },
    Settings {
        settings: Value,
        appearance: Option<Value>,
        source_transparent: bool,
        preview: bool,
    },
    Observe {
        values: Vec<Value>,
    },
}

/// # Safety
/// Input has length readable bytes and size is writable and disjoint. Release
/// the result with arachne_free_document_png_v1 using the returned size.
#[no_mangle]
pub unsafe extern "C" fn arachne_cycles_render_policy_v1(
    input: *const u8,
    length: usize,
    size: &mut usize,
) -> *mut u8 {
    let request = unsafe { from_raw_parts(input, length) };
    let reply = serde_json::from_slice(request)
        .map_err(|_| INVALID)
        .and_then(|request| match request {
            Request::Device {
                platform,
                requested,
            } => Ok(serde_json::to_vec(&device_policy(&platform, requested))),
            Request::Settings {
                settings,
                appearance,
                source_transparent,
                preview,
            } => {
                let policy =
                    render_policy(&settings, appearance.as_ref(), source_transparent, preview)?;
                Ok(serde_json::to_vec(&policy))
            }
            Request::Observe { values } => Ok(serde_json::to_vec(&observe(values)?)),
        });
    return_plan(reply, size)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn explicit_device_requests_cannot_fall_back_to_another_device() {
        let cpu = device_policy("darwin", Device::Cpu);
        assert!(cpu.backends.is_empty() && !cpu.retry_gpu_failure);
        let gpu = device_policy("win32", Device::Gpu);
        assert_eq!(gpu.backends, ["OPTIX", "CUDA", "HIP", "ONEAPI"]);
        assert_eq!(gpu.missing_device, Some(GPU_REQUIRED));
        assert!(!gpu.retry_gpu_failure);
        let auto = device_policy("darwin", Device::Auto);
        assert_eq!(auto.backends, ["METAL"]);
        assert!(auto.missing_device.is_none() && auto.retry_gpu_failure);
    }

    #[test]
    fn output_and_viewport_preserve_alpha_format_and_denoising_order() {
        let exr = json!({"samples":2, "fileFormat":"OPEN_EXR", "bitDepth":32, "transparent":false});
        let preview = render_policy(&exr, None, true, true).unwrap().assignments;
        let images: Vec<_> = preview
            .iter()
            .filter(|entry| entry.0 == "image")
            .map(|entry| (entry.1, entry.2.clone()))
            .collect();
        assert_eq!(
            images,
            [
                ("file_format", json!("OPEN_EXR")),
                ("color_mode", json!("RGB")),
                ("color_depth", json!("32")),
                ("exr_codec", json!("ZIP")),
                ("color_management", json!("FOLLOW_SCENE")),
                ("color_mode", json!("RGBA")),
                ("compression", json!(5)),
            ]
        );
        assert!(preview.contains(&("cycles", "preview_denoising_start_sample", json!(2))));
        let plain = render_policy(&json!({"samples": 8, "denoise":false}), None, false, false)
            .unwrap()
            .assignments;
        assert!(!plain
            .iter()
            .any(|(_, property, _)| *property == "color_mode"));
        assert!(!plain
            .iter()
            .any(|(_, property, _)| property.starts_with("preview_")));
    }

    #[test]
    fn published_light_defaults_drive_all_blender_properties() {
        let defaults = cycles_light_paths::schema()["defaults"].clone();
        let policy = render_policy(
            &json!({"samples":8, "lightPaths": defaults}),
            None,
            false,
            false,
        )
        .unwrap();
        assert_eq!(
            policy
                .observations
                .iter()
                .filter(|&&(target, prop)| target == "cycles"
                    && cycles_light_paths::FIELDS
                        .iter()
                        .any(|field| field.property == prop))
                .count(),
            10
        );
        assert!(policy
            .assignments
            .contains(&("cycles", "diffuse_bounces", json!(4.0))));
        assert!(policy
            .assignments
            .contains(&("cycles", "caustics_refractive", json!(true))));
    }
}
