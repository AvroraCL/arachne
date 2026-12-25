//! One catalog for the settings editor and both native and WebAssembly validators.
use serde_json::{Map, Value};
use std::{collections::HashSet, sync::OnceLock};

pub(super) fn catalog() -> &'static Value {
    static DATA: OnceLock<Value> = OnceLock::new();
    DATA.get_or_init(|| {
        serde_json::from_str(include_str!("studio-options.json")).expect("studio options")
    })
}
pub(super) fn commands() -> &'static Value {
    static DATA: OnceLock<Value> = OnceLock::new();
    DATA.get_or_init(|| {
        serde_json::from_str(include_str!("studio-keys.json")).expect("studio shortcuts")
    })
}
fn allowed(field: &Value, v: &Value) -> bool {
    if let Some(opts) = field["choices"].as_array() {
        return opts.iter().any(|o| o[0] == *v);
    }
    if let Some(range) = field["range"].as_array() {
        return super::in_range(
            v,
            range[0].as_f64().unwrap(),
            range[1].as_f64().unwrap(),
            range.len() == 2,
        );
    }
    match field["kind"].as_str() {
        Some("color") => v.as_str().is_some_and(|s| {
            s.len() == 7 && s.starts_with('#') && s[1..].bytes().all(|b| b.is_ascii_hexdigit())
        }),
        Some("folder") => v.as_str().is_some_and(|s| {
            s.chars().count() <= 64
                && s.chars()
                    .all(|c| c.is_alphanumeric() || c == '_' || c == '-')
        }),
        Some("path") => v.as_str().is_some_and(|s| {
            s.len() <= 4096
                && s.chars().count() <= 1024
                && !s.chars().any(char::is_control)
                && (s.is_empty()
                    || s.starts_with('/')
                    || (s.as_bytes().first().is_some_and(u8::is_ascii_alphabetic)
                        && matches!(s.as_bytes().get(1..3), Some(b":/" | b":\\"))))
        }),
        _ => v.is_boolean(),
    }
}
fn chord(s: &str) -> bool {
    let mut rest = s;
    for modifier in ["Mod+", "Ctrl+", "Alt+", "Shift+"] {
        if let Some(tail) = rest.strip_prefix(modifier) {
            rest = tail;
        }
    }
    (rest.len() == 1
        && (rest.as_bytes()[0].is_ascii_uppercase()
            || rest.as_bytes()[0].is_ascii_digit()
            || ",./[]-=;".contains(rest)))
        || matches!(
            rest,
            "Space"
                | "Tab"
                | "Home"
                | "End"
                | "PageUp"
                | "PageDown"
                | "Delete"
                | "Backspace"
                | "ArrowLeft"
                | "ArrowRight"
                | "ArrowUp"
                | "ArrowDown"
        )
        || rest.strip_prefix('F').is_some_and(|n| {
            n.parse::<u8>()
                .is_ok_and(|i| (1..=24).contains(&i) && i.to_string() == n)
        })
}
pub(super) fn validate(p: &mut Value) -> Result<(), String> {
    let input = p["studio"].as_object().ok_or("偏好设置无效")?;
    let mut values = Map::new();
    for group in catalog().as_array().unwrap() {
        for field in group["fields"].as_array().unwrap() {
            let id = field["id"].as_str().unwrap();
            let v = input.get(id).unwrap_or(&field["value"]);
            if !allowed(field, v) {
                return Err(format!("请检查 {} 的值", field["zh"]));
            }
            values.insert(id.to_owned(), v.clone());
        }
    }
    if input.keys().any(|k| !values.contains_key(k)) {
        return Err("未知偏好设置".into());
    }
    // An old profile with a deliberate fixed limit must not silently switch modes.
    if !input.contains_key("budgetMode")
        && (values["gpuMiB"] != 256 || values["ramMiB"] != 48 || values["threads"] != 0)
    {
        values.insert("budgetMode".into(), Value::from("fixed"));
    }
    p["studio"] = Value::Object(values);
    let conflicts = key_conflicts(p)?;
    if let Some(first) = conflicts.as_array().and_then(|list| list.first()) {
        return Err(format!(
            "快捷键重复 {}（{}、{}）",
            first["key"].as_str().unwrap(),
            first["labels"][0],
            first["labels"][1]
        ));
    }
    Ok(())
}

// Use exactly the same rules when editing, importing or saving a profile.
// Commands from disjoint workspaces may share a chord.
pub(super) fn key_conflicts(p: &Value) -> Result<Value, String> {
    let mut conflicts = Vec::new();
    let overrides = p["keymap"].as_object().ok_or("快捷键配置无效")?;
    let mut seen: std::collections::HashMap<String, Vec<(&str, String, &Value)>> =
        Default::default();
    let mut known = HashSet::new();
    for entry in commands().as_array().unwrap() {
        let scope = entry[0].as_str().unwrap();
        let name = entry[1].as_str().unwrap();
        let id = format!("{scope}.{name}");
        let key = overrides
            .get(&id)
            .unwrap_or_else(|| p["bindings"].get(name).unwrap_or(&entry[4]))
            .as_str()
            .ok_or("无效按键")?;
        if !chord(key) {
            return Err(format!("快捷键无效 {key}"));
        }
        let normalized = key.replace("Ctrl+", "Mod+");
        let prior = seen.entry(normalized).or_default();
        for (other_scope, other_id, label) in prior.iter() {
            if *other_scope != scope && *other_scope != "global" && scope != "global" {
                continue;
            }
            // Preserve the legacy Q binding only against the default favorites action.
            if other_id == "global.favorites"
                && matches!(name, "brush" | "hand" | "eraser")
                && key == "Q"
                && !overrides.contains_key(&id)
                && !overrides.contains_key(other_id)
            {
                continue;
            }
            conflicts.push(serde_json::json!({
                "key":key, "ids":[other_id,id], "labels":[label,entry[2]]
            }));
        }
        prior.push((scope, id.clone(), &entry[2]));
        known.insert(id);
    }
    if overrides.keys().any(|id| !known.contains(id)) {
        return Err("未知快捷键命令".into());
    }
    Ok(Value::Array(conflicts))
}
