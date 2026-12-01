//! Normalize local render preferences and freeze portable version-one presets.

use super::render_options::{render_passes, Catalog};
use crate::cycles_light_paths;
use indexmap::IndexMap;
use serde::Deserialize;
use serde_json::{json, Map, Value};
use std::collections::HashMap;

type Object = Map<String, Value>;
type Result<T> = std::result::Result<T, String>;

const SIZES: [(&str, [u32; 2]); 6] = [
    ("960x720", [960, 720]),
    ("1440x1080", [1440, 1080]),
    ("1920x1080", [1920, 1080]),
    ("1080x1440", [1080, 1440]),
    ("3840x2160", [3840, 2160]),
    ("2160x3840", [2160, 3840]),
];
const QUALITY: [(&str, u32); 3] = [("fast", 16), ("standard", 64), ("high", 128)];
const FRAMING: [&str; 3] = ["auto", "viewport", "saved"];
const DEVICES: [&str; 3] = ["auto", "cpu", "gpu"];
const NOISE_DEFAULT: f64 = 0.01;
const BOUNCES_DEFAULT: u32 = 12;
const PRESET_FIELDS: [&str; 11] = [
    "framing",
    "width",
    "height",
    "samples",
    "denoise",
    "adaptive",
    "noiseThreshold",
    "maxBounces",
    "transparent",
    "fileFormat",
    "bitDepth",
];
const OPTIONAL: [&str; 4] = ["pngSpace", "exrSpace", "lightPaths", "renderPasses"];

struct Normalized {
    fields: Object,
    width: u32,
    height: u32,
    samples: u32,
}

fn text_in(value: &Value, choices: &[&str]) -> bool {
    value.as_str().is_some_and(|s| choices.contains(&s))
}

fn integer(value: &Value, low: f64, high: f64) -> Option<u32> {
    value
        .as_f64()
        .filter(|n| (low..=high).contains(n) && n.fract() == 0.0)
        .map(|n| n as u32)
}

fn dimensions(raw: &Value, catalog: &Catalog) -> Option<[u32; 2]> {
    let checked = |value| {
        integer(
            value,
            catalog.limits.min_dimension,
            catalog.limits.max_dimension,
        )
    };
    Some([checked(&raw["width"])?, checked(&raw["height"])?])
}

fn samples(raw: &Value, catalog: &Catalog) -> Option<u32> {
    integer(&raw["samples"], 1.0, catalog.limits.max_samples)
}

fn threshold(value: &Value) -> Option<f64> {
    value.as_f64().filter(|n| (0.0..=1.0).contains(n))
}

fn depth_allowed(value: &Value, depths: &[f64]) -> bool {
    value.as_f64().is_some_and(|n| depths.contains(&n))
}

