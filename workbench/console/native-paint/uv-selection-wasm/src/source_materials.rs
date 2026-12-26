//! Validate and edit project overrides for the model's original materials.

use super::vector_geometry::{length, vector};
use serde::Deserialize;
use serde_json::{Map, Value};
#[cfg(target_arch = "wasm32")]
use serde_json::json;

type Object = Map<String, Value>;
type Result<T> = std::result::Result<T, &'static str>;
const ATTRIBUTES: &str = "不支持的属性";
const MATERIAL: &str = "无法编辑该模型材质";
const FACTORS: &str = "模型材质参数无效";
#[cfg(target_arch = "wasm32")]
const CHANNELS: [&str; 4] = ["color", "metallic", "roughness", "transmission"];

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Registered {
    pub(crate) materials: Vec<String>,
    // An unnamed glTF material can carry the transmission extension.
    pub(crate) transmission_materials: Vec<Option<String>>,
}

fn fields<'a>(value: Option<&'a Value>, names: &[&str]) -> Result<&'a Object> {
    value
        .and_then(Value::as_object)
        .filter(|object| object.keys().all(|name| names.contains(&name.as_str())))
        .ok_or(ATTRIBUTES)
}

fn ranged(value: &Value, low: f64, high: f64) -> bool {
    value
        .as_f64()
        .is_some_and(|number| (low..=high).contains(&number))
}

pub(super) fn check_projector(projector: Option<&Value>) -> Result<()> {
    const INVALID: &str = "三维投影变换无效";
    let fields = fields(
        projector,
        &["center", "normal", "up", "size", "depth", "rotation", "frontDepth", "maxAngle", "occlusion"],
    )?;
    let value = |name| fields.get(name).unwrap_or(&Value::Null);
    let normal = vector(value("normal"), 2.0).ok_or(INVALID)?;
    let up = vector(value("up"), 2.0).ok_or(INVALID)?;
    let (normal_length, up_length) = (length(normal), length(up));
    let dot = normal.into_iter().zip(up).map(|(a, b)| a * b).sum::<f64>();
    if vector(value("center"), 1000.0).is_none()
        || normal_length <= 0.1
        || up_length <= 0.1
        || (dot / (normal_length * up_length)).abs() > 0.999
        || !ranged(value("size"), 0.02, 40.0)
        || !ranged(value("depth"), 0.005, 15.0)
        || fields.get("frontDepth").is_some_and(|v| !ranged(v, 0.005, 15.0))
        || fields.get("maxAngle").is_some_and(|v| !ranged(v, 1.0, 90.0))
        || fields.get("occlusion").is_some_and(|v| !matches!(v.as_str(), Some("scene" | "volume")))
        || !ranged(value("rotation"), -36000.0, 36000.0)
    {
        return Err(INVALID);
    }
    Ok(())
}

fn sha256(value: Option<&Value>) -> bool {
    value.and_then(Value::as_str).is_some_and(|text| {
        text.len() == 64
            && text
                .bytes()
                .all(|c| c.is_ascii_hexdigit() && !c.is_ascii_uppercase())
    })
}

fn truthy(value: &Value) -> bool {
    !value.is_null()
        && value.as_bool() != Some(false)
        && value.as_f64() != Some(0.0)
        && value.as_str() != Some("")
}

fn check_factors(value: &Value, name: &str, registered: Option<&Registered>) -> Result<()> {
    let params = fields(
        Some(value),
        &["color", "metallic", "roughness", "transmission", "mark"],
    )?;
    if params.contains_key("transmission")
        && registered.is_some_and(|scene| {
            !scene
                .transmission_materials
                .iter()
                .any(|material| material.as_deref() == Some(name))
        })
    {
        return Err("该模型材质没有透射通道");
    }
    if let Some(mark) = params.get("mark") {
        if !truthy(mark) {
            return Err(FACTORS);
        }
        let mark = fields(
            Some(mark),
            &["image", "coverage", "projector", "surfaceBinding"],
        )?;
        if mark.get("surfaceBinding").and_then(Value::as_str).is_none()
            || !sha256(mark.get("image"))
            || !sha256(mark.get("coverage"))
        {
            return Err("投影标记素材无效");
        }
        check_projector(mark.get("projector"))?;
    }
    if params.is_empty()
        || params
            .iter()
            .any(|(channel, value)| match channel.as_str() {
                "mark" => false,
                "color" => !value.as_str().is_some_and(|text| {
                    text.len() == 7
                        && text.starts_with('#')
                        && text[1..].bytes().all(|c| c.is_ascii_hexdigit())
                }),
                _ => !ranged(value, 0.0, 1.0),
            })
    {
        return Err(FACTORS);
    }
    Ok(())
}

