//! Map object-local modifier operations onto the chronological GLB recipe.
//! Foreign rows stay in their slots. Frames are boundaries *between* rows.
use serde::Deserialize;
use serde_json::{json, Value};

#[derive(Deserialize)]
struct Row {
    node: Option<u32>,
    movable: bool,
    barrier: bool,
    dependency: bool,
}

#[derive(Deserialize)]
struct Request {
    action: String,
    node: u32,
    index: usize,
    to: Option<usize>,
    rows: Vec<Row>,
    boundaries: Vec<usize>,
}

fn plan(input: Request) -> Result<Value, &'static str> {
    let Request {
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
    let mut at = boundaries;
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
    Ok(json!({"order":order,"at":at,"bake":bake,"bakeAt":bake_at}))
}

pub(super) fn process(bytes: &[u8]) -> Value {
    serde_json::from_slice(bytes)
        .map_err(|_| "修改器参数无效")
        .and_then(plan)
        .unwrap_or_else(|error| json!({"error":error}))
}
