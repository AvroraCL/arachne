//! A Blender import/export can reorder a static GLB hierarchy and
//! split vertices for shading. A name is only a candidate: prove the
//! correspondence before restoring indices on a temporary copy.
use super::Result;
use crate::{
    glb_history::INVALID_HISTORY,
    glb_registration::{display_label, field, set, Object},
    glb_scene::PrimitiveBinding,
    mesh_vectors::{cross, difference, dot, Point},
    model_matrix::{multiply, Matrix, IDENTITY},
    registered_glb::{
        with_registered_geometry, with_registration_source, GlbFile, RegisteredGlb, ValidPrimitive,
    },
};
use std::{
    collections::{BTreeMap, HashMap, HashSet},
    path::Path,
};

const UNSAFE: &str = "不能自动恢复物体顺序。请保留单场景、独立网格、唯一名称和原始层级";
const CONTENT: &str = "模型顺序变化且内容不一致。请恢复原物体顺序后再更新";

pub(crate) fn blender(doc: &Object) -> bool {
    field::<Object>(doc, "asset")
        .ok()
        .flatten()
        .and_then(|asset| field::<String>(&asset, "generator").ok().flatten())
        .is_some_and(|name| name.starts_with("Khronos glTF Blender I/O "))
}

#[derive(Clone, Copy, PartialEq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
enum Kind {
    Positions,
    Uv,
    Slots,
}
#[derive(serde::Serialize)]
pub(super) struct Change {
    object: String,
    kind: Kind,
}
impl Change {
    pub(super) fn verified_motion(&self) -> bool {
        self.kind == Kind::Positions
    }
}
pub(super) type Changes = BTreeMap<usize, Change>;

fn uv_matches([u, v]: [f64; 2], [r, s]: [f64; 2]) -> bool {
    // Blender stores 1-V internally. Two f32 flips can lose a fraction
    // of one unit in the last place. Never apply a geometry tolerance.
    u == r && (v == s || (1f32 - (1f32 - v as f32)) as f64 == s)
}

pub(super) fn same_uv(a: &ValidPrimitive<'_>, b: &ValidPrimitive<'_>) -> bool {
    let (Some(x), Some(y)) = (&a.uv, &b.uv) else {
        return false;
    };
    a.triangle_count() == b.triangle_count()
        && a.vertex_order()
            .zip(b.vertex_order())
            .all(|(i, j)| uv_matches(x.vector(i), y.vector(j)))
}

fn normal([a, b, c]: [Point; 3]) -> Point {
    cross(difference(b, a), difference(c, a))
}

// Blender splits vertices at shading boundaries. Each repeated index must
// still refer to exactly one position on the other side of the edit.
fn check_motion(
    a: &ValidPrimitive<'_>,
    b: &ValidPrimitive<'_>,
) -> std::result::Result<(), &'static str> {
    let mut forward = vec![usize::MAX; a.positions.shape.count];
    let mut reverse = vec![usize::MAX; b.positions.shape.count];
    let mut old = [[0.; 3]; 3];
    let mut new = old;
    for (k, (i, j)) in a.vertex_order().zip(b.vertex_order()).enumerate() {
        let x = a.positions.vector::<3>(i);
        let y = b.positions.vector::<3>(j);
        if forward[i] != usize::MAX && b.positions.vector::<3>(forward[i]) != y
            || reverse[j] != usize::MAX && a.positions.vector::<3>(reverse[j]) != x
        {
            return Err("顶点对应不唯一，请恢复拆分或焊接前的网格");
        }
        forward[i] = j;
        reverse[j] = i;
        old[k % 3] = x;
        new[k % 3] = y;
        if k % 3 == 2 && old != new && dot(normal(old), normal(new)) <= 0. {
            return Err("三角面塌陷或朝向变化过大，请检查变形");
        }
    }
    Ok(())
}

