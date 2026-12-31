//! Small wire edits. The caller validates the complete merged field before committing.
use serde::Deserialize;
use serde_json::{json, Value};
use std::collections::{BTreeMap, HashSet};

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Row {
    kind: String,
    target: String,
    #[serde(default)]
    keys: Vec<Value>,
    #[serde(default)]
    remove: Vec<u32>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct TrackFlag {
    kind: String,
    target: String,
    flag: String,
    value: bool,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct BrushEdit {
    index: usize,
    id: String,
    values: Value,
}

fn frame(key: &Value) -> Result<u32, &'static str> {
    key["frame"]
        .as_u64()
        .and_then(|n| n.try_into().ok())
        .ok_or("缺少有效帧号")
}

pub fn animation(mut clip: Value, mut patch: Value) -> Result<Value, &'static str> {
    if let Value::Object(mut fields) = patch {
        // Replace entire sparse maps, including erased vertices. A brush may
        // never move, unlock or create a binding alongside the vertex edits.
        for (field, list) in [("weights", "bones"), ("deltas", "shapes")] {
            let Some(rows) = fields.shift_remove(field) else {
                continue;
            };
            let items = clip[list].as_array_mut().ok_or("找不到绑定数据")?;
            let Value::Array(edits) = rows else {
                return Err("笔触格式无效");
            };
            let mut seen = HashSet::new();
            if !fields.is_empty() || edits.is_empty() || edits.len() > items.len() {
                return Err("笔触补丁为空或包含其他动画属性");
            }
            for row in edits {
                // Serde also accepts tuples, but the editor addresses rows by name.
                if !row.is_object() {
                    return Err("笔触格式无效");
                }
                let edit: BrushEdit = serde_json::from_value(row).map_err(|_| "笔触格式无效")?;
                let item = items.get_mut(edit.index).ok_or("找不到绑定数据")?;
                if item["id"] != edit.id || !seen.insert(edit.index) || !edit.values.is_object() {
                    return Err("笔触目标或数据无效");
                }
                if item["weightLocked"] == true {
                    return Err("骨骼权重已锁定");
                }
                item[field] = edit.values;
            }
            return Ok(clip);
        }
        // Timing fields depend only on each other. Keep in sync with timingFields.
        let Some(Value::Object(changes)) = fields.shift_remove("timing") else {
            return Err("需要时间轴参数或轨道数组");
        };
        if !fields.is_empty()
            || changes.is_empty()
            || changes.keys().any(|key| {
                !matches!(
                    key.as_str(),
                    "start" | "end" | "fps" | "preview" | "markers" | "clips"
                )
            })
        {
            return Err("时间轴补丁为空或包含其他动画属性");
        }
        merge(&mut clip, Value::Object(changes))?;
        return Ok(clip);
    }
    // A flag can be changed on a locked track. Keep this a single,
    // exclusive edit: it cannot create tracks or also modify keys.
    if let Some([row]) = patch.as_array_mut().map(Vec::as_mut_slice) {
        if row.get("flag").is_some() {
            let edit: TrackFlag = serde_json::from_value(row.take()).map_err(|_| "轨道标记无效")?;
            if !matches!(edit.flag.as_str(), "locked" | "muted" | "solo") {
                return Err("未知轨道标记");
            }
            let track = clip["tracks"]
                .as_array_mut()
                .ok_or("请先创建动画")?
                .iter_mut()
                .find(|t| t["kind"] == edit.kind && t["target"] == edit.target)
                .ok_or("轨道不存在")?;
            track[edit.flag] = Value::Bool(edit.value);
            return Ok(clip);
        }
    }
    let rows: Vec<Row> =
        serde_json::from_value(patch).map_err(|_| "需要轨道数组 kind,target,keys/remove")?;
    if !(1..=128).contains(&rows.len()) {
        return Err("需要 1 到 128 条轨道");
    }
    let tracks = clip["tracks"].as_array_mut().ok_or("请先创建动画")?;
    let mut seen = HashSet::new();
    for row in rows {
        if !seen.insert((row.kind.clone(), row.target.clone()))
            || row.keys.is_empty() && row.remove.is_empty()
        {
            return Err("轨道重复或没有要修改的关键帧");
        }
        let idx = tracks
            .iter()
            .position(|t| t["kind"] == row.kind && t["target"] == row.target);
        let track = match idx {
            Some(i) => &mut tracks[i],
            None => {
                tracks.push(json!({"kind":row.kind,"target":row.target,"keys":[]}));
                tracks.last_mut().unwrap()
            }
        };
        if track["locked"] == true {
            return Err("轨道已锁定");
        }
        let old = track["keys"].take();
        let mut keys = BTreeMap::new();
        if let Value::Array(items) = old {
            for key in items {
                keys.insert(frame(&key)?, key);
            }
        }
        let mut changed = HashSet::new();
        for n in row.remove {
            if keys.remove(&n).is_none() {
                return Err("要删除的关键帧不存在");
            }
            changed.insert(n);
        }
        for key in row.keys {
            let n = frame(&key)?;
            if !changed.insert(n) {
                return Err("同一帧不能重复修改或同时删除");
            }
            if let Some(existing) = keys.get_mut(&n) {
                merge(existing, key)?;
            } else {
                keys.insert(n, key);
            }
        }
        if keys.is_empty() {
            return Err("不能删除最后一个关键帧");
        }
        track["keys"] = Value::Array(keys.into_values().collect());
    }
    Ok(clip)
}

pub fn merge(target: &mut Value, patch: Value) -> Result<(), &'static str> {
    let Value::Object(changes) = patch else {
        return Err("补丁必须是对象");
    };
    if changes.is_empty() {
        return Err("补丁为空");
    }
    let obj = target.as_object_mut().ok_or("参数类型不一致")?;
    for (k, v) in changes {
        if v.is_null() {
            if obj.shift_remove(&k).is_none() {
                return Err("要清除的参数不存在");
            }
        } else if v.is_object() && obj.get(&k).is_some_and(Value::is_object) {
            merge(&mut obj[&k], v)?;
        } else {
            obj.insert(k, v);
        }
    }
    Ok(())
}