fn named_value<T: Copy>(list: &[(&'static str, T)], name: &Value) -> Option<(&'static str, T)> {
    let name = name.as_str()?;
    list.iter().copied().find(|(label, _)| *label == name)
}

fn normalize(raw: &Value, catalog: &Catalog) -> Normalized {
    let custom_size = (raw["size"] == "custom")
        .then(|| dimensions(raw, catalog))
        .flatten();
    let custom_quality = (raw["quality"] == "custom")
        .then(|| samples(raw, catalog))
        .flatten();
    let (size, [width, height]) = custom_size
        .map(|value| ("custom", value))
        .or_else(|| named_value(&SIZES, &raw["size"]))
        .unwrap_or(SIZES[0]);
    let (quality, samples) = custom_quality
        .map(|value| ("custom", value))
        .or_else(|| named_value(&QUALITY, &raw["quality"]))
        .unwrap_or(QUALITY[1]);
    let format = raw["fileFormat"]
        .as_str()
        .filter(|format| catalog.depths(format).is_some())
        .unwrap_or("PNG");
    let exr = format == "OPEN_EXR";
    let framing = raw["framing"]
        .as_str()
        .filter(|value| FRAMING.contains(value))
        .unwrap_or("auto");
    let mut result = Object::from_iter([
        ("framing".into(), json!(framing)),
        ("size".into(), json!(size)),
        ("quality".into(), json!(quality)),
    ]);
    if custom_size.is_some() {
        result.insert("width".into(), json!(width));
        result.insert("height".into(), json!(height));
    }
    if custom_quality.is_some() {
        result.insert("samples".into(), json!(samples));
    }
    if raw["denoise"] == false {
        result.insert("denoise".into(), json!(false));
    }
    if text_in(&raw["device"], &DEVICES[1..]) {
        result.insert("device".into(), raw["device"].clone());
    }
    if raw["adaptive"] == false {
        result.insert("adaptive".into(), json!(false));
    }
    if let Some(n) = threshold(&raw["noiseThreshold"]).filter(|n| *n != NOISE_DEFAULT) {
        result.insert("noiseThreshold".into(), json!(n));
    }
    if let Some(n) = integer(&raw["maxBounces"], 0.0, 64.0).filter(|n| *n != BOUNCES_DEFAULT) {
        result.insert("maxBounces".into(), json!(n));
    }
    if raw["transparent"] == true {
        result.insert("transparent".into(), json!(true));
    }
    // Old persisted preferences may contain fields from an invalid or oversized option.
    if let Ok(paths) = cycles_light_paths::checked(&raw["lightPaths"]) {
        result.insert("lightPaths".into(), Value::Object(paths));
    }
    if let Ok(passes) = render_passes(&raw["renderPasses"], f64::from(width), f64::from(height)) {
        if !passes.is_empty() {
            result.insert("renderPasses".into(), json!(passes));
        }
    }
    if exr {
        result.insert("fileFormat".into(), json!(format));
    }
    for (key, default) in [
        ("pngSpace", "srgb"),
        ("exrSpace", catalog.default_exr_space.as_str()),
    ] {
        if catalog.supports_profile(key, &raw[key]) && raw[key] != default {
            result.insert(key.into(), raw[key].clone());
        }
    }
    let depths = catalog.depths(format).unwrap_or_default();
    if depth_allowed(&raw["bitDepth"], depths) {
        result.insert("bitDepth".into(), raw["bitDepth"].clone());
    } else if exr {
        result.insert("bitDepth".into(), json!(16));
    }
    Normalized {
        fields: result,
        width,
        height,
        samples,
    }
}

fn copy_fields(result: &mut Object, source: &Object, keys: &[&str]) {
    for key in keys {
        if let Some(value) = source.get(*key) {
            result.insert((*key).into(), value.clone());
        }
    }
}

fn editor_values(raw: &Value, catalog: &Catalog) -> Object {
    let Normalized {
        fields: options,
        width,
        height,
        samples,
    } = normalize(raw, catalog);
    let default = |key, fallback| options.get(key).cloned().unwrap_or(fallback);
    let mut editor = Object::from_iter([
        ("framing".into(), options["framing"].clone()),
        ("width".into(), json!(width)),
        ("height".into(), json!(height)),
        ("samples".into(), json!(samples)),
        ("denoise".into(), default("denoise", json!(true))),
        ("device".into(), default("device", json!("auto"))),
        ("adaptive".into(), default("adaptive", json!(true))),
        (
            "noiseThreshold".into(),
            default("noiseThreshold", json!(NOISE_DEFAULT)),
        ),
        (
            "maxBounces".into(),
            default("maxBounces", json!(BOUNCES_DEFAULT)),
        ),
        ("transparent".into(), default("transparent", json!(false))),
        ("fileFormat".into(), default("fileFormat", json!("PNG"))),
        ("bitDepth".into(), default("bitDepth", Value::Null)),
    ]);
    copy_fields(&mut editor, &options, &OPTIONAL);
    editor
}

fn update(preferences: &Value, patch: Object, catalog: &Catalog) -> Result<Object> {
    const INVALID: &str = "请输入有效的渲染设置";
    if patch.keys().any(|key| {
        key != "device"
            && !PRESET_FIELDS.contains(&key.as_str())
            && !OPTIONAL.contains(&key.as_str())
    }) {
        return Err("渲染设置无效".into());
    }
    let switched_format = patch.contains_key("fileFormat") && !patch.contains_key("bitDepth");
    let mut value = editor_values(preferences, catalog);
    value.extend(patch);
    if let Some(paths) = value.get("lightPaths").filter(|paths| !paths.is_null()) {
        cycles_light_paths::checked(paths)?;
    }
    let format = value["fileFormat"].as_str().ok_or("渲染输出格式无效")?;
    let depths = catalog.depths(format).ok_or("渲染输出格式无效")?;
    let exr = format == "OPEN_EXR";
    for (key, message) in [
        ("pngSpace", "PNG 输出颜色空间无效"),
        ("exrSpace", "EXR 输出颜色空间无效"),
    ] {
        if value
            .get(key)
            .is_some_and(|entry| !catalog.supports_profile(key, entry))
        {
            return Err(message.into());
        }
    }
    if switched_format && !depth_allowed(&value["bitDepth"], depths) {
        value.insert("bitDepth".into(), if exr { json!(16) } else { Value::Null });
    }
    let mut value = Value::Object(value);
    let [width, height] = dimensions(&value, catalog).ok_or(INVALID)?;
    let samples = samples(&value, catalog).ok_or(INVALID)?;
    if !text_in(&value["framing"], &FRAMING)
        || !text_in(&value["device"], &DEVICES)
        || ["denoise", "adaptive", "transparent"]
            .iter()
            .any(|field| !value[*field].is_boolean())
        || threshold(&value["noiseThreshold"]).is_none()
        || integer(&value["maxBounces"], 0.0, 64.0).is_none()
        || !((!exr && value["bitDepth"].is_null()) || depth_allowed(&value["bitDepth"], depths))
    {
        return Err(INVALID.into());
    }
    if let Some(passes) = value.get("renderPasses") {
        render_passes(passes, f64::from(width), f64::from(height))?;
    }
    let size = SIZES
        .iter()
        .find(|(_, size)| *size == [width, height])
        .map_or("custom", |(id, _)| id);
    let quality = QUALITY
        .iter()
        .find(|(_, s)| *s == samples)
        .map_or("custom", |(id, _)| id);
    value["size"] = json!(size);
    value["quality"] = json!(quality);
    Ok(normalize(&value, catalog).fields)
}

fn capture(preferences: &Value, camera: Value, saved: Value, catalog: &Catalog) -> Result<Object> {
    let editor = editor_values(preferences, catalog);
    let camera = match editor["framing"].as_str() {
        Some("viewport") if camera.is_null() => {
            return Err("请先打开三维视口，再使用当前视角".into())
        }
        Some("viewport") => camera,
        Some("saved") if saved.is_null() => return Err("请先保存工程的渲染相机".into()),
        Some("saved") => saved,
        _ => Value::Null,
    };
    let mut output = Object::new();
    copy_fields(&mut output, &editor, &["width", "height", "samples"]);
    output.insert("textureJobId".into(), Value::Null);
    if editor["denoise"] == false {
        output.insert("denoise".into(), json!(false));
    }
    let exr = editor["fileFormat"] == "OPEN_EXR";
    if exr {
        copy_fields(&mut output, &editor, &["fileFormat"]);
    }
    if !editor["bitDepth"].is_null() {
        copy_fields(&mut output, &editor, &["bitDepth"]);
    }
    output_color_fields(&mut output, &editor);
    copy_fields(
        &mut output,
        &editor,
        &[
            "device",
            "adaptive",
            "noiseThreshold",
            "maxBounces",
            "transparent",
        ],
    );
    output.insert("camera".into(), camera);
    Ok(output)
}

fn output_color_fields(result: &mut Object, editor: &Object) {
    let space = if editor["fileFormat"] == "OPEN_EXR" {
        "exrSpace"
    } else {
        "pngSpace"
    };
    copy_fields(result, editor, &[space, "lightPaths", "renderPasses"]);
}

fn capture_preset(preferences: &Value, catalog: &Catalog) -> Result<Object> {
    let editor = editor_values(preferences, catalog);
    if editor["framing"] == "viewport" {
        return Err("请先保存当前视角为工程相机".into());
    }
    let mut output = Object::from_iter([("version".into(), json!(1))]);
    copy_fields(&mut output, &editor, &PRESET_FIELDS);
    output_color_fields(&mut output, &editor);
    Ok(output)
}

pub(super) fn check_preset(mut raw: Object, catalog: &Catalog) -> Result<Object> {
    if raw.shift_remove("version").and_then(|v| v.as_f64()) != Some(1.0)
        || !PRESET_FIELDS.iter().all(|key| raw.contains_key(*key))
        || raw
            .keys()
            .any(|key| !PRESET_FIELDS.contains(&key.as_str()) && !OPTIONAL.contains(&key.as_str()))
        || raw
            .get("lightPaths")
            .is_some_and(|paths| paths.is_null() || paths == false)
        || !text_in(&raw["framing"], &["auto", "saved"])
    {
        return Err("工程渲染预设无效".into());
    }
    capture_preset(&Value::Object(update(&Value::Null, raw, catalog)?), catalog)
}

pub(super) fn preset_fields(value: Value) -> Result<Object> {
    match value {
        Value::Object(fields) => Ok(fields),
        _ => Err("工程渲染预设无效".into()),
    }
}

fn load_preset(raw: Value, device: Value, catalog: &Catalog) -> Result<Object> {
    let mut patch = check_preset(preset_fields(raw)?, catalog)?;
    patch.shift_remove("version");
    patch.insert("device".into(), device);
    update(&Value::Null, patch, catalog)
}

#[derive(Deserialize)]
struct Project {
    id: String,
    preset: Option<Value>,
    #[serde(rename = "hasCamera")]
    has_camera: bool,
}

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "camelCase")]
enum SessionCommand {
    Read {
        project: Option<Project>,
        effective: bool,
    },
    Local,
    SetLocal {
        value: Value,
    },
    Set {
        project: Option<Project>,
        value: Value,
    },
    Reset {
        project: Option<Project>,
    },
}

