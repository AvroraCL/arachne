//! Authorize one contiguous, add-only SVG subtree. Heavy geometry and mask
//! samples stay with the caller and use the normal drawing validators.
use crate::layer_batch::identifier;
use serde::Deserialize;
use serde_json::{json, Value};
use std::collections::HashSet;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Layer {
    pub id: String,
    parent_id: Option<String>,
    index: Option<usize>,
    kind: String,
}

pub(super) fn plan(
    existing: Vec<String>,
    layers: Vec<Layer>,
    masks: Vec<String>,
) -> Result<Value, &'static str> {
    let first = layers.first().ok_or("SVG 没有可导入的图层")?;
    #[cfg(target_arch = "wasm32")]
    let limit = crate::capacity::workbench_limit(7, 0);
    #[cfg(not(target_arch = "wasm32"))]
    let limit = crate::capacity::current(7);
    if existing.len() + layers.len() > limit || masks.len() > layers.len() {
        return Err("SVG 图层超出当前画板容量，请拆分文件");
    }
    let parent = first.parent_id.as_deref();
    let mut used: HashSet<&str> = existing.iter().map(String::as_str).collect();
    if parent.is_some_and(|id| !used.contains(id)) {
        return Err("SVG 目标图层组不存在");
    }
    let mut groups = HashSet::new();
    let mut parents = HashSet::new();
    for (offset, layer) in layers.iter().enumerate() {
        if !identifier(&layer.id) || !used.insert(&layer.id) {
            return Err("SVG 图层编号无效或重复");
        }
        if layer.index != first.index.map(|i| i.saturating_add(offset)) {
            return Err("SVG 图层须连续插入");
        }
        if layer.parent_id.as_deref() != parent {
            let id = layer
                .parent_id
                .as_deref()
                .filter(|id| groups.contains(id))
                .ok_or("SVG 子图层必须归属当前导入的图层组")?;
            parents.insert(id);
        }
        match layer.kind.as_str() {
            "group" => {
                groups.insert(layer.id.as_str());
            }
            "shape" | "text" | "image" => {}
            _ => return Err("SVG 只能导入路径、文字、内嵌 PNG 和图层组"),
        }
    }
    if groups.len() != parents.len() {
        return Err("SVG 图层组没有可见路径");
    }
    for id in masks {
        if !groups.remove(id.as_str()) {
            return Err("SVG 裁剪只能应用一次且必须属于新建组");
        }
    }
    Ok(json!({"index":first.index.unwrap_or(existing.len()), "parentId":parent}))
}
