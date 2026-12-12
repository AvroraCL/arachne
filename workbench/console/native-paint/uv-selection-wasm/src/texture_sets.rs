//! Admission and initialization for slot-local material edits.
use serde::Deserialize;
use serde_json::{json, Map, Value};
use std::collections::HashSet;

const ATTRIBUTES: &str = "不支持的属性";
const EDIT: &str = "纹理集命令无效";
const UNKNOWN: &str = "找不到指定的纹理集";
const SLOT: &str = "该材质槽没有可绘制的原 UV";
const MAPS: &str = "该槽的原材质贴图未准备好";
type Result<T> = std::result::Result<T, &'static str>;

#[derive(Deserialize)]
#[serde(
    tag = "action",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
enum Request {
    Edit {
        primary: String,
        command: Value,
    },
    Open {
        primary: String,
        glb: bool,
        name: Value,
        existing: HashSet<String>,
    },
    SeedCandidates {
        primary: String,
        existing: HashSet<String>,
        commands: Vec<Value>,
    },
    SeedSlots {
        candidates: Vec<String>,
        slots: Map<String, Value>,
        marks: HashSet<String>,
    },
    Initialize {
        glb: bool,
        slot: Option<Value>,
        existing: bool,
        adding_layer: bool,
        #[serde(default)]
        overrides: Value,
        seed: Option<Value>,
        #[serde(default)]
        existing_assets: Map<String, Value>,
    },
    Stored {
        primary: Option<String>,
        sets: Option<Vec<StoredSet>>,
    },
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct StoredSet {
    pub(super) name: String,
    pub(super) keys: Option<Vec<String>>,
    pub(super) layers_array: bool,
}

fn allowed(keys: &Value, fields: &[&str]) -> bool {
    keys.as_array().is_some_and(|keys| {
        keys.iter()
            .all(|key| key.as_str().is_some_and(|key| fields.contains(&key)))
    })
}

fn permitted_name(name: &Value) -> Option<&str> {
    name.as_str()
        .filter(|name| !matches!(*name, "__proto__" | "constructor" | "prototype"))
}

pub(super) fn edit(primary: &str, command: &Value) -> Result<Value> {
    if !allowed(&command["keys"], &["op", "name", "edit"]) {
        return Err(ATTRIBUTES);
    }
    let name = permitted_name(&command["name"]).ok_or(EDIT)?;
    match command["editOp"].as_str() {
        Some("add") if command["kind"] != "fill" => return Err("纹理集面板支持新建填充层"),
        Some("update")
            if !allowed(
                &command["patchKeys"],
                &[
                    "name", "channels", "values", "maskEnabled", "maskBase", "visible",
                    "documentMaps", "blend", "opacity", "channelBlend", "channelOpacity",
                ],
            ) =>
        {
            return Err(ATTRIBUTES)
        }
        Some("stroke") if command["target"] != "mask" || command["uv"] != true => {
            return Err("请选择纹理集的 UV 蒙版")
        }
        Some("add" | "update" | "stroke" | "remove" | "shader" | "base") => {}
        _ => return Err(EDIT),
    }
    Ok(json!(name == primary))
}

fn seed_candidates<'a>(
    primary: &str,
    existing: &HashSet<String>,
    commands: &'a [Value],
) -> Vec<&'a str> {
    let mut seen = HashSet::new();
    commands
        .iter()
        .filter(|command| command["op"] == "textureSet" && command["editOp"] == "add")
        .filter_map(|command| command["name"].as_str())
        .filter(|&name| name != primary && !existing.contains(name) && seen.insert(name))
        .collect()
}