struct Draft {
    preset: String,
    options: Object,
}

pub(super) struct Session {
    catalog: Catalog,
    local: Object,
    drafts: HashMap<String, Draft>,
}

impl Session {
    pub(super) fn open(bytes: &[u8]) -> Option<Self> {
        #[derive(Deserialize)]
        struct Initial {
            catalog: Catalog,
            local: Value,
        }
        let Initial { catalog, local } = serde_json::from_slice(bytes).ok()?;
        Some(Self {
            local: normalize(&local, &catalog).fields,
            catalog,
            drafts: HashMap::new(),
        })
    }

    fn read(&mut self, project: Option<Project>, effective: bool) -> Result<Value> {
        let (mut result, has_camera) = match project {
            Some(Project {
                id,
                preset: Some(preset),
                has_camera,
            }) => {
                let base = preset.to_string();
                let device = self.local.get("device");
                let options = if let Some(draft) =
                    self.drafts.get(&id).filter(|draft| draft.preset == base)
                {
                    let mut options = draft.options.clone();
                    match device {
                        Some(device) => options.insert("device".into(), device.clone()),
                        None => options.shift_remove("device"),
                    };
                    options
                } else {
                    self.drafts.remove(&id);
                    load_preset(
                        preset,
                        device.cloned().unwrap_or_else(|| json!("auto")),
                        &self.catalog,
                    )?
                };
                (options, has_camera)
            }
            project => (
                self.local.clone(),
                project.is_some_and(|project| project.has_camera),
            ),
        };
        if effective && !has_camera && result.get("framing").is_some_and(|value| value == "saved") {
            result.insert("framing".into(), json!("auto"));
        }
        Ok(Value::Object(result))
    }