fn change(
    a: &ValidPrimitive<'_>,
    b: &ValidPrimitive<'_>,
) -> std::result::Result<Option<Kind>, &'static str> {
    if a.triangle_count() != b.triangle_count() || a.triangle_count() == 0 {
        return Err("三角面数量变化，请保留拓扑");
    }
    let (Some(x), Some(y)) = (&a.uv, &b.uv) else {
        return Err("请保留原 UV 通道");
    };
    let (mut moved, mut mapped) = (false, false);
    for (i, j) in a.vertex_order().zip(b.vertex_order()) {
        moved |= a.positions.vector::<3>(i) != b.positions.vector::<3>(j);
        mapped |= !uv_matches(x.vector(i), y.vector(j));
        if moved && mapped {
            return Err(BOTH);
        }
    }
    if moved {
        check_motion(a, b)?;
        Ok(Some(Kind::Positions))
    } else {
        Ok(mapped.then_some(Kind::Uv))
    }
}
const BOTH: &str = "位置和 UV 同时变化，请分两次更新或恢复原顺序";

struct StaticScene {
    nodes: Vec<Object>,
    meshes: Vec<Object>,
    roots: Vec<usize>,
    names: Vec<String>,
    mesh_names: Vec<String>,
    slots: Vec<String>,
    mesh_ids: Vec<Option<usize>>,
}

fn unique(rows: &[Object], kind: &str) -> Result<Vec<String>> {
    let mut seen = HashSet::new();
    rows.iter()
        .enumerate()
        .map(|(index, o)| {
            let s = field::<String>(o, "name")?.unwrap_or_default();
            if s.trim().is_empty() {
                return Err(format!("{kind} #{index} 缺少名称，请恢复原名称后再更新").into());
            }
            if !seen.insert(s.clone()) {
                return Err(format!(
                    "{kind}「{}」重名，请为每个{kind}恢复唯一名称",
                    display_label(&s)
                )
                .into());
            }
            Ok(s)
        })
        .collect()
}

fn supported(doc: &Object, nodes: Vec<Object>, reachable: usize) -> Result<StaticScene> {
    // Restrict node/mesh references to scene roots, children and node.mesh.
    // ScenePlan has already rejected cycles and multiply visited nodes.
    // Requiring all nodes and meshes to be reachable rules out dormant
    // references outside the hierarchy we compared.
    if [
        "extensions",
        "extensionsUsed",
        "extensionsRequired",
        "animations",
        "skins",
        "cameras",
    ]
    .iter()
    .any(|k| doc.contains_key(*k))
    {
        return Err(UNSAFE.into());
    }
    let scenes = field::<Vec<Object>>(doc, "scenes")?.ok_or(UNSAFE)?;
    if scenes.len() != 1 {
        return Err(UNSAFE.into());
    }
    let roots = field::<Vec<usize>>(&scenes[0], "nodes")?.ok_or(UNSAFE)?;
    let meshes = field::<Vec<Object>>(doc, "meshes")?.ok_or(UNSAFE)?;
    let n = nodes.len();
    if n == 0 || n != reachable || meshes.is_empty() || meshes.len() > n {
        return Err(UNSAFE.into());
    }
    let names = unique(&nodes, "物体")?;
    let mesh_names = unique(&meshes, "网格")?;
    let slots = unique(
        &field::<Vec<Object>>(doc, "materials")?.ok_or(UNSAFE)?,
        "材质",
    )?;
    let mut mesh_ids = Vec::with_capacity(n);
    let mut seen = HashSet::new();
    for (i, node) in nodes.iter().enumerate() {
        if node.keys().any(|k| {
            !matches!(
                k.as_str(),
                "name" | "mesh" | "children" | "translation" | "rotation" | "scale" | "matrix"
            )
        }) {
            return Err(UNSAFE.into());
        }
        let Some(mesh) = field::<usize>(node, "mesh")? else {
            if field::<Vec<usize>>(node, "children")?.is_none_or(|c| c.is_empty()) {
                return Err(format!(
                    "「{}」既无网格也无子物体，请检查空物体",
                    display_label(&names[i])
                )
                .into());
            }
            mesh_ids.push(None);
            continue;
        };
        if mesh >= meshes.len() {
            return Err(UNSAFE.into());
        }
        if !seen.insert(mesh) {
            return Err(format!(
                "「{}」共用网格「{}」，请恢复原物体顺序后再更新",
                display_label(&names[i]),
                display_label(&mesh_names[mesh])
            )
            .into());
        }
        mesh_ids.push(Some(mesh));
    }
    if seen.len() != meshes.len() {
        return Err(UNSAFE.into());
    }
    for mesh in &meshes {
        if mesh
            .keys()
            .any(|k| !matches!(k.as_str(), "name" | "primitives"))
        {
            return Err(UNSAFE.into());
        }
        let parts = field::<Vec<Object>>(mesh, "primitives")?.ok_or(UNSAFE)?;
        if parts.is_empty()
            || parts.iter().any(|p| {
                p.keys()
                    .any(|k| !matches!(k.as_str(), "indices" | "attributes" | "material" | "mode"))
            })
        {
            return Err(UNSAFE.into());
        }
    }
    Ok(StaticScene {
        nodes,
        meshes,
        roots,
        names,
        mesh_names,
        slots,
        mesh_ids,
    })
}

