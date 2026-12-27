//! Sparse rig bindings address vertices across all primitives of one object.
//! Keep unchanged offsets cheap; never identify a joint by nearest position.
use super::Result;
use crate::glb_registration::display_label;
use crate::registered_glb::{RegisteredGlb, ValidPrimitive};
use serde::Deserialize;
use std::collections::{BTreeMap, BTreeSet, HashMap};

pub(super) type Requests = BTreeMap<String, Vec<usize>>;
pub(super) type Remap = BTreeMap<String, Vec<(usize, usize)>>;

#[derive(Deserialize)]
struct Scene {
    nodes: Vec<Node>,
}
#[derive(Deserialize)]
struct Node {
    name: Option<String>,
}

fn changed_rows(
    before: &ValidPrimitive<'_>,
    after: &ValidPrimitive<'_>,
    bound: &[usize],
    start: usize,
    dest: usize,
    changes: &mut Vec<(usize, usize)>,
) -> std::result::Result<(), &'static str> {
    // Keeping the same index stream preserves vertex edits and UV changes.
    if before.positions.shape.count == after.positions.shape.count
        && before.vertex_order().eq(after.vertex_order())
    {
        if start != dest {
            changes.extend(bound.iter().map(|&i| (i, dest + (i - start))));
        }
        return Ok(());
    }

    if before.triangle_count() != after.triangle_count() {
        return Err("已绑定图元的三角面数量发生变化");
    }
    // If Blender split a vertex, duplicate its sparse entries for each new
    // index. Accumulate only bound rows, then catch a weld involving an
    // unbound source corner too (including one earlier in the index stream).
    let mut targets = BTreeMap::new();
    let mut seen = BTreeSet::new();
    for (a, b) in before.vertex_order().zip(after.vertex_order()) {
        if before.positions.vector::<3>(a) != after.positions.vector::<3>(b) {
            return Err("顶点顺序和对应位置同时变化");
        }
        if bound.binary_search(&(a + start)).is_ok() {
            targets.insert(b, a);
            seen.insert(a);
        }
    }
    if seen.len() != bound.len() {
        return Err("有绑定的顶点未出现在三角面中");
    }
    if before
        .vertex_order()
        .zip(after.vertex_order())
        .any(|(a, b)| targets.get(&b).is_some_and(|&old| old != a))
    {
        return Err("绑定顶点被合并");
    }
    // A split may keep the source index on one side of a seam. Include
    // that self-map as the caller replaces all destinations of a changed row.
    seen.clear();
    seen.extend(
        targets
            .iter()
            .filter_map(|(&b, &a)| (a + start != b + dest).then_some(a)),
    );
    for (b, a) in targets {
        if seen.contains(&a) {
            changes.push((a + start, b + dest));
        }
    }
    Ok(())
}

pub(super) fn plan(
    old: &RegisteredGlb<'_>,
    new: &RegisteredGlb<'_>,
    mut bound: Requests,
) -> Result<Remap> {
    let mut remap = Remap::new();
    let scene: Scene = serde_json::from_slice(old.metadata)?;
    let mut offsets = HashMap::new();
    for indices in bound.values_mut() {
        indices.sort_unstable();
        indices.dedup();
    }
    // Registration has already checked names, hierarchy, primitive order
    // and material slots, restoring Blender's ordering before this point.
    for (left, right) in old.plan.primitives.iter().zip(&new.plan.primitives) {
        let Some(name) = scene
            .nodes
            .get(left.node)
            .and_then(|node| node.name.as_ref())
        else {
            continue;
        };
        let Some(indices) = bound.get(name) else {
            continue;
        };
        let (start, dest) = offsets.entry(name).or_insert((0usize, 0usize));
        let before = old.primitive(left)?;
        let after = new.primitive(right)?;
        let end = *start + before.positions.shape.count;
        let keys = &indices
            [indices.partition_point(|&i| i < *start)..indices.partition_point(|&i| i < end)];
        if !keys.is_empty() {
            let changes = remap.entry(name.clone()).or_default();
            changed_rows(&before,&after,keys,*start,*dest,changes).map_err(|reason|format!(
                "「{}」图元 #{} {}，无法确认骨骼权重或形态偏移。请保留三角面顺序，分开更新顶点位置与拓扑",
                display_label(name),left.primitive,reason))?;
        }
        *start = end;
        *dest += after.positions.shape.count;
    }
    for (name, indices) in &bound {
        if indices
            .last()
            .is_some_and(|i| offsets.get(name).is_none_or(|&(count, _)| *i >= count))
        {
            return Err(format!(
                "「{}」的动画绑定找不到原顶点，请先检查骨骼权重和形态",
                display_label(name)
            )
            .into());
        }
    }
    remap.retain(|_, changes| !changes.is_empty());
    Ok(remap)
}