fn initialize(
    slot: Option<Value>,
    glb: bool,
    existing: bool,
    adding_layer: bool,
    overrides: &Value,
    seed: Option<Value>,
    existing_assets: &Map<String, Value>,
) -> Result<Value> {
    let slot = slot.filter(|_| glb).ok_or(SLOT)?;
    if existing {
        return Ok(Value::Null);
    }
    if !adding_layer {
        return Err("请先新建纹理集图层");
    }
    if overrides.get("mark").is_some_and(|mark| !mark.is_null()) {
        return Err("此槽已有投影标记，请先合并标记或将它选为主涂装材质");
    }
    let mut base = slot["base"].as_object().cloned().ok_or(SLOT)?;
    for key in ["color", "metallic", "roughness"] {
        if let Some(value) = overrides.get(key) {
            base.insert(key.to_owned(), value.clone());
        }
    }
    let mut layers = Vec::new();
    let mut assets = Map::new();
    if slot["textured"] == true {
        let seed = seed.as_ref().ok_or(MAPS)?;
        let entries = seed["assets"]
            .as_object()
            .filter(|entries| !entries.is_empty())
            .ok_or(MAPS)?;
        for entry in entries.values() {
            let id = entry["id"].as_str().ok_or(MAPS)?;
            let registered = match existing_assets.get(id) {
                Some(previous) if previous.is_object() => {
                    let mut updated = previous.clone();
                    updated["width"] = entry["width"].clone();
                    updated["height"] = entry["height"].clone();
                    updated
                }
                _ => entry.clone(),
            };
            assets.insert(id.to_owned(), registered);
        }
        let mut layer = seed["layer"].as_object().cloned().ok_or(MAPS)?;
        layer.insert("values".into(), json!(base));
        layers.push(layer);
    }
    Ok(json!({"base":base,"layers":layers,"assets":assets}))
}

pub(super) fn validate_stored(primary: Option<&str>, sets: Option<Vec<StoredSet>>) -> Result<Value> {
    let mut names = Vec::new();
    for set in sets.ok_or("纹理集数据无效")? {
        if set.name.is_empty()
            || matches!(set.name.as_str(), "__proto__" | "constructor" | "prototype")
            || primary == Some(set.name.as_str())
        {
            return Err("纹理集材质名称无效");
        }
        if !set.keys.is_some_and(|keys| {
            keys.iter()
                .all(|key| matches!(key.as_str(), "base" | "layers" | "materialGraph"))
        }) {
            return Err(ATTRIBUTES);
        }
        if !set.layers_array {
            return Err("纹理集图层列表无效");
        }
        names.push(set.name);
    }
    Ok(json!(names))
}

fn plan(request: Request) -> Result<Value> {
    match request {
        Request::Edit { primary, command } => edit(&primary, &command),
        Request::Open {
            primary,
            glb,
            name,
            existing,
        } => {
            let name = name.as_str().ok_or(UNKNOWN)?;
            if name == primary {
                Ok(json!(true))
            } else if glb && existing.contains(name) {
                Ok(json!(false))
            } else {
                Err(UNKNOWN)
            }
        }
        Request::SeedCandidates {
            primary,
            existing,
            commands,
        } => Ok(json!(seed_candidates(&primary, &existing, &commands))),
        Request::SeedSlots {
            candidates,
            slots,
            marks,
        } => Ok(json!(candidates
            .into_iter()
            .filter(|name| {
                !marks.contains(name)
                    && slots.get(name).is_some_and(|slot| slot["textured"] == true)
            })
            .collect::<Vec<_>>())),
        Request::Initialize {
            glb,
            slot,
            existing,
            adding_layer,
            overrides,
            seed,
            existing_assets,
        } => initialize(
            slot,
            glb,
            existing,
            adding_layer,
            &overrides,
            seed,
            &existing_assets,
        ),
        Request::Stored { primary, sets } => validate_stored(primary.as_deref(), sets),
    }
}

pub(super) fn process(bytes: &[u8]) -> Value {
    serde_json::from_slice(bytes)
        .map_err(|_| EDIT)
        .and_then(plan)
        .unwrap_or_else(|error| json!({"error":error}))
}