// Each primitive belongs to the same object before and after Blender's
// slot move. Never search another object for the missing material.
fn slot_order(
    before: &[PrimitiveBinding],
    after: &[PrimitiveBinding],
    old: &StaticScene,
    new: &StaticScene,
) -> Result<Option<Vec<usize>>> {
    let node = before[0].node;
    let mismatch = || {
        format!(
            "「{}」物体 #{node} 的图元或材质分配有变化，请恢复原材质槽",
            display_label(&old.names[node])
        )
    };
    if before.len() != after.len() {
        return Err(mismatch().into());
    }
    fn names<'a>(parts: &[PrimitiveBinding], table: &'a StaticScene) -> Option<Vec<&'a str>> {
        parts
            .iter()
            .map(|p| table.slots.get(p.material as usize).map(String::as_str))
            .collect()
    }
    let a = names(before, old).ok_or_else(mismatch)?;
    let b = names(after, new).ok_or_else(mismatch)?;
    if a == b {
        return Ok(None);
    }
    let mismatch = || {
        let i = a.iter().zip(&b).position(|(x, y)| x != y).unwrap();
        format!(
            "「{}」物体 #{node} 图元 #{i} 原为「{}」，现在使用「{}」，请恢复原材质槽顺序及分配",
            display_label(&old.names[node]),
            display_label(a[i]),
            display_label(b[i])
        )
    };
    let by_name: HashMap<_, _> = b
        .iter()
        .copied()
        .enumerate()
        .map(|(i, name)| (name, i))
        .collect();
    if by_name.len() != b.len() || a.iter().collect::<HashSet<_>>().len() != a.len() {
        return Err(mismatch().into());
    }
    let order = a
        .iter()
        .map(|&n| by_name.get(n).copied().ok_or_else(mismatch))
        .collect::<std::result::Result<Vec<_>, _>>()?;
    Ok(Some(order))
}

// Node IDs change on a Blender round trip. Compare edges by unique names
// to reject changed relationships. Never flatten a hierarchy or infer transforms.
pub(crate) fn check_parents(
    old: &RegisteredGlb<'_>,
    new: &RegisteredGlb<'_>,
    source: &[Object],
    dest: &Object,
) -> Result<()> {
    if !old
        .plan
        .nodes
        .iter()
        .chain(&new.plan.nodes)
        .any(|n| n.parent >= 0)
    {
        return Ok(());
    }
    let incoming = field::<Vec<Object>>(dest, "nodes")?.ok_or(UNSAFE)?;
    let old_names = unique(source, "物体")?;
    let new_names = unique(&incoming, "物体")?;
    let links: HashMap<_, _> = old
        .plan
        .nodes
        .iter()
        .map(|n| (&old_names[n.id], old_names.get(n.parent as usize)))
        .collect();
    for n in &new.plan.nodes {
        let name = &new_names[n.id];
        let Some(&before) = links.get(name) else {
            continue;
        };
        let now = new_names.get(n.parent as usize);
        if now == before {
            continue;
        }
        let at = display_label(name);
        let reason = match (before, now) {
            (None, Some(p)) if links.contains_key(p) => format!(
                "「{at}」新增了父级「{}」，请仅解除父子关系并恢复为根物体后导出",
                display_label(p)
            ),
            (None, Some(p)) => format!(
                "「{at}」新增了父级「{}」，请恢复为根物体，导出时排除新增的父级",
                display_label(p)
            ),
            (Some(p), None) => format!(
                "「{at}」丢失了父级，请恢复原父级「{}」后导出",
                display_label(p)
            ),
            (Some(p), Some(q)) => format!(
                "「{at}」现位于「{}」下，请恢复原父级「{}」后导出",
                display_label(q),
                display_label(p)
            ),
            _ => continue,
        };
        return Err(reason.into());
    }
    Ok(())
}

