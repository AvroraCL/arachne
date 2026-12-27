//! Sparse rig bindings address vertices across all primitives of one object.
//! Keep unchanged offsets cheap; never identify a joint by nearest position.
use super::{reorder, Result};
use crate::glb_registration::display_label;
use crate::registered_glb::{RegisteredGlb, ValidPrimitive};
use serde::Deserialize;
use std::collections::{BTreeMap, BTreeSet, HashMap};

pub(super) type Requests = BTreeMap<String, Vec<usize>>;
pub(super) type Remap = BTreeMap<String, Vec<(usize, usize)>>;
pub(super) type Welds = BTreeMap<String, BTreeSet<(usize, usize)>>;

#[derive(Default)]
pub(super) struct Plan {
    pub(super) remap: Remap,
    // Pairs of OLD indices. Before approval the caller must prove that
    // all their sparse entries agree, including explicit zero overrides.
    pub(super) welds: Welds,
}

#[derive(Deserialize)]
struct Scene {
    nodes: Vec<Node>,
}
#[derive(Deserialize)]
struct Node {
    name: Option<String>,
}

// Only Blender's verified position-only edits have a second proof of
// correspondence when shading has split a vertex. A stacked UV may identify
// more than one original vertex. Never pick one by proximity.
fn uv_key(mesh: &ValidPrimitive<'_>, index: usize) -> std::result::Result<[u64; 2], &'static str> {
    let uv = mesh.uv.as_ref().ok_or("缺少移动顶点的 UV")?;
    Ok(uv
        .vector::<2>(index)
        .map(|v| if v == 0. { 0 } else { v.to_bits() }))
}

fn changed_rows(
    before: &ValidPrimitive<'_>,
    after: &ValidPrimitive<'_>,
    bound: &[usize],
    (start, dest): (usize, usize),
    verified_motion: bool,
    changes: &mut Vec<(usize, usize)>,
    welds: &mut BTreeSet<(usize, usize)>,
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
    let mut moved = HashMap::new();
    for (a, b) in before.vertex_order().zip(after.vertex_order()) {
        let has_binding = bound.binary_search(&(a + start)).is_ok();
        if before.positions.vector::<3>(a) != after.positions.vector::<3>(b) {
            if !verified_motion {
                return Err("顶点顺序和对应位置同时变化");
            }
            if has_binding {
                moved.insert(uv_key(after, b)?, a);
            }
        }
        if has_binding {
            targets.insert(b, a);
            seen.insert(a);
        }
    }
    if seen.len() != bound.len() {
        return Err("有绑定的顶点未出现在三角面中");
    }
    if !moved.is_empty() && !reorder::same_uv(before, after) {
        return Err("移动顶点的 UV 已变化");
    }
    let mut extra = BTreeSet::new();
    for (a, b) in before.vertex_order().zip(after.vertex_order()) {
        if !moved.is_empty() && moved.get(&uv_key(after, b)?).is_some_and(|&old| old != a) {
            return Err("移动的绑定顶点共用 UV，请先保留原拓扑");
        }
        let Some(&owner) = targets.get(&b) else {
            continue;
        };
        if owner != a {
            if bound.binary_search(&(a + start)).is_err() {
                return Err("绑定顶点与未绑定顶点被合并，请分开这些顶点");
            }
            // Winding and corner positions already match. Keep each
            // source only once per target even if it spans many triangles.
            extra.insert((b, a));
            welds.insert((owner + start, a + start));
        }
    }
    // A split may keep the source index on one side of a seam. Include
    // that self-map as the caller replaces all destinations of a changed row.
    seen.clear();
    let pairs = targets
        .iter()
        .map(|(&b, &a)| (b, a))
        .chain(extra.iter().copied());
    for (b, a) in pairs.clone() {
        if a + start != b + dest {
            seen.insert(a);
        }
    }
    for (b, a) in pairs {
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
    checked: Option<&reorder::Changes>,
) -> Result<Plan> {
    let mut plan = Plan::default();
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
            let changes = plan.remap.entry(name.clone()).or_default();
            let welds = plan.welds.entry(name.clone()).or_default();
            let verified = checked
                .and_then(|edits| edits.get(&left.node))
                .is_some_and(reorder::Change::verified_motion);
            changed_rows(&before, &after, keys, (*start, *dest), verified, changes, welds)
                .map_err(|reason| format!(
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
    plan.remap.retain(|_, changes| !changes.is_empty());
    plan.welds.retain(|_, pairs| !pairs.is_empty());
    Ok(plan)
}
