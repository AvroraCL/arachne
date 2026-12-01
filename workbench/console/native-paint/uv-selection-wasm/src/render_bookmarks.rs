//! Edit saved camera bookmarks and validate the project camera.
use super::{render_camera::check_optics, render_lighting, render_options::camera};
use serde::Deserialize;
use serde_json::{json, Map, Value};
use std::collections::HashSet;

pub(super) const LIMIT: usize = 24;
type Result<T> = std::result::Result<T, String>;
const ATTRIBUTES: &str = "不支持的属性";

fn fields<'a>(value: &'a Value, allowed: &[&str]) -> Result<&'a Map<String, Value>> {
    value
        .as_object()
        .filter(|fields| fields.keys().all(|key| allowed.contains(&key.as_str())))
        .ok_or_else(|| ATTRIBUTES.into())
}

pub(super) fn checked_camera(value: &Value) -> Result<Value> {
    fields(
        value,
        &["projection", "eye", "target", "up", "fov", "orthoHeight"],
    )?;
    camera(Some(value))
}

fn whitespace(code: u16) -> bool {
    matches!(code, 0x09..=0x0d | 0x20 | 0xa0 | 0x1680 | 0x2000..=0x200a |
        0x2028 | 0x2029 | 0x202f | 0x205f | 0x3000 | 0xfeff)
}

fn checked_name_units(codes: &[u16]) -> Result<&[u16]> {
    const NAME: &str = "请输入有效的镜头名称";
    let start = codes.iter().position(|&c| !whitespace(c)).ok_or(NAME)?;
    let end = codes.iter().rposition(|&c| !whitespace(c)).unwrap() + 1;
    let name = &codes[start..end];
    if name.len() > 80 || name.iter().any(|&c| matches!(c, 0..=0x1f | 0x7f)) {
        return Err(NAME.into());
    }
    Ok(name)
}

pub(super) fn checked_bookmarks(entries: &Value) -> Result<Value> {
    checked_bookmarks_with(entries, |value| {
        // Live commands carry JavaScript UTF-16 units, including isolated surrogates.
        let codes: Vec<u16> = Deserialize::deserialize(value).map_err(|_| "请输入有效的镜头名称")?;
        Ok(json!(checked_name_units(&codes)?))
    })
}

pub(super) fn checked_saved_bookmarks(entries: &Value) -> Result<Value> {
    checked_bookmarks_with(entries, |value| {
        // Archive JSON was already checked for well-formed Unicode on admission.
        let text = value.as_str().ok_or("请输入有效的镜头名称")?;
        let codes: Vec<_> = text.encode_utf16().collect();
        let name = String::from_utf16(checked_name_units(&codes)?)
            .map_err(|_| "请输入有效的镜头名称")?;
        Ok(json!(name))
    })
}

fn checked_bookmarks_with(entries: &Value, name: impl Fn(&Value) -> Result<Value>) -> Result<Value> {
    let entries = entries
        .as_array()
        .filter(|entries| entries.len() <= LIMIT)
        .ok_or_else(|| format!("工程最多保存 {LIMIT} 个相机书签"))?;
    let mut ids = HashSet::new();
    let validated = entries.iter().map(|entry| {
        fields(entry, &["id", "name", "camera", "lighting", "optics"])?;
        let id = entry["id"].as_str().filter(|id| (1..=80).contains(&id.len()) &&
            id.bytes().all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_')))
            .filter(|id| ids.insert(*id)).ok_or("相机书签编号无效")?;
        let mut bookmark = json!({"id":id,"name":name(&entry["name"])?,"camera":checked_camera(&entry["camera"])?});
        if let Some(lighting) = entry.get("lighting").filter(|value| !value.is_null()) {
            bookmark["lighting"] = render_lighting::check(lighting.clone())?;
        }
        if let Some(optics) = entry.get("optics").filter(|value| !value.is_null()) {
            bookmark["optics"] = if optics == "source" { optics.clone() } else {
                check_optics(optics, optics.as_object().map_or(0, Map::len))?
            };
        }
        Ok::<_, String>(bookmark)
    }).collect::<Result<Vec<_>>>()?;
    Ok(json!(validated))
}

pub(super) fn edit(mut entries: Value, command: Value) -> Result<Value> {
    fields(&command, &["op", "action", "id", "patch"])?;
    if entries.is_null() {
        entries = json!([]);
    }
    let list = entries
        .as_array_mut()
        .ok_or_else(|| format!("工程最多保存 {LIMIT} 个相机书签"))?;
    let id = &command["id"];
    let patch = || fields(&command["patch"], &["name", "camera", "lighting", "optics"]);
    if command["action"] == "add" {
        let mut record = Map::from_iter([("id".into(), id.clone())]);
        record.extend(patch()?.clone());
        list.push(Value::Object(record));
    } else {
        let index = list
            .iter()
            .position(|entry| &entry["id"] == id)
            .ok_or("相机书签不存在")?;
        match command["action"].as_str() {
            Some("update") => list[index]
                .as_object_mut()
                .ok_or(ATTRIBUTES)?
                .extend(patch()?.clone()),
            Some("remove") => {
                list.remove(index);
            }
            _ => return Err("相机书签操作无效".into()),
        }
    }
    if list.is_empty() {
        Ok(Value::Null)
    } else {
        checked_bookmarks(&entries)
    }
}

pub(super) fn same_camera(a: &Value, b: &Value) -> bool {
    let close = |a: &Value, b: &Value| {
        a.as_f64()
            .zip(b.as_f64())
            .is_some_and(|(a, b)| (a - b).abs() <= 1e-6 * 1.0_f64.max(a.abs()).max(b.abs()))
    };
    a["projection"] == b["projection"]
        && ["eye", "target", "up"].into_iter().all(|key| {
            a[key]
                .as_array()
                .zip(b[key].as_array())
                .is_some_and(|(a, b)| {
                    a.len() == 3 && b.len() == 3 && a.iter().zip(b).all(|(a, b)| close(a, b))
                })
        })
        && ["fov", "orthoHeight"]
            .into_iter()
            .all(|key| close(&a[key], &b[key]))
}

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "camelCase")]
pub(super) enum Request {
    Camera {
        value: Value,
    },
    Check {
        entries: Value,
    },
    Edit {
        #[serde(default)]
        entries: Value,
        command: Value,
    },
    SameCamera {
        a: Value,
        b: Value,
    },
}

impl Request {
    pub(super) fn apply(self) -> Result<Value> {
        match self {
            Self::Camera { value } => checked_camera(&value),
            Self::Check { entries } => checked_bookmarks(&entries),
            Self::Edit { entries, command } => edit(entries, command),
            Self::SameCamera { a, b } => Ok(json!(same_camera(&a, &b))),
        }
    }
}
