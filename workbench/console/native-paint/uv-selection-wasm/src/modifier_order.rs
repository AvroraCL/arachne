//! Map object-local modifier operations onto the chronological GLB recipe.
//! Foreign rows stay in their slots. Frames are boundaries *between* rows.
use serde::Deserialize;
use std::collections::BTreeMap;

#[derive(Deserialize)]
struct AddressMap {
    blocks: usize,
    axes: Vec<(usize, usize, usize)>,
    length: usize,
    indices: Vec<usize>,
}

fn remap(map: AddressMap) -> Result<Value, &'static str> {
    if map.blocks == 0 || map.length == 0 || map.length % map.blocks != 0 {
        return Err("阵列拓扑不一致");
    }
    let width = map.length / map.blocks;
    let mut indices = Vec::with_capacity(map.indices.len());
    for row in map.indices {
        let mut block = row / width;
        let mut dest = 0usize;
        for &(old, step, new) in &map.axes {
            if old == 0 || block % old >= new {
                return Err("缩短阵列会删除已有顶点或 UV 编辑的副本");
            }
            dest = (block % old)
                .checked_mul(step)
                .and_then(|v| dest.checked_add(v))
                .ok_or("阵列索引越界")?;
            block /= old;
        }
        if block != 0 || dest >= map.blocks {
            return Err("阵列索引越界");
        }
        indices.push(dest * width + row % width);
    }
    Ok(json!(indices))
}

use serde_json::{json, Value};

#[derive(Deserialize)]
struct Row {
    #[serde(default)]
    kind: String,
    #[serde(default)]
    copies: Option<usize>,
    node: Option<u32>,
    movable: bool,
    barrier: bool,
    dependency: bool,
}

#[derive(Deserialize)]
struct Request {
    #[serde(default)]
    uv: Vec<usize>,
    #[serde(default)]
    vertices: Vec<usize>,
    action: String,
    node: u32,
    index: usize,
    to: Option<usize>,
    count: Option<usize>,
    rows: Vec<Row>,
    boundaries: Vec<usize>,
}

