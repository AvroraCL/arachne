// Local node IDs also identify ports across instances. Group identity lives in
// the graph so undo, snapshots and portable projects need no side registry.
use super::{id, Request, GRAPH};
use indexmap::IndexMap;
use serde_json::{json, Value};
use std::collections::HashSet;

pub(super) fn synchronize(
    request: &Request,
    mut target: Value,
    source: &Value,
    group: &str,
) -> Result<Value, String> {
    if !id(group) || !group.starts_with("shared_") {
        return Err(GRAPH.into());
    }
    request.compile(source)?;
    let member = |n: &&Value| n["ui"]["group"] == group;
    let src: Vec<_> = source["nodes"]
        .as_array()
        .ok_or(GRAPH)?
        .iter()
        .filter(member)
        .collect();
    if src.is_empty()
        || src.iter().any(|n| {
            n["ui"]["frame"] == true
                || matches!(n["type"].as_str(), Some("output" | "stack" | "sourceStack"))
        })
    {
        return Err("请选择不含输出或图层合成的节点组".into());
    }
    let nodes = target["nodes"].as_array_mut().ok_or(GRAPH)?;
    let old: HashSet<_> = nodes
        .iter()
        .filter(member)
        .map(|n| n["id"].as_str().unwrap_or_default().to_owned())
        .collect();
    let ids: HashSet<_> = src.iter().filter_map(|n| n["id"].as_str()).collect();
    if nodes
        .iter()
        .any(|n| n["ui"]["group"] != group && ids.contains(n["id"].as_str().unwrap_or_default()))
    {
        return Err("目标已有同编号节点，请复制为新组再共享".into());
    }
    let coord = |n: &Value, k: &str| n[k].as_f64().unwrap_or_default();
    let top = nodes.iter().map(|n| coord(n, "y")).fold(0., f64::max) + 420.;
    let offset = top
        - src
            .iter()
            .map(|n| coord(n, "y"))
            .fold(f64::INFINITY, f64::min);
    // Keep the receiving graph's node and wire order. Removing every
    // member and appending the group would change its saved fingerprint
    // even when the edit was a local paste or a move in another material.
    let mut replacements: IndexMap<_, _> = src
        .into_iter()
        .map(|node| (node["id"].as_str().unwrap_or_default(), node))
        .collect();
    nodes.retain_mut(|node| {
        if node["ui"]["group"] != group {
            return true;
        }
        let Some(item) = replacements.shift_remove(node["id"].as_str().unwrap_or_default()) else {
            return false;
        };
        let mut next = item.clone();
        for k in ["x", "y"] {
            next[k] = node[k].clone();
        }
        if let Some(fold) = node["ui"].get("fold") {
            next["ui"]["fold"] = fold.clone();
        } else {
            next["ui"].as_object_mut().unwrap().remove("fold");
        }
        *node = next;
        true
    });
    for item in replacements.into_values() {
        let mut next = item.clone();
        next["y"] = json!((coord(item, "y") + offset).clamp(-10000., 10000.));
        nodes.push(next);
    }
    let inside = |l: &Value, k: &str| ids.contains(l[k]["node"].as_str().unwrap_or_default());
    // Each input owns at most one link. A changed source replaces that
    // wire in place, without displacing unrelated external connections.
    let mut incoming: IndexMap<_, _> = source["links"]
        .as_array()
        .ok_or(GRAPH)?
        .iter()
        .filter(|l| inside(l, "from") && inside(l, "to"))
        .map(|l| (&l["to"], l))
        .collect();
    let links = target["links"].as_array_mut().ok_or(GRAPH)?;
    links.retain_mut(|l| {
        let was = |k: &str| old.contains(l[k]["node"].as_str().unwrap_or_default());
        if was("from") && was("to") {
            let Some(next) = incoming.shift_remove(&l["to"]) else {
                return false;
            };
            *l = next.clone();
            return true;
        }
        !(was("from") && !inside(l, "from") || was("to") && !inside(l, "to"))
    });
    links.extend(incoming.into_values().cloned());
    request.compile(&target)?;
    Ok(target)
}