    pub(super) fn command(&mut self, bytes: &[u8]) -> Result<Value> {
        let command = serde_json::from_slice(bytes).map_err(|_| "渲染设置无效")?;
        match command {
            SessionCommand::Read { project, effective } => return self.read(project, effective),
            SessionCommand::Local => return Ok(Value::Object(self.local.clone())),
            SessionCommand::SetLocal { value } => {
                self.local = normalize(&value, &self.catalog).fields
            }
            SessionCommand::Set { project, value } => {
                let options = normalize(&value, &self.catalog).fields;
                if let Some(Project {
                    id,
                    preset: Some(preset),
                    ..
                }) = project
                {
                    match options.get("device") {
                        Some(device) => self.local.insert("device".into(), device.clone()),
                        None => self.local.shift_remove("device"),
                    };
                    self.drafts.insert(
                        id,
                        Draft {
                            preset: preset.to_string(),
                            options,
                        },
                    );
                    self.local = normalize(
                        &Value::Object(std::mem::take(&mut self.local)),
                        &self.catalog,
                    )
                    .fields;
                } else {
                    self.local = options;
                }
            }
            SessionCommand::Reset { project } => {
                if let Some(project) = project {
                    self.drafts.remove(&project.id);
                }
            }
        }
        Ok(Value::Null)
    }
}

