//! Edit and validate the saved scene cursor and render settings as one project state.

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
pub(super) const FIELDS: [(&str, &str, &str); 9] = [
    ("sceneCursor", "sceneCursor", "position"),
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
    const OUTPUT: [&str; 11] = [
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
        "renderVisibility" => Ok(json!(render_visibility::checked(flags(&value)?)?)),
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

fn edit(
    state: Object,
    mut command: Object,
    visibility: render_visibility::Flags,
    catalog: &Catalog,
) -> Result<Value> {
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
    Ok(json!({(field): normalize(field, value.unwrap_or_default(), catalog)?}))
}

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "camelCase")]
pub(super) enum Request {
    Catalog,
    Edit {
        state: Object,
        command: Object,
        #[serde(default)]
        visibility: render_visibility::Flags,
    },
    Normalize {
        state: Object,
        #[serde(default)]
        restoring: bool,
    },
}

fn normalized_state(
    mut state: Object,
    catalog: &Catalog,
    restoring: bool,
    bookmarks: fn(&Value) -> Result<Value>,
) -> Result<Object> {
    let mut checked = Object::new();
    for (_, field, _) in FIELDS {
        if let Some(value) = state.shift_remove(field) {
            let normalized = if field == "renderBookmarks" {
                bookmarks(&value)?
            } else {
                normalize(field, value, catalog)?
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

pub(super) fn normalize_archive(state: Object, catalog: &Catalog) -> Result<Object> {
    normalized_state(state, catalog, true, render_bookmarks::checked_saved_bookmarks)
}

impl Request {
    pub(super) fn apply(self, catalog: &Catalog) -> Result<Value> {
        match self {
            Self::Catalog => Ok(json!(FIELDS)),
            Self::Edit {
                state,
                command,
                visibility,
            } => edit(state, command, visibility, catalog),
            Self::Normalize { state, restoring } => Ok(Value::Object(normalized_state(
                state, catalog, restoring, render_bookmarks::checked_bookmarks,
            )?)),
        }
    }
}
