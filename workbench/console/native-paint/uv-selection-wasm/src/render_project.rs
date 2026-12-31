//! Edit and validate the saved scene cursor and render settings as one project state.

#[path = "scene_patch.rs"]
mod scene_patch;
use super::{
    render_appearance, render_bookmarks, render_camera, render_lighting, render_options::Catalog,
    render_preferences, render_visibility,
};
use crate::render_region::valid_normalized;
use serde::Deserialize;
use serde_json::{json, Map, Value};

type Object = Map<String, Value>;
type Result<T> = std::result::Result<T, String>;

// Command name, saved property, and command payload key.
pub(super) const FIELDS: [(&str, &str, &str); 12] = [
    ("textureLayout", "textureLayout", "layout"),
    ("animation", "animation", "clip"),
    ("sceneCursor", "sceneCursor", "position"),
    ("renderViewLayers", "renderViewLayers", "layers"),
    ("renderVisibility", "renderVisibility", "visibility"),
    ("renderCamera", "renderCamera", "camera"),
    ("renderBookmark", "renderBookmarks", "patch"),
    ("renderAppearance", "renderAppearance", "appearance"),
    ("renderLighting", "renderLighting", "lighting"),
    ("renderOptics", "renderOptics", "optics"),
    ("renderRegion", "renderRegion", "region"),
    ("renderPreset", "renderPreset", "preset"),
];

pub(super) fn pending_job(jobs: &[Value], revision: &Value, settings: &Value) -> Option<usize> {
    const OUTPUT: [&str; 13] = [
        "viewLayer",
        "multilayer",
        "oidn",
        "width",
        "height",
        "samples",
        "maxBounces",
        "transparent",
        "device",
        "fileFormat",
        "bitDepth",
        "pngSpace",
        "exrSpace",
    ];
    jobs.iter().position(|job| {
        // Batch entries can have different lighting from their camera bookmark.
        if job["type"] != "paint-render"
            || job["bookmarked"] == true
            || &job["revision"] != revision
            || !matches!(job["status"].as_str(), Some("queued" | "running"))
            || !job["settings"].is_object()
        {
            return false;
        }
        let previous = &job["settings"];
        let camera_matches = match (previous.get("camera"), settings.get("camera")) {
            (Some(a), Some(b)) if a.is_object() && b.is_object() => {
                render_bookmarks::same_camera(a, b)
            }
            (a, b) => a == b,
        };
        camera_matches
            && OUTPUT
                .iter()
                .all(|key| previous.get(key) == settings.get(key))
    })
}

fn flags(value: &Value) -> Result<render_visibility::Flags> {
    Deserialize::deserialize(value).map_err(|_| "物体渲染显隐无效".into())
}

pub(super) fn region(value: &Value) -> Result<Value> {
    let error = "渲染区域无效";
    let inputs = value
        .as_object()
        .filter(|map| map.len() == 6)
        .ok_or(error)?;
    let enabled = inputs
        .get("enabled")
        .and_then(Value::as_bool)
        .ok_or(error)?;
    let crop = inputs.get("crop").and_then(Value::as_bool).ok_or(error)?;
    let read = |key| inputs.get(key).and_then(Value::as_f64).ok_or(error);
    let bounds = [read("x0")?, read("y0")?, read("x1")?, read("y1")?];
    if !valid_normalized(bounds) {
        return Err(error.into());
    }
    let [x0, y0, x1, y1] = bounds;
    Ok(json!({"enabled": enabled, "crop": crop, "x0": x0, "y0": y0, "x1": x1, "y1": y1}))
}

#[derive(Deserialize, serde::Serialize)]
#[serde(deny_unknown_fields)]
struct ViewLayer {
    name: String,
    samples: u32,
    collections: Vec<String>,
    // None follows the whole rig. An empty group keeps the environment only.
    lights: Option<Vec<String>>,
    material: Option<String>,
}

fn view_layers(value: Value, catalog: &Catalog) -> Result<Value> {
    use std::collections::HashSet;
    let layers: Vec<ViewLayer> = serde_json::from_value(value).map_err(|_| "视图层参数无效")?;
    let mut names = HashSet::new();
    let valid = |s: &String| !s.trim().is_empty() && !s.chars().any(char::is_control);
    let unique = |items: &[String]| {
        items.iter().all(valid) && items.iter().collect::<HashSet<_>>().len() == items.len()
    };
    for layer in &layers {
        if !valid(&layer.name) || layer.name.trim() != layer.name || !names.insert(&layer.name) {
            return Err("视图层名称无效或重复".into());
        }
        if layer.samples == 0 || f64::from(layer.samples) > catalog.limits.max_samples {
            return Err("视图层采样数超出范围".into());
        }
        if !unique(&layer.collections) || !unique(layer.lights.as_deref().unwrap_or_default())
            || layer.material.as_ref().is_some_and(|name| !valid(name))
        {
            return Err("视图层集合、材质或灯光设置无效".into());
        }
    }
    Ok(json!(layers))
}