// For an unchanged local transform Blender can still round the world origin to f32
// before recovering a child's local position. Track only ancestor frames for which
// the composition is exact: translations and positive powers of two, no rotation.
fn simple_frame(m: Matrix) -> bool {
    m[3] == IDENTITY[3]
        && (0..3).all(|i| {
            let scale = m[i][i] as f32;
            scale > 0.
                && scale.is_normal()
                && scale.to_bits() & 0x7f_ffff == 0
                && (0..3).all(|j| i == j || m[i][j] == 0.)
                && m[i].iter().all(|&x| x == (x as f32) as f64)
        })
}

fn exact_frame(parent: Matrix, local: Matrix) -> Option<Matrix> {
    if !simple_frame(local) {
        return None;
    }
    let world = multiply(parent, local);
    (simple_frame(world)
        && (0..3).all(|i| {
            let scaled = parent[i][i] * local[i][3];
            let base = parent[i][3];
            world[i][3] - base == scaled && world[i][3] - scaled == base
        }))
    .then_some(world)
}

fn round_trip(parent: Matrix, old: Matrix, new: Matrix) -> bool {
    if !simple_frame(old) || !simple_frame(new) {
        return false;
    }
    (0..3).all(|i| {
        if old[i] == new[i] {
            return true;
        }
        let x = old[i][3] as f32;
        let y = new[i][3] as f32;
        let k = parent[i][i] as f32;
        let p = parent[i][3] as f32;
        let world = p + k * x;
        old[i][i] == new[i][i]
            && x.is_normal()
            && y.is_normal()
            && x.to_bits().abs_diff(y.to_bits()) == 1
            && (k * x).is_normal()
            && (k * y).is_normal()
            && world.is_normal()
            && world == p + k * y
            && (world - p) / k == y
    })
}

fn transform_error(name: &str, old: Matrix, new: Matrix) -> String {
    let change = if (0..3).any(|i| old[i][..3] != new[i][..3]) {
        "局部旋转或缩放不同".to_string()
    } else if let Some(i) = (0..3).find(|&i| old[i][3] != new[i][3]) {
        format!(
            "局部 {} 位移差 {:+.3e}（GLB）",
            ["X", "Y", "Z"][i],
            new[i][3] - old[i][3]
        )
    } else {
        "局部矩阵不同".to_string()
    };
    format!(
        "「{}」的物体变换已变化，{change}。请保留原变换后导出",
        display_label(name)
    )
}