fn resolve_project(
    request: Value,
    preset: Value,
    saved_camera: Value,
    catalog: &Catalog,
) -> Result<Value> {
    let flag = |key| {
        request
            .get(key)
            .map_or(Some(false), Value::as_bool)
            .ok_or("工程渲染选项无效")
    };
    let use_camera = flag("useProjectCamera")?;
    let use_preset = flag("useProjectPreset")?;
    let raw = request.get("settings");
    let normalize =
        |raw| super::render_options::options(raw, catalog.limits.min_dimension, catalog);
    if use_preset {
        if preset.is_null() {
            return Err("请先保存工程渲染预设".into());
        }
        if raw.is_some_and(|raw| {
            !raw.as_object()
                .is_some_and(|values| values.keys().all(|key| key == "device"))
        }) {
            return Err("使用工程渲染预设时只可指定本机渲染设备".into());
        }
        let device = raw
            .and_then(|raw| raw.get("device"))
            .filter(|value| !value.is_null())
            .cloned()
            .unwrap_or(json!("auto"));
        let mut preferences = load_preset(preset, device, catalog)?;
        if use_camera {
            preferences.insert("framing".into(), json!("saved"));
        }
        let captured = capture(
            &Value::Object(preferences),
            Value::Null,
            saved_camera,
            catalog,
        )?;
        return Ok(json!({"settings":normalize(&Value::Object(captured))?}));
    }
    if !use_camera {
        return Ok(json!({"passthrough":true}));
    }
    if raw
        .and_then(|raw| raw.get("camera"))
        .is_some_and(|camera| !camera.is_null())
    {
        return Err("工程渲染相机和指定相机只能选择一个".into());
    }
    if saved_camera.is_null() {
        return Err("请先保存工程的渲染相机".into());
    }
    let mut settings = normalize(raw.filter(|raw| !raw.is_null()).unwrap_or(&json!({})))?;
    settings["camera"] = saved_camera;
    Ok(json!({"settings":settings}))
}

#[derive(Deserialize)]
#[serde(
    tag = "action",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub(super) enum Request {
    Catalog,
    Normalize {
        raw: Value,
    },
    Editor {
        raw: Value,
    },
    Update {
        raw: Value,
        patch: Value,
    },
    Capture {
        raw: Value,
        camera: Value,
        saved_camera: Value,
    },
    CapturePreset {
        raw: Value,
    },
    CheckPreset {
        raw: Value,
    },
    LoadPreset {
        raw: Value,
        device: Value,
    },
    ResolveProject {
        request: Value,
        #[serde(default)]
        preset: Value,
        #[serde(default)]
        saved_camera: Value,
    },
}

impl Request {
    pub(super) fn apply(self, catalog: &Catalog) -> Result<Value> {
        let result = match self {
            Self::Catalog => {
                let sizes: IndexMap<_, _> = SIZES.into_iter().collect();
                let quality: IndexMap<_, _> = QUALITY.into_iter().collect();
                return Ok(
                    json!({"sizes": sizes, "quality": quality,"bookmarkLimit":super::render_bookmarks::LIMIT}),
                );
            }
            Self::Normalize { raw } => normalize(&raw, catalog).fields,
            Self::Editor { raw } => editor_values(&raw, catalog),
            Self::Update {
                raw,
                patch: Value::Object(patch),
            } => update(&raw, patch, catalog)?,
            Self::Update { .. } => return Err("渲染设置无效".into()),
            Self::Capture {
                raw,
                camera,
                saved_camera,
            } => capture(&raw, camera, saved_camera, catalog)?,
            Self::CapturePreset { raw } => capture_preset(&raw, catalog)?,
            Self::CheckPreset { raw } => check_preset(preset_fields(raw)?, catalog)?,
            Self::LoadPreset { raw, device } => load_preset(raw, device, catalog)?,
            Self::ResolveProject {
                request,
                preset,
                saved_camera,
            } => return resolve_project(request, preset, saved_camera, catalog),
        };
        Ok(Value::Object(result))
    }
}
