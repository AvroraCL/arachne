//! Select Blender object visibility changes for still and interactive renders.

use indexmap::IndexMap;
use std::collections::HashSet;

pub(crate) type Flags = IndexMap<String, bool>;

pub(crate) fn render(
    types: &IndexMap<String, String>,
    mut report: Flags,
    hidden: Vec<String>,
) -> Result<(Flags, Flags), String> {
    let mut changes = IndexMap::new();
    for (name, &visible) in &report {
        if types.get(name).map(String::as_str) != Some("MESH") {
            return Err(format!("当前场景找不到需要调整渲染显隐的物体：{name}"));
        }
        changes.insert(name.clone(), !visible);
    }
    for name in hidden {
        if !types.contains_key(&name) {
            return Err(format!("当前场景找不到需要隐藏的物体：{name}"));
        }
        if let Some(visible) = report.get_mut(&name) {
            *visible = false;
        }
        changes.insert(name, true);
    }
    Ok((changes, report))
}

pub(crate) fn viewport(
    base_hidden: Flags,
    lights: &Flags,
    overrides: &Flags,
    hidden: &HashSet<String>,
) -> Flags {
    base_hidden
        .into_iter()
        .map(|(name, base)| {
            let hide = lights.get(&name).copied().unwrap_or_else(|| {
                !overrides.get(&name).copied().unwrap_or(!base) || hidden.contains(&name)
            });
            (name, hide)
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn viewport_and_still_visibility_follow_their_existing_precedence() {
        let flags = |value| serde_json::from_value(value).unwrap();
        let overrides = flags(json!({"底板":true,"镜片":true}));
        let hidden = vec!["镜片".to_owned(), "灯".to_owned()];
        let changes = viewport(
            flags(json!({"底板":true,"镜片":false,"灯":false})),
            &flags(json!({"灯":false,"新增灯":true})),
            &overrides,
            &hidden.iter().cloned().collect(),
        );
        assert_eq!(changes, flags(json!({"底板":false,"镜片":true,"灯":false})));
        let types =
            serde_json::from_value(json!({"底板":"MESH","镜片":"MESH","灯":"LIGHT"})).unwrap();
        let (changes, report) = render(&types, overrides, hidden).unwrap();
        assert_eq!(changes, flags(json!({"底板":false,"镜片":true,"灯":true})));
        assert_eq!(report, flags(json!({"底板":true,"镜片":false})));
    }
}
