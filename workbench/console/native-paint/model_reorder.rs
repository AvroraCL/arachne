//! A Blender import/export can alphabetize independent GLB roots and
//! split vertices for shading. A name is only a candidate: prove the
//! correspondence before restoring indices on a temporary copy.
use super::Result;
use crate::{
    glb_history::INVALID_HISTORY,
    glb_registration::{display_label, field, set, Object},
    mesh_vectors::{cross, difference, dot, Point},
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
}
#[derive(serde::Serialize)]
pub(super) struct Change {
    object: String,
    kind: Kind,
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

struct Flat {
    nodes: Vec<Object>,
    meshes: Vec<Object>,
    roots: Vec<usize>,
    names: Vec<String>,
    mesh_names: Vec<String>,
    slots: Vec<String>,
    mesh_ids: Vec<usize>,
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

fn supported(doc: &Object, nodes: Vec<Object>) -> Result<Flat> {
    // No references into node/mesh arrays beyond scene roots and node.mesh.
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
    if n == 0
        || roots.len() != n
        || meshes.len() != n
        || roots.iter().any(|&r| r >= n)
        || roots.iter().collect::<HashSet<_>>().len() != n
    {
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
                "name" | "mesh" | "translation" | "rotation" | "scale" | "matrix"
            )
        }) {
            return Err(UNSAFE.into());
        }
        let mesh = field::<usize>(node, "mesh")?.ok_or(UNSAFE)?;
        if mesh >= n {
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
        mesh_ids.push(mesh);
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
    Ok(Flat {
        nodes,
        meshes,
        roots,
        names,
        mesh_names,
        slots,
        mesh_ids,
    })
}

fn restore(old: &RegisteredGlb<'_>, new: &RegisteredGlb<'_>) -> Result<Option<(Vec<u8>, Changes)>> {
    let mut dest: Object = serde_json::from_slice(new.metadata)?;
    if !blender(&dest) {
        return Ok(None);
    }
    let original: Object = serde_json::from_slice(old.metadata)?;
    let source = field::<Vec<Object>>(&original, "nodes")?.ok_or(UNSAFE)?;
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
    if !reordered {
        return Ok(None);
    }
    let mut a = supported(&original, source)?;
    let mut b = supported(&dest, incoming)?;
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
    for node in &old.plan.nodes {
        let i = node.id;
        let j = permutation[i];
        if transforms.get(&j) != Some(&node.local) {
            return Err(format!(
                "「{}」的物体变换已变化，请恢复原位置、旋转和缩放",
                display_label(&a.names[i])
            )
            .into());
        }
        if a.mesh_names[a.mesh_ids[i]] != b.mesh_names[b.mesh_ids[j]] {
            return Err(format!(
                "请为「{}」恢复原网格名称「{}」",
                display_label(&a.names[i]),
                display_label(&a.mesh_names[a.mesh_ids[i]])
            )
            .into());
        }
    }
    let parts: HashMap<_, _> = new
        .plan
        .primitives
        .iter()
        .map(|p| ((p.node, p.primitive), p))
        .collect();
    if parts.len() != old.plan.primitives.len() {
        return Err(CONTENT.into());
    }
    let mut changes = Changes::new();
    for x in &old.plan.primitives {
        let at = |reason: &str| {
            format!(
                "「{}」物体 #{} 图元 #{}：{reason}",
                display_label(&a.names[x.node]),
                x.node,
                x.primitive
            )
        };
        let y = parts
            .get(&(permutation[x.node], x.primitive))
            .ok_or_else(|| at("请恢复原图元顺序"))?;
        let material = a.slots.get(x.material as usize);
        if material.is_none() || material != b.slots.get(y.material as usize) {
            return Err(at("材质分配已变化，请恢复原材质槽").into());
        }
        if let Some(kind) = change(&old.primitive(x)?, &new.primitive(y)?).map_err(at)? {
            if changes
                .entry(x.node)
                .or_insert_with(|| Change {
                    object: a.names[x.node].clone(),
                    kind,
                })
                .kind
                != kind
            {
                return Err(at(BOTH).into());
            }
        }
    }
    for (i, j) in permutation.into_iter().enumerate() {
        let (from, to) = (b.mesh_ids[j], a.mesh_ids[i]);
        a.meshes[to] = std::mem::take(&mut b.meshes[from]);
        a.nodes[i] = std::mem::take(&mut b.nodes[j]);
        set(&mut a.nodes[i], "mesh", to)?;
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