fn normalize(field: &str, value: Value, catalog: &Catalog) -> Result<Value> {
    match field {
        "sceneCursor" => {
            let position: [f64; 3] =
                Deserialize::deserialize(&value).map_err(|_| "三维游标坐标无效")?;
            if position.into_iter().all(|n| n.abs() <= 1e6) {
                Ok(value)
            } else {
                Err("三维游标坐标无效".into())
            }
        }
        "renderViewLayers" => view_layers(value, catalog),
        "renderVisibility" => Ok(json!(render_visibility::checked(flags(&value)?)?)),
        "textureLayout" => super::texture_pages::normalize(value),
        "animation" => Ok(json!(crate::animation::Clip::read(value)?)),
        "renderCamera" => render_bookmarks::checked_camera(&value),
        "renderAppearance" => {
            let keys = value
                .as_object()
                .into_iter()
                .flat_map(|map| map.keys().cloned())
                .collect::<Vec<_>>();
            Ok(render_appearance::check(&value, &keys)?)
        }
        "renderLighting" => Ok(render_lighting::check(value)?),
        "renderOptics" => Ok(render_camera::check_optics(
            &value,
            value.as_object().map_or(0, Map::len),
        )?),
        "renderRegion" => region(&value),
        "renderPreset" => Ok(Value::Object(render_preferences::check_preset(
            render_preferences::preset_fields(value)?,
            catalog,
        )?)),
        _ => Err("工程渲染设置无效".into()),
    }
}

// Only count deformation records when editing the clip. Opening an existing
// clip or sampling it never depends on available memory at that moment.
fn deformation_count(clip: &Value) -> usize {
    let rows = |v: &Value| v.as_object().map_or(0, Map::len);
    let mut count = 0;
    for bone in clip["bones"].as_array().into_iter().flatten() {
        count += rows(&bone["weights"]);
        for skin in bone["bindings"].as_object().into_iter().flat_map(|m| m.values()) {
            count += rows(&skin["weights"]);
        }
    }
    for shape in clip["shapes"].as_array().into_iter().flatten() {
        count += rows(&shape["deltas"]);
    }
    count
}

fn check_deformation_count(clip: &Value, previous: usize) -> Result<()> {
    let n = deformation_count(clip);
    let limit = crate::capacity::workbench_limit(11, 0);
    if n > limit && n > previous {
        return Err(format!("骨骼权重和形态位移合计 {n} 条，超过本机预算 {limit}"));
    }
    Ok(())
}

// Move the normalized field into its envelope. json! serializes even
// existing Values again, duplicating all the keyframes in a baked clip.
pub(super) fn field_value(field: &str, value: Value) -> Value {
    Value::Object(Map::from_iter([(field.to_owned(), value)]))
}

fn edit(
    state: Object,
    mut command: Object,
    retained_panorama: bool,
    visibility: render_visibility::Flags,
    catalog: &Catalog,
) -> Result<Value> {
    if matches!(command.get("op").and_then(Value::as_str),Some("animationPatch"|"environmentPatch")) {
        if command.len()!=2 { return Err("补丁包含未知属性".into()); }
        let patch=command.shift_remove("patch").ok_or("缺少补丁")?;
        let mut state=state;
        if command["op"] == "animationPatch" {
            let clip = state.shift_remove("animation").ok_or("请先创建动画")?;
            let previous = deformation_count(&clip);
            let clip = scene_patch::animation(clip, patch)?;
            check_deformation_count(&clip, previous)?;
            return Ok(field_value("animation", normalize("animation", clip, catalog)?));
        }
        let mut lighting = state.shift_remove("renderLighting").ok_or("缺少环境设置")?;
        scene_patch::merge(&mut lighting, patch)?;
        return Ok(json!({"renderLighting": render_lighting::check_settings(lighting, retained_panorama)?}));
    }
    let &(_, field, payload) = FIELDS
        .iter()
        .find(|(op, _, _)| command.get("op").and_then(Value::as_str) == Some(op))
        .ok_or("制作命令无效")?;
    if field == "renderBookmarks" {
        let previous = state.get(field).cloned().unwrap_or(Value::Null);
        return Ok(json!({(field): render_bookmarks::edit(previous, Value::Object(command))?}));
    }
    if command.keys().any(|key| key != "op" && key != payload) {
        return Err("不支持的属性".into());
    }
    let value = command.shift_remove(payload);
    if field == "renderVisibility" {
        let previous = state.get(field).map(flags).transpose()?.unwrap_or_default();
        let overrides =
            render_visibility::update(visibility, previous, flags(&value.unwrap_or_default())?)?;
        return Ok(json!({(field): (!overrides.is_empty()).then_some(overrides)}));
    }
    if value == Some(Value::Null) {
        if field == "renderCamera" {
            if let Some(Value::Object(mut preset)) = state
                .get("renderPreset")
                .filter(|preset| preset["framing"] == "saved")
                .cloned()
            {
                preset.insert("framing".into(), json!("auto"));
                return Ok(json!({(field): null, "renderPreset": preset}));
            }
        }
        return Ok(json!({(field): null}));
    }
    let value = value.unwrap_or_default();
    if field == "animation" {
        check_deformation_count(&value, state.get(field).map_or(0, deformation_count))?;
    }
    Ok(field_value(field, normalize(field, value, catalog)?))
}

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "camelCase")]
pub(super) enum Request {
    #[cfg(target_arch = "wasm32")]
    TrackPatch { tracks: Vec<Value>, patch: Value, retained: usize },
    Catalog,
    Curve { clip: Value, index: usize, count: u32, view: Option<[f64; 2]> },
    Curves { clip: Value, indices: Vec<usize>, count: u32, view: Option<[f64; 2]> },
    Sample { clip: Value, frame: f64 },
    Frames { clip: Value, frame: f64, step: f64, count:u32 },
    Edit {
        state: Object,
        command: Object,
        #[serde(default, rename = "retainedPanorama")]
        retained_panorama: bool,
        #[serde(default)]
        visibility: render_visibility::Flags,
    },
    Normalize {
        state: Object,
        #[serde(default)]
        restoring: bool,
        #[serde(default, rename = "validateOnly")]
        validate_only: bool,
    },
}

