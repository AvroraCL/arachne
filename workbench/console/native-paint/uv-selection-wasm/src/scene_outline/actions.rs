//! Plan object names and menu actions without changing the live scene.
use super::Id;
use crate::document_command::is_editor_space;
use serde::Deserialize;
use serde_json::{json, Map, Value};
use std::collections::{HashMap, HashSet};

const INVALID_NAME: &str = "物体名称无效";

fn valid_name(name: &str) -> bool {
    !name.is_empty()
        && name.trim_matches(is_editor_space) == name
        && name.encode_utf16().count() <= 200
        && !name.chars().any(|ch| ch <= '\u{1f}' || ch == '\u{7f}')
}

pub(super) fn validate_names(names: &Value) -> Result<(), &'static str> {
    let names = names.as_object().ok_or(INVALID_NAME)?;
    if names.len() > 10_000
        || names.iter().any(|(source, name)| {
            !valid_name(source)
                || matches!(source.as_str(), "__proto__" | "constructor" | "prototype")
                || !name.as_str().is_some_and(valid_name)
        })
    {
        return Err(INVALID_NAME);
    }
    Ok(())
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct NamedItem {
    id: Id,
    label: String,
    source_name: Option<String>,
}

fn expand_template(mut template: &str, label: &str, number: &str) -> String {
    let mut name = String::new();
    while let Some(index) = template.find('{') {
        name.push_str(&template[..index]);
        template = &template[index..];
        if let Some(rest) = template.strip_prefix("{name}") {
            name.push_str(label);
            template = rest;
        } else if let Some(rest) = template.strip_prefix("{n}") {
            name.push_str(number);
            template = rest;
        } else {
            name.push('{');
            template = &template[1..];
        }
    }
    name.push_str(template);
    name
}

pub(super) fn renamed(
    items: Vec<NamedItem>,
    selected: HashSet<Id>,
    template: Value,
) -> Result<Value, &'static str> {
    let template = template
        .as_str()
        .filter(|text| !text.trim_matches(is_editor_space).is_empty())
        .ok_or("请输入名称")?;
    let mut used: HashSet<_> = items
        .iter()
        .filter(|item| !selected.contains(&item.id))
        .map(|item| item.label.clone())
        .collect();
    let mut suffixes = HashMap::new();
    let mut names = Map::new();
    for (index, item) in items
        .into_iter()
        .filter(|item| selected.contains(&item.id))
        .enumerate()
    {
        let base = expand_template(template, &item.label, &(index + 1).to_string());
        let base = base.trim_matches(is_editor_space);
        if !valid_name(base) {
            return Err("名称应为 1–200 个字符");
        }
        let mut name = base.to_owned();
        if used.contains(&name) {
            let suffix = suffixes.entry(base.to_owned()).or_insert(1usize);
            while used.contains(&name) {
                name = format!("{base}.{suffix:03}");
                *suffix += 1;
            }
        }
        used.insert(name.clone());
        let source = item
            .source_name
            .filter(|source| !source.is_empty())
            .unwrap_or(item.label);
        names.insert(source, json!(name));
    }
    let names = Value::Object(names);
    validate_names(&names)?;
    Ok(names)
}

#[derive(Deserialize)]
pub(super) struct ItemState {
    id: Id,
    label: String,
    #[serde(default)]
    visible: bool,
}

#[derive(Deserialize)]
pub(super) struct RenderFlags {
    source: Option<HashMap<String, bool>>,
    overrides: Option<HashMap<String, bool>>,
}

impl RenderFlags {
    fn visible(&self, name: &str) -> Option<bool> {
        let default = self.source.as_ref()?.get(name)?;
        Some(
            self.overrides
                .as_ref()
                .and_then(|flags| flags.get(name))
                .copied()
                .unwrap_or(*default),
        )
    }
}

pub(super) fn context(
    items: &[ItemState],
    mut selected: Vec<Id>,
    target: Option<Id>,
    outline: bool,
    render: &RenderFlags,
) -> Value {
    let lookup: HashMap<_, _> = items.iter().map(|item| (&item.id, item)).collect();
    let mut activate = false;
    if let Some(target) = target {
        if !selected.contains(&target) {
            activate = !outline && lookup.get(&target).is_some_and(|item| item.visible);
            selected = vec![target];
        }
    }
    let (mut visible, mut hidden) = (Vec::new(), Vec::new());
    let (mut can_exclude, mut can_include) = (false, false);
    for id in &selected {
        let item = lookup.get(id);
        if item.is_some_and(|item| item.visible) {
            visible.push(id);
        } else {
            hidden.push(id);
        }
        match item.and_then(|item| render.visible(&item.label)) {
            Some(true) => can_exclude = true,
            Some(false) => can_include = true,
            None => {}
        }
    }
    json!({"ids":selected,"activate":activate,"visible":visible,"hidden":hidden,
           "canExclude":can_exclude,"canInclude":can_include})
}

pub(super) fn render_patch(
    items: Vec<ItemState>,
    selected: HashSet<Id>,
    visible: bool,
    render: &RenderFlags,
) -> Value {
    let patch = items
        .into_iter()
        .filter(|item| {
            selected.contains(&item.id)
                && render
                    .visible(&item.label)
                    .is_some_and(|state| state != visible)
        })
        .map(|item| (item.label, json!(visible)))
        .collect::<Map<_, _>>();
    Value::Object(patch)
}