fn editable(name: &str, target: Option<&str>, registered: Option<&Registered>) -> bool {
    !name.is_empty()
        && !matches!(name, "__proto__" | "constructor" | "prototype")
        && Some(name) != target
        && registered.is_none_or(|scene| scene.materials.iter().any(|material| material == name))
}

pub fn check_records(
    records: &Value,
    target: Option<&str>,
    registered: Option<&Registered>,
) -> Result<()> {
    for (name, value) in records.as_object().ok_or("模型材质记录无效")? {
        if !editable(name, target, registered) {
            return Err(MATERIAL);
        }
        check_factors(value, name, registered)?;
    }
    Ok(())
}

#[cfg(target_arch = "wasm32")]
fn edit_records(
    mut records: Object,
    target: &str,
    scene: &Registered,
    name: &Value,
    patch: Option<&Value>,
) -> Result<Object> {
    let name = name
        .as_str()
        .filter(|name| editable(name, Some(target), Some(scene)))
        .ok_or(MATERIAL)?;
    if patch == Some(&Value::Null) {
        records.shift_remove(name);
        return Ok(records);
    }
    let mut factors = records
        .get(name)
        .and_then(Value::as_object)
        .cloned()
        .unwrap_or_default();
    let removes_mark = patch.and_then(|value| value.get("mark")) == Some(&Value::Null);
    if removes_mark {
        fields(patch, &["mark"])?;
        if !factors.get("mark").is_some_and(truthy) {
            return Err("该材质没有投影标记");
        }
        factors.shift_remove("mark");
    } else {
        let patch = fields(patch, &CHANNELS)?;
        if patch.is_empty() {
            return Err(FACTORS);
        }
        for (channel, value) in patch {
            if value.is_null() {
                factors.shift_remove(channel);
            } else {
                factors.insert(channel.clone(), value.clone());
            }
        }
    }
    if factors.is_empty() {
        records.shift_remove(name);
    } else {
        let factors = Value::Object(factors);
        if !removes_mark {
            check_factors(&factors, name, Some(scene))?;
        }
        records.insert(name.to_owned(), factors);
    }
    Ok(records)
}

#[cfg(target_arch = "wasm32")]
#[derive(Deserialize)]
#[serde(tag = "operation", rename_all = "camelCase")]
enum Request {
    Check {
        records: Value,
        target: Option<String>,
        registered: Option<Registered>,
    },
    Edit {
        records: Object,
        target: String,
        registered: Registered,
        command: Value,
    },
    Projector {
        projector: Option<Value>,
    },
}

#[cfg(target_arch = "wasm32")]
pub(super) fn process(payload: &[u8]) -> Result<Value> {
    match serde_json::from_slice::<Request>(payload).map_err(|_| ATTRIBUTES)? {
        Request::Check {
            records,
            target,
            registered,
        } => {
            check_records(&records, target.as_deref(), registered.as_ref())?;
            Ok(json!({}))
        }
        Request::Edit {
            records,
            target,
            registered,
            command,
        } => {
            let result = edit_records(
                records,
                &target,
                &registered,
                &command["name"],
                command.get("patch"),
            )?;
            Ok(json!({ "records": result }))
        }
        Request::Projector { projector } => {
            check_projector(projector.as_ref())?;
            Ok(json!({}))
        }
    }
}
