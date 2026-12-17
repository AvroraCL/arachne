//! Read the JSON chunk even when a bad material index prevents full GLB registration.
use crate::registered_glb::GlbFile;
use serde_json::{json, Value};
use std::{error::Error, path::Path};

pub fn check_materials(path: &Path) -> Result<Value, Box<dyn Error>> {
    let file = GlbFile::open(path)?;
    let doc: Value = serde_json::from_slice(&file.metadata)?;
    let nodes = doc["nodes"].as_array().ok_or("GLB 缺少节点列表")?;
    let meshes = doc["meshes"].as_array().ok_or("GLB 缺少网格列表")?;
    let materials = match doc.get("materials") {
        None => &[][..],
        Some(list) => list.as_array().ok_or("GLB 材质列表无效")?.as_slice(),
    };
    let mut users = vec![Vec::new(); meshes.len()];
    let mut issues = Vec::new();
    let index = |v: &Value| v.as_u64().and_then(|id| usize::try_from(id).ok());
    for (node, entry) in nodes.iter().enumerate() {
        let Some(mesh) = entry.get("mesh") else {
            continue;
        };
        let name = entry["name"].as_str().unwrap_or("");
        if let Some(list) = index(mesh).and_then(|i| users.get_mut(i)) {
            list.push(json!({"node":node,"name":name}));
        } else {
            issues.push(json!({"node":node,"name":name,"mesh":mesh,"error":"invalid_mesh"}));
        }
    }
    // A mesh can be shared by thousands of nodes. Report its broken bindings once.
    let mut used = vec![false; materials.len()];
    let mut unbound = 0usize;
    for (mesh, entry) in meshes.iter().enumerate() {
        let primitives = entry["primitives"].as_array().ok_or("GLB 缺少图元列表")?;
        let mut invalid = Vec::new();
        for (primitive, entry) in primitives.iter().enumerate() {
            if !entry.is_object() {
                return Err("GLB 图元结构无效".into());
            }
            let Some(slot) = entry.get("material") else {
                unbound += 1; // glTF permits the default material.
                continue;
            };
            if let Some(i) = index(slot).filter(|&i| materials.get(i).is_some_and(Value::is_object))
            {
                used[i] = true;
            } else {
                invalid.push(json!({"primitive":primitive,"slot":slot}));
            }
        }
        if !invalid.is_empty() {
            issues.push(json!({"mesh":mesh,"nodes":users[mesh],"invalidBindings":invalid,"error":"invalid_material"}));
        }
    }
    let unused: Vec<_> = materials
        .iter()
        .enumerate()
        .filter(|(i, _)| !used[*i])
        .map(|(slot, m)| json!({"slot":slot,"name":m["name"]}))
        .collect();
    Ok(
        json!({"valid":issues.is_empty(),"materialCount":materials.len(),"unusedSlots":unused,
              "defaultMaterialPrimitives":unbound,"issues":issues}),
    )
}