fn restore(old: &RegisteredGlb<'_>, new: &RegisteredGlb<'_>) -> Result<Option<(Vec<u8>, Changes)>> {
    let mut dest: Object = serde_json::from_slice(new.metadata)?;
    if !blender(&dest) {
        return Ok(None);
    }
    let original: Object = serde_json::from_slice(old.metadata)?;
    let source = field::<Vec<Object>>(&original, "nodes")?.ok_or(UNSAFE)?;
    check_parents(old, new, &source, &dest)?;
    let incoming = field::<Vec<Object>>(&dest, "nodes")?.ok_or(UNSAFE)?;
    if source.len() != incoming.len() {
        return Ok(None);
    }
    let mut reordered = !old.plan.nodes.iter().map(|n| n.id).eq(new
        .plan
        .nodes
        .iter()
        .map(|n| n.id));
    for (x, y) in source.iter().zip(&incoming) {
        if field::<String>(x, "name")? != field::<String>(y, "name")?
            || field::<usize>(x, "mesh")? != field::<usize>(y, "mesh")?
        {
            reordered = true;
            break;
        }
    }
    if !reordered
        && !old
            .plan
            .primitives
            .iter()
            .zip(&new.plan.primitives)
            .any(|(a, b)| old.material_label(a.material) != new.material_label(b.material))
    {
        return Ok(None);
    }
    let mut a = supported(&original, source, old.plan.nodes.len())?;
    let mut b = supported(&dest, incoming, new.plan.nodes.len())?;
    let names: HashMap<_, _> = b.names.iter().enumerate().map(|(i, n)| (n, i)).collect();
    let permutation: Vec<_> = a
        .names
        .iter()
        .map(|n| {
            names
                .get(n)
                .copied()
                .ok_or_else(|| format!("未找到物体「{}」，请恢复原物体名称", display_label(n)))
        })
        .collect::<std::result::Result<_, _>>()?;
    let transforms: HashMap<_, _> = new.plan.nodes.iter().map(|n| (n.id, n.local)).collect();
    // ScenePlan visits parents first. Never relax a parent transform, even when
    // its rounded origin would happen to coincide with the old one.
    let mut frames = vec![None; a.nodes.len()];
    for node in &old.plan.nodes {
        let i = node.id;
        let j = permutation[i];
        let incoming = *transforms.get(&j).ok_or(UNSAFE)?;
        let parent = frames.get(node.parent as usize).copied().flatten();
        let leaf = !a.nodes[i].contains_key("children");
        if incoming != node.local
            && !(leaf && parent.is_some_and(|p| round_trip(p, node.local, incoming)))
        {
            return Err(transform_error(&a.names[i], node.local, incoming).into());
        }
        if !leaf {
            let base = if node.parent < 0 {
                Some(IDENTITY)
            } else {
                parent
            };
            frames[i] = base.and_then(|p| exact_frame(p, node.local));
        }
        match (a.mesh_ids[i], b.mesh_ids[j]) {
            (None, None) => {}
            (Some(left), Some(right)) if a.mesh_names[left] == b.mesh_names[right] => {}
            (Some(left), _) => {
                return Err(format!(
                    "请为「{}」恢复原网格「{}」",
                    display_label(&a.names[i]),
                    display_label(&a.mesh_names[left])
                )
                .into())
            }
            (None, Some(_)) => {
                return Err(
                    format!("「{}」原为空父级，请恢复空物体", display_label(&a.names[i])).into(),
                )
            }
        }
    }
    // ScenePlan enumerates all primitives of each mesh in file order.
    let parts: HashMap<_, _> = new
        .plan
        .primitives
        .chunk_by(|x, y| x.node == y.node)
        .map(|group| (group[0].node, group))
        .collect();
    if old.plan.primitives.len() != new.plan.primitives.len() {
        return Err(CONTENT.into());
    }
    let mut changes = Changes::new();
    for before in old.plan.primitives.chunk_by(|x, y| x.node == y.node) {
        let node = before[0].node;
        let target = permutation[node];
        let after = parts.get(&target).ok_or(CONTENT)?;
        let order = slot_order(before, after, &a, &b)?;
        let mut kind = order.as_ref().map(|_| Kind::Slots);
        let mut shapes = HashSet::new();
        for x in before {
            let at = |reason: &str| {
                format!(
                    "「{}」物体 #{node} 图元 #{}：{reason}",
                    display_label(&a.names[node]),
                    x.primitive
                )
            };
            let id = order.as_ref().map_or(x.primitive, |v| v[x.primitive]);
            let y = &after[id];
            let src = old.primitive(x)?;
            let dst = new.primitive(y)?;
            if order.is_some() {
                // A slot swap on identical stacked surfaces is ambiguous.
                // A hash collision can only cause a conservative refusal.
                use std::hash::{DefaultHasher, Hasher};
                let mut hash = DefaultHasher::new();
                for index in src.vertex_order() {
                    for value in src.positions.vector::<3>(index) {
                        hash.write_u64(if value == 0. { 0 } else { value.to_bits() });
                    }
                }
                if !shapes.insert(hash.finish()) {
                    return Err(at("材质槽对应的几何重复，请恢复原材质槽顺序").into());
                }
                if !matches!(change(&src, &dst), Ok(None)) {
                    return Err(at("材质和网格对应关系变化，请恢复材质分配，或将槽位调整与顶点、UV 编辑分开更新").into());
                }
            } else if let Some(edit) = change(&src, &dst).map_err(at)? {
                if kind.is_some_and(|k| k != edit) {
                    return Err(at(BOTH).into());
                }
                kind = Some(edit);
            }
        }
        if let Some(kind) = kind {
            changes.insert(
                node,
                Change {
                    object: a.names[node].clone(),
                    kind,
                },
            );
        }
        if let Some(indices) = order {
            let mesh = &mut b.meshes[b.mesh_ids[target].ok_or(UNSAFE)?];
            let mut raw = field::<Vec<Object>>(mesh, "primitives")?.ok_or(UNSAFE)?;
            if raw.len() != indices.len() {
                return Err(CONTENT.into());
            }
            let sorted: Vec<_> = indices
                .into_iter()
                .map(|i| std::mem::take(&mut raw[i]))
                .collect();
            set(mesh, "primitives", sorted)?;
        }
    }
    // Only name, transform, mesh and children are admitted on nodes. All
    // names, local matrices and parent links were checked above. Reuse the
    // original nodes verbatim to retain their IDs, exact TRS representation
    // and sibling order. Keep the incoming meshes and entire BIN payload.
    for (i, j) in permutation.into_iter().enumerate() {
        if let (Some(from), Some(to)) = (b.mesh_ids[j], a.mesh_ids[i]) {
            a.meshes[to] = std::mem::take(&mut b.meshes[from]);
        }
    }
    let mut scenes = field::<Vec<Object>>(&dest, "scenes")?.ok_or(UNSAFE)?;
    set(&mut scenes[0], "nodes", a.roots)?;
    set(&mut dest, "nodes", a.nodes)?;
    set(&mut dest, "meshes", a.meshes)?;
    set(&mut dest, "scenes", scenes)?;
    Ok(Some((serde_json::to_vec(&dest)?, changes)))
}