fn plan(input: Request) -> Result<Value, &'static str> {
    let Request {
        mut uv,
        vertices,
        action,
        node,
        index,
        to,
        count,
        rows,
        boundaries,
    } = input;
    let local = |i: usize| rows.get(i).is_some_and(|r| r.node == Some(node));
    if !local(index) || boundaries.iter().any(|&at| at > rows.len()) {
        return Err("修改器记录已变化");
    }
    let mut order: Vec<_> = (0..rows.len()).collect();
    let mut at = boundaries.clone();
    let mut bake = Vec::new();
    let mut bake_at = Vec::new();
    match action.as_str() {
        "resize" if rows[index].kind == "array" => {}
        "apply" => {
            if rows.iter().any(|r| r.dependency) {
                return Err("其他操作依赖此物体，无法单独应用");
            }
            let mut kept = vec![0];
            order.retain(|&i| {
                let remove = i <= index && local(i);
                if remove {
                    bake.push(i);
                }
                kept.push(i + 1 - bake.len());
                !remove
            });
            for offset in &mut at {
                let remaining = kept[*offset];
                // A local matrix active before a baked step must be replayed
                // at its original point (array spacing uses the world scale).
                bake_at.push((*offset <= index).then_some(*offset - remaining));
                *offset = remaining;
            }
        }
        "duplicate" | "move" => {
            let target = if action == "duplicate" {
                index
            } else {
                to.ok_or("无效的拖动目标")?
            };
            if !local(target) {
                return Err("不能跨越其他物体或依赖操作");
            }
            let (lo, hi) = (index.min(target), index.max(target));
            if rows
                .iter()
                .skip(lo + 1)
                .any(|r| r.dependency || (r.node == Some(node) && r.barrier))
            {
                return Err("后续操作依赖此修改器，请先处理后续编辑");
            }
            let slots: Vec<_> = (lo..=hi).filter(|&i| local(i)).collect();
            if slots.iter().any(|&i| !rows[i].movable) {
                return Err("请先解除物体引用、控制笼或独立材质");
            }
            if action == "duplicate" {
                order.insert(index + 1, index);
                for offset in &mut at {
                    if *offset > index {
                        *offset += 1;
                    }
                }
            } else {
                let mut moved = slots.clone();
                if index < target {
                    moved.rotate_left(1);
                } else {
                    moved.rotate_right(1);
                }
                for (slot, source) in slots.into_iter().zip(moved) {
                    order[slot] = source;
                }
            }
        }
        _ => return Err("不支持的修改器操作"),
    }
    // Both kinds of edits address the ordered face stream. Curves change
    // positions only, so the host can rebase local deltas after replay.
    let mut routes = BTreeMap::new();
    let has_points = !vertices.is_empty();
    uv.extend(vertices);
    // UV frames address triangulated corners. Normal weighting does not
    // change them. Array duplication only appends if it is the final
    // topology operation before the edit. Baking preserves the prefix.
    let mut uv_at = at.clone();
    if action != "apply" && !uv.is_empty() {
        let topology = |i: usize| {
            local(i) && rows[i].kind != "weightedNormals" && rows[i].kind != "curveDeform"
        };
        let old: Vec<_> = (0..rows.len()).filter(|&i| topology(i)).collect();
        let new: Vec<_> = order
            .iter()
            .enumerate()
            .filter(|(_, i)| topology(**i))
            .collect();
        let common = old
            .iter()
            .zip(&new)
            .take_while(|(i, (_, j))| **i == **j && !(action == "resize" && **i == index))
            .count();
        for frame in uv {
            let end = *at.get(frame).ok_or("UV 记录已变化")?;
            let n = old.partition_point(|&i| i < boundaries[frame]);
            let m = new.partition_point(|(i, _)| *i < end);
            if n > common && n == m && action != "duplicate" {
                // Arrays and unclipped mirrors append contiguous blocks.
                // Only permute whole prefixes: moving an edit through a
                // copy it has not yet seen would change its scope.
                let before = &old[common..n];
                let after = &new[common..m];
                if before.iter().all(|&i| rows[i].copies.is_some())
                    && after.iter().all(|(_, i)| before.contains(i))
                {
                    let mut stride = 1usize;
                    let mut start = BTreeMap::new();
                    for (_, &id) in after {
                        let copies = if action == "resize" && id == index {
                            count
                        } else {
                            rows[id].copies
                        }
                        .filter(|n| (2..=128).contains(n))
                        .ok_or("阵列数量无效")?;
                        start.insert(id, (stride, copies));
                        stride = stride.checked_mul(copies).ok_or("阵列规模超限")?;
                    }
                    let axes: Vec<_> = before
                        .iter()
                        .map(|id| {
                            let (step, copies) = start[id];
                            (rows[*id].copies.unwrap(), step, copies)
                        })
                        .collect();
                    routes.insert(frame, json!({"blocks":stride,"axes":axes}));
                    continue;
                }
            }
            if n > common {
                return Err(if has_points {
                    "排序会改变已编辑顶点的对应关系"
                } else {
                    "排序会改变已编辑 UV 对应的面，请先调整 UV"
                });
            }
            if action == "duplicate" && n != m {
                if rows[index].kind != "array" || n == 0 || old[n - 1] != index {
                    return Err(if has_points {
                        "复制会改变已编辑顶点的对应关系"
                    } else {
                        "复制会改变已编辑 UV 对应的面"
                    });
                }
            } else if n != m {
                // Keep the same topology prefix when a normal operation
                // crosses a UV edit. Other objects keep their own times.
                uv_at[frame] = if n == 0 { new[0].0 } else { new[n - 1].0 + 1 };
            }
        }
    }
    Ok(json!({"routes":routes,"order":order,"at":at,"bake":bake,"bakeAt":bake_at,"uvAt":uv_at}))
}

pub(super) fn process(bytes: &[u8]) -> Value {
    if let Ok(request) = serde_json::from_slice(bytes) {
        return plan(request).unwrap_or_else(|error| json!({"error":error}));
    }
    serde_json::from_slice(bytes)
        .map_err(|_| "修改器参数无效")
        .and_then(remap)
        .unwrap_or_else(|error| json!({"error":error}))
}
