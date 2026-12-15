//! Assign whole material slots or an authored face selection. A copied slot
//! is independent per object, but remains shared by its own primitives.
use serde::Deserialize;
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};

#[derive(Deserialize)]
struct Request {
    mode: String,
    name: Option<String>,
    materials: Vec<Option<String>>,
    parts: Vec<Part>,
}
#[derive(Deserialize)]
struct Part {
    node: usize,
    material: Option<usize>,
    count: usize,
    selected: Option<Vec<usize>>,
    groups: Option<Vec<usize>>,
}

fn duplicate(name: &str, used: &mut HashSet<String>) -> String {
    let base = name
        .rsplit_once('.')
        .filter(|(_, s)| s.len() >= 3 && s.bytes().all(|b| b.is_ascii_digit()))
        .map_or(name, |(s, _)| s);
    let base: String = base.chars().take(200).collect();
    let mut seq = 1;
    loop {
        let next = format!("{base}.{seq:03}");
        if used.insert(next.clone()) {
            return next;
        }
        seq += 1;
    }
}

fn plan(request: Request) -> Result<Value, &'static str> {
    let mut used: HashSet<_> = request.materials.iter().flatten().cloned().collect();
    let mut created = Vec::new();
    let mut copies = HashMap::new();
    let mut changes = Vec::new();
    let mut modified = false;
    let name = request.name.as_deref().unwrap_or("");
    let mut total = 0;
    if request.parts.is_empty() {
        return Err("请选择物体、材质槽或面");
    }
    let destination = match request.mode.as_str() {
        "existing" => {
            let mut found = request
                .materials
                .iter()
                .enumerate()
                .filter(|(_, s)| s.as_deref() == Some(name));
            let (i, _) = found.next().ok_or("目标材质不存在，请重新选择")?;
            if found.next().is_some() {
                return Err("材质名称不唯一");
            }
            Some(i)
        }
        "new" => {
            if name.trim() != name
                || name.is_empty()
                || name.chars().count() > 180
                || name.chars().any(char::is_control)
                || matches!(name, "constructor" | "prototype" | "__proto__")
            {
                return Err("请输入有效的新材质名称");
            }
            if used.contains(name) {
                return Err("材质已存在，请更改名称或选择已有材质");
            }
            created.push(json!({"name":name}));
            Some(request.materials.len())
        }
        "copy" => None,
        _ => return Err("请选择材质分配方式"),
    };
    for part in request.parts {
        if part.count == 0
            || part.count > crate::capacity::TRIANGLES
            || part
                .material
                .is_some_and(|id| id >= request.materials.len())
        {
            return Err("原材质槽或三角面数量无效");
        }
        let to = if let Some(id) = destination {
            id
        } else {
            let from = part.material.ok_or("缺少可复制的材质")?;
            let source = request.materials[from].as_deref().ok_or("原材质缺少名称")?;
            *copies.entry((part.node, from)).or_insert_with(|| {
                let id = request.materials.len() + created.len();
                created.push(json!({"name":duplicate(source,&mut used),"from":from}));
                id
            })
        };
        if created.len() > 1024 {
            return Err("新材质数量超过 1024 个，请缩小选区");
        }
        let mut item = json!({"to":to});
        if let Some(selected) = part.selected {
            total += part.count;
            if selected.is_empty()
                || total > crate::capacity::TRIANGLES
                || selected.iter().any(|&i| i >= part.count)
                || part.groups.as_ref().is_some_and(|g| g.len() != part.count)
            {
                return Err("面选区已改变，请重新选择");
            }
            let group = |i: usize| part.groups.as_ref().map_or(i, |g| g[i]);
            let ids: HashSet<_> = selected.into_iter().map(group).collect();
            let picked: Vec<_> = (0..part.count)
                .filter(|&i| ids.contains(&group(i)))
                .collect();
            if picked.len() != part.count {
                item["picked"] = json!(picked);
            }
        }
        modified |= part.material != Some(to);
        changes.push(item);
    }
    if !modified {
        return Err("所选表面已使用此材质");
    }
    Ok(json!({"created":created,"changes":changes}))
}

pub(super) fn process(bytes: &[u8]) -> Value {
    serde_json::from_slice(bytes)
        .map_err(|_| "材质分配数据无效")
        .and_then(plan)
        .unwrap_or_else(|e| json!({"error":e}))
}
