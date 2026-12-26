//! Resolve the frozen render scene and accept the staged renderer output.
use super::{
    file_hash::valid_sha256,
    png_header::png_size_matches,
    render_exr_spaces::{exr_space, DEFAULT_EXR},
    render_region::{normalized_pixels, output_size, valid_normalized},
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};

const INVALID: &str = "渲染预览与冻结的出图设置不一致";
type Result<T> = std::result::Result<T, &'static str>;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Settings {
    width: u32,
    height: u32,
    samples: u32,
    camera: Option<Value>,
    file_format: String,
    bit_depth: u8,
    transparent: bool,
    #[serde(default)]
    oidn: bool,
    png_space: Option<String>,
    exr_space: Option<String>,
}

impl Settings {
    fn frame(&self) -> [u32; 2] {
        [self.width, self.height]
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct NormalizedRegion {
    enabled: bool,
    crop: bool,
    x0: f64,
    y0: f64,
    x1: f64,
    y1: f64,
}

#[derive(Deserialize, Serialize)]
struct PixelRegion {
    frame: [u32; 2],
    pixels: [u32; 4],
    crop: bool,
    output: [u32; 2],
}

fn region(value: Value, frame: [u32; 2]) -> Result<Option<PixelRegion>> {
    if value["enabled"] != true {
        return Ok(None);
    }
    let region: NormalizedRegion = serde_json::from_value(value).map_err(|_| "渲染区域无效")?;
    let bounds = [region.x0, region.y0, region.x1, region.y1];
    if !region.enabled || !valid_normalized(bounds) {
        return Err("渲染区域无效");
    }
    if frame.into_iter().any(|axis| axis < 4) {
        return Err("渲染区域与相机画面不一致");
    }
    let pixels = normalized_pixels(frame, bounds);
    Ok(Some(PixelRegion {
        frame,
        pixels,
        crop: region.crop,
        output: output_size(frame, pixels, region.crop),
    }))
}

#[derive(Deserialize, Serialize)]
struct Scene {
    lighting: Value,
    appearance: Value,
    optics: Value,
    visibility: Option<Value>,
    region: Option<PixelRegion>,
}

#[derive(Deserialize, Default)]
#[serde(default)]
pub(crate) struct SceneOptions {
    #[serde(rename = "layerLightingOverride")]
    layer_lighting_override: bool,
    lighting: Value,
    appearance: Value,
    optics: Value,
    visibility: Value,
    region: Value,
    bookmarks: Vec<Value>,
}

fn freeze(options: SceneOptions, bookmark: Option<Value>, frame: [u32; 2]) -> Result<Scene> {
    let bookmark = bookmark.as_ref().and_then(|entry| {
        let id = entry.get("id")?;
        options
            .bookmarks
            .iter()
            .find(|item| item.get("id") == Some(id))
    });
    let pick = |field, current: Value| {
        bookmark
            .and_then(|entry| entry.get(field))
            .filter(|value| !value.is_null())
            .cloned()
            .unwrap_or(current)
    };
    let optics = pick("optics", options.optics);
    let visibility = options
        .visibility
        .as_object()
        .is_some_and(|values| !values.is_empty())
        .then_some(options.visibility);
    Ok(Scene {
        // An explicit layer light list, including an empty one, is already
        // filtered against the frozen scene. A camera must not restore removed lights.
        lighting: if options.layer_lighting_override {
            options.lighting
        } else {
            pick("lighting", options.lighting)
        },
        appearance: options.appearance,
        optics: if optics == "source" {
            Value::Null
        } else {
            optics
        },
        visibility,
        region: region(options.region, frame)?,
    })
}

#[cfg(not(target_arch = "wasm32"))]
pub(crate) fn prepare_scene(
    settings: &Value,
    options: SceneOptions,
    bookmark: Option<Value>,
) -> Result<Value> {
    let settings = Settings::deserialize(settings).map_err(|_| INVALID)?;
    freeze(options, bookmark, settings.frame()).map(|scene| json!(scene))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct WorkerResult {
    #[serde(default)]
    oidn: bool,
    camera: Value,
    samples: u32,
    texture_sampling: Option<Value>,
    png_sha256: String,
    exr_sha256: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Proof {
    model_sha256: String,
    uv_sha256: String,
    material_fingerprint: Option<String>,
    textures: Map<String, Value>,
    texture_sets: Map<String, Value>,
}

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "camelCase")]
enum Request {
    Scene {
        settings: Settings,
        options: SceneOptions,
        bookmark: Option<Value>,
    },
    Finish {
        revision: u64,
        settings: Settings,
        scene: Scene,
        bookmark: Option<Value>,
        worker: WorkerResult,
        proof: Proof,
    },
}

fn finish(
    revision: u64,
    settings: Settings,
    scene: Scene,
    bookmark: Option<Value>,
    worker: WorkerResult,
    proof: Proof,
    header: &[u8],
) -> Result<Value> {
    let frame = settings.frame();
    let resolution = scene.region.as_ref().map_or(frame, |region| region.output);
    let depth = if settings.file_format == "PNG" {
        settings.bit_depth
    } else {
        8
    };
    if worker.samples != settings.samples
        || worker.oidn != settings.oidn
        || !png_size_matches(header, resolution)
        || header.get(24..26) != Some(&[depth, 6])
        || settings
            .camera
            .as_ref()
            .is_some_and(|camera| camera != &worker.camera)
        || !valid_sha256(&worker.png_sha256)
    {
        return Err(INVALID);
    }
    if settings.file_format == "OPEN_EXR" && worker.exr_sha256.is_none() {
        return Err("路径追踪未返回 OpenEXR");
    }
    let mut report = json!({
        "engine":"PATH_TRACING","revision":revision,"resolution":resolution,"frameResolution":frame,
        "region":scene.region,"camera":worker.camera,"samples":worker.samples,"fileFormat":settings.file_format,
        "bitDepth":settings.bit_depth,"transparent":settings.transparent,"lighting":scene.lighting,
        "appearance":scene.appearance,"optics":scene.optics,"visibility":scene.visibility,
        "modelSha256":proof.model_sha256,"uvSha256":proof.uv_sha256,"materialFingerprint":proof.material_fingerprint,
        "textures":proof.textures,"pngSha256":worker.png_sha256,"sha256":worker.png_sha256
    });
    if worker.oidn {
        report["oidn"] = json!(true);
    }
    if let Some(bookmark) = bookmark {
        report["cameraBookmark"] = bookmark;
    }
    if let Some(space) = settings.png_space {
        report["pngSpace"] = json!(space);
    }
    if let Some(sampling) = worker.texture_sampling {
        report["textureSampling"] = sampling;
    }
    if !proof.texture_sets.is_empty() {
        report["textureSets"] = Value::Object(proof.texture_sets);
    }
    if let Some(sha256) = worker.exr_sha256 {
        let (id, label) = match settings.exr_space.as_deref() {
            Some(id) => (id, exr_space(id).ok_or(INVALID)?.label),
            None => (DEFAULT_EXR, "scene-linear sRGB"),
        };
        if !valid_sha256(&sha256) {
            return Err(INVALID);
        }
        report["colorSpace"] = json!(label);
        report["colorInteropID"] = json!(id);
        report["alphaMode"] = json!("premultiplied");
        report["exrSha256"] = json!(sha256);
        report["sha256"] = json!(sha256);
    }
    Ok(report)
}

pub fn process(bytes: &[u8], header: &[u8]) -> Value {
    serde_json::from_slice(bytes)
        .map_err(|_| INVALID)
        .and_then(|request| match request {
            Request::Scene {
                settings,
                options,
                bookmark,
            } => freeze(options, bookmark, settings.frame()).map(|scene| json!(scene)),
            Request::Finish {
                revision,
                settings,
                scene,
                bookmark,
                worker,
                proof,
            } => finish(revision, settings, scene, bookmark, worker, proof, header),
        })
        .unwrap_or_else(|error| json!({"error":error}))
}
