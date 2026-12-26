//! Map object-local modifier operations onto the chronological GLB recipe.
//! Foreign rows stay in their slots. Frames are boundaries *between* rows.
use serde::Deserialize;
use serde_json::{json, Value};

#[derive(Deserialize)]
struct Row {
    #[serde(default)]
    kind: String,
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
    // Vertex deltas and UV corners must travel together. A weighting
    // operation preserves both row identities. A curve preserves UVs but
    // cannot move past position edits without changing the delta basis.
    let has_points = !vertices.is_empty();
    uv.extend(vertices);
    // UV frames address triangulated corners. Normal weighting does not
    // change them. Array duplication only appends if it is the final
    // topology operation before the edit. Baking preserves the prefix.
    let mut uv_at = at.clone();
    if action != "apply" && !uv.is_empty() {
        let topology = |i: usize| {
            local(i)
                && rows[i].kind != "weightedNormals"
                && (has_points || rows[i].kind != "curveDeform")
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
            .take_while(|(i, (_, j))| **i == **j)
            .count();
        for frame in uv {
            let end = *at.get(frame).ok_or("UV 记录已变化")?;
            let n = old.partition_point(|&i| i < boundaries[frame]);
            let m = new.partition_point(|(i, _)| *i < end);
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
    Ok(json!({"order":order,"at":at,"bake":bake,"bakeAt":bake_at,"uvAt":uv_at}))
}

pub(super) fn process(bytes: &[u8]) -> Value {
    serde_json::from_slice(bytes)
        .map_err(|_| "修改器参数无效")
        .and_then(plan)
        .unwrap_or_else(|error| json!({"error":error}))
}
