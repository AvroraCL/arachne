//! A Blender import/export can alphabetize independent GLB roots and
//! split vertices for shading. A name is only a candidate: prove the
//! correspondence before restoring indices on a temporary copy.
use super::Result;
use crate::{
    glb_history::INVALID_HISTORY,
    glb_registration::{field, set, Object},
    registered_glb::{
        with_registered_geometry, with_registration_source, GlbFile, RegisteredGlb, ValidPrimitive,
    },
};
use std::{
    collections::{HashMap, HashSet},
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

pub(super) fn same_corners(a: &ValidPrimitive<'_>, b: &ValidPrimitive<'_>) -> bool {
    let (Some(x), Some(y)) = (&a.uv, &b.uv) else {
        return false;
    };
    if a.triangle_count() != b.triangle_count() || a.triangle_count() == 0 {
        return false;
    }
    a.vertex_order().zip(b.vertex_order()).all(|(i, j)| {
        // Blender stores 1-V internally. Two f32 flips can lose a fraction
        // of one unit in the last place. Never apply a geometry tolerance.
        let [u, v] = x.vector::<2>(i);
        let [r, s] = y.vector::<2>(j);
        a.positions.vector::<3>(i) == b.positions.vector::<3>(j)
            && u == r
            && (v == s || (1f32 - (1f32 - v as f32)) as f64 == s)
    })
}

struct Flat {
    nodes: Vec<Object>,
    meshes: Vec<Object>,
    roots: Vec<usize>,
    names: Vec<String>,
    mesh_names: Vec<String>,
    slots: Vec<String>,
    mesh_ids: Vec<usize>,
}

fn unique(rows: &[Object]) -> Result<Vec<String>> {
    let mut seen = HashSet::new();
    rows.iter()
        .map(|o| {
            let s = field::<String>(o, "name")?.ok_or(UNSAFE)?;
            if s.trim().is_empty() || !seen.insert(s.clone()) {
                return Err(UNSAFE.into());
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
    let names = unique(&nodes)?;
    let mesh_names = unique(&meshes)?;
    let slots = unique(&field::<Vec<Object>>(doc, "materials")?.ok_or(UNSAFE)?)?;
    let mut mesh_ids = Vec::with_capacity(n);
    let mut seen = HashSet::new();
    for node in &nodes {
        if node.keys().any(|k| {
            !matches!(
                k.as_str(),
                "name" | "mesh" | "translation" | "rotation" | "scale" | "matrix"
            )
        }) {
            return Err(UNSAFE.into());
        }
        let mesh = field::<usize>(node, "mesh")?.ok_or(UNSAFE)?;
        if mesh >= n || !seen.insert(mesh) {
            return Err(UNSAFE.into());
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

fn restore(old: &RegisteredGlb<'_>, new: &RegisteredGlb<'_>) -> Result<Option<Vec<u8>>> {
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
        .map(|n| names.get(n).copied().ok_or(UNSAFE))
        .collect::<std::result::Result<_, _>>()?;
    let transforms: HashMap<_, _> = new.plan.nodes.iter().map(|n| (n.id, n.local)).collect();
    for node in &old.plan.nodes {
        let i = node.id;
        let j = permutation[i];
        if transforms.get(&j) != Some(&node.local)
            || a.mesh_names[a.mesh_ids[i]] != b.mesh_names[b.mesh_ids[j]]
        {
            return Err(CONTENT.into());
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
    for x in &old.plan.primitives {
        let y = parts
            .get(&(permutation[x.node], x.primitive))
            .ok_or(CONTENT)?;
        let material = a.slots.get(x.material as usize);
        if material.is_none()
            || material != b.slots.get(y.material as usize)
            || !same_corners(&old.primitive(x)?, &new.primitive(y)?)
        {
            return Err(format!("{CONTENT}（物体 #{} 图元 #{}）", x.node, x.primitive).into());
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
    Ok(Some(serde_json::to_vec(&dest)?))
}

pub(super) fn prepare(old: &Path, sha: &str, input: &Path, output: &Path) -> Result<bool> {
    // Skip the extra geometry read on ordinary updates from other tools.
    if !blender(&serde_json::from_slice(&GlbFile::open(input)?.metadata)?) {
        return Ok(false);
    }
    with_registered_geometry(old, Some((sha, INVALID_HISTORY)), |previous| {
        with_registration_source(input, |mut next| {
            let Some(doc) = restore(previous, &next.model)? else {
                return Ok(false);
            };
            next.write_normalized(output, &doc)?;
            Ok(true)
        })
    })
}
