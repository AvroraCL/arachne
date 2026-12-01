//! Resolve a drawing transform against the layer tree before applying it.

use super::{ids, locked, Batch, Error, Request, Tree, INVALID_SELECTION};
use crate::selection_command::vector;
use serde::Serialize;
use serde_json::{json, Value};

#[derive(Serialize)]
pub(super) struct Selection {
    targets: Vec<usize>,
    roots: Vec<usize>,
    masks: Vec<usize>,
}

pub(super) fn targets(tree: &Tree<'_>, batch: Batch) -> Result<Selection, Error> {
    if batch.affected.iter().any(|&index| tree.locked(index)) {
        return Err(locked("所选图层或组内图层已锁定"));
    }
    if batch
        .roots
        .iter()
        .any(|&index| tree.layers[index].kind == "adjustment")
    {
        return Err("请将调整层和素材成组后一起变换，或解除链接后单独移动调整层蒙版".into());
    }
    let targets: Vec<_> = batch
        .affected
        .iter()
        .copied()
        .filter(|&index| {
            matches!(
                tree.layers[index].kind.as_str(),
                "shape" | "image" | "pixel" | "gradient"
            )
        })
        .collect();
    if targets.is_empty() {
        return Err("请选择包含素材或渐变的图层。单独移动调整范围时，请解除链接并选中蒙版".into());
    }
    let masks = batch
        .affected
        .into_iter()
        .filter(|&index| {
            let layer = &tree.layers[index];
            !layer.mask_unlinked
                && (layer.mask_enabled || layer.mask_strokes || layer.mask_gradient)
        })
        .collect();
    Ok(Selection {
        targets,
        roots: batch.roots,
        masks,
    })
}

fn valid_transform(transform: &Value) -> bool {
    let keys = ["layerIds", "pivot", "offset", "scale", "angle"];
    transform
        .as_object()
        .is_some_and(|value| value.keys().all(|key| keys.contains(&key.as_str())))
        && ["pivot", "offset"].into_iter().all(|key| {
            vector::<2>(&transform[key]).is_some_and(|point| point.iter().all(|n| n.abs() <= 8.0))
        })
        && transform["scale"]
            .as_f64()
            .is_some_and(|n| (0.05..=8.0).contains(&n))
        && transform["angle"]
            .as_f64()
            .is_some_and(|n| n.abs() <= 360.0)
}

pub(super) fn transforms(request: &Request) -> Result<Value, Error> {
    let transforms = request
        .transforms
        .as_array()
        .filter(|transforms| (1..=request.layers.len()).contains(&transforms.len()))
        .ok_or("请选择要变换的图层")?;
    let tree = Tree::new(&request.layers)?;
    let mut moved = vec![false; request.layers.len()];
    let mut plans = Vec::with_capacity(transforms.len());
    for transform in transforms {
        if !valid_transform(transform) {
            return Err("图层变换参数无效".into());
        }
        let members = ids(
            &transform["layerIds"],
            request.layers.len(),
            INVALID_SELECTION,
        )?;
        let plan = targets(&tree, tree.batch(&members)?)?;
        let changed = plan.targets.iter().chain(&plan.masks);
        if changed.clone().any(|&index| moved[index]) {
            return Err("同一图层只能变换一次".into());
        }
        for &index in changed {
            moved[index] = true;
        }
        plans.push(plan);
    }
    Ok(json!(plans))
}