pub(super) fn prepare(
    old: &Path,
    sha: &str,
    input: &Path,
    output: &Path,
) -> Result<Option<Changes>> {
    // Skip the extra geometry read on ordinary updates from other tools.
    if !blender(&serde_json::from_slice(&GlbFile::open(input)?.metadata)?) {
        return Ok(None);
    }
    with_registered_geometry(old, Some((sha, INVALID_HISTORY)), |previous| {
        with_registration_source(input, |mut next| {
            let Some((doc, changes)) = restore(previous, &next.model)? else {
                return Ok(None);
            };
            next.write_normalized(output, &doc)?;
            Ok(Some(changes))
        })
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn blender_leaf_rounding_requires_a_reversible_f32_world_position() {
        // Blender 5.2.3, M-01: Robot > Assembly > Spine > Dorsal.
        let mut parent = IDENTITY;
        parent[2][2] = 2.;
        parent[2][3] = 2. * -0.007500000298023224;
        let mut original = IDENTITY;
        original[2][3] = -0.005000000353902578;
        let mut incoming = original;
        incoming[2][3] = -0.005000000819563866;
        assert!(round_trip(parent, original, incoming));
        assert!(!round_trip(IDENTITY, original, incoming));
        assert!(!round_trip(parent, incoming, original));
        incoming[2][3] += f64::EPSILON;
        assert!(!round_trip(parent, original, incoming));
        let mut rotated = parent;
        rotated[0][1] = 1e-7;
        assert!(exact_frame(IDENTITY, rotated).is_none());
        parent[2][2] = 1.5;
        assert!(exact_frame(IDENTITY, parent).is_none());
    }
}