fn normalized_state(
    mut state: Object,
    catalog: &Catalog,
    restoring: bool,
    bookmarks: fn(&Value) -> Result<Value>,
    checked_panorama: Option<&str>,
) -> Result<Object> {
    let mut checked = Object::new();
    for (_, field, _) in FIELDS {
        if let Some(value) = state.shift_remove(field) {
            let normalized = match (field, checked_panorama) {
                ("renderBookmarks", _) => bookmarks(&value)?,
                ("renderLighting", Some(hash)) => checked_archive_lighting(value, hash)?,
                _ => normalize(field, value, catalog)?,
            };
            if !(restoring && field == "renderVisibility" && normalized.as_object().is_some_and(Map::is_empty)) {
                checked.insert(field.into(), normalized);
            }
        }
    }
    if checked.get("renderPreset").is_some_and(|preset| preset["framing"] == "saved")
        && !checked.contains_key("renderCamera")
    {
        return Err("工程渲染预设需要已保存的相机".into());
    }
    Ok(checked)
}

// Only the native archive reader may retain a checked RGBE panorama.
// Validate all other lighting values as usual, and pass the reference back
// unchanged so the native writer can verify both it and the staged bytes.
fn checked_archive_lighting(mut value: Value, hash: &str) -> Result<Value> {
    const BAD: &str = "工程包全景图引用不一致";
    if hash.len() != 64 || !hash.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f')) {
        return Err(BAD.into());
    }
    let reference = value.get_mut("world").and_then(Value::as_object_mut)
        .and_then(|world| world.remove("hdr"))
        .filter(|token| *token == json!({"rgbe": hash})).ok_or(BAD)?;
    let mut checked = render_lighting::check_settings(value, true)?;
    checked["world"]["hdr"] = reference;
    Ok(checked)
}

pub(super) fn normalize_archive(state: Object, catalog: &Catalog, panorama: Option<&str>) -> Result<Object> {
    if panorama.is_some() && !state.contains_key("renderLighting") {
        return Err("缺少工程包全景图设置".into());
    }
    normalized_state(state, catalog, true, render_bookmarks::checked_saved_bookmarks, panorama)
}

impl Request {
    pub(super) fn apply(self, catalog: &Catalog) -> Result<Value> {
        match self {
            #[cfg(target_arch = "wasm32")]
            Self::TrackPatch { tracks, patch, retained } => {
                let n = tracks.len();
                let clip = field_value("tracks", Value::Array(tracks));
                let mut edited = scene_patch::animation(clip, patch)?;
                if edited["tracks"].as_array().map(Vec::len) != Some(n) {
                    return Err("新增轨道需要校验完整动画".into());
                }
                crate::animation::checked_tracks(edited["tracks"].take(), retained)
            }
            Self::Curve { clip, index, count, view } => {
                let curves=crate::animation::Clip::read(clip)?.curves(&[index],count,view)?;
                Ok(json!(curves[0]))
            }
            Self::Curves { clip, indices, count, view } => {
                Ok(json!(crate::animation::Clip::read(clip)?.curves(&indices,count,view)?))
            }
            Self::Frames { clip, frame, step, count } => {
                let c=crate::animation::Clip::read(clip)?;
                if !(1..=128).contains(&count){return Err("动画采样批次无效".into());}
                Ok(Value::Array((0..count).map(|i|c.sample(frame+step*f64::from(i))).collect()))
            }
            Self::Sample { clip, frame } => Ok(crate::animation::Clip::read(clip)?.sample(frame)),
            Self::Catalog => Ok(json!(FIELDS)),
            Self::Edit {
                state,
                command,
                visibility,
                retained_panorama,
            } => edit(state, command, retained_panorama, visibility, catalog),
            Self::Normalize { state, restoring, validate_only } => {
                let checked = normalized_state(
                    state, catalog, restoring, render_bookmarks::checked_bookmarks, None,
                )?;
                // Validation has the same failure conditions as normalization.
                // Avoid serializing a full clip and panorama back across WASM.
                Ok(Value::Object(if validate_only { Object::new() } else { checked }))
            }
        }
    }
}
