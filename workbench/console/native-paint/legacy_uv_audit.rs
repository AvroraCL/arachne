//! Verify that a legacy Blender export carries the original painted UV triangles.

use crate::legacy_gltf::{legacy_values, LegacyGlb, Primitive, Result};
use serde::Deserialize;
use std::cmp::Ordering;
use std::collections::{BTreeMap, HashMap};

const NO_UV: &str = "旧涂装材质的原 UV 不存在或各物体使用的 UV 通道不一致";
const INCOMPLETE: &str = "旧工程的原 UV 数据不完整";

type Corner = [f64; 5];
type Triangle = [Corner; 3];
const TRIANGLE_BYTES: usize = 3 * 5 * size_of::<f32>();

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct AuditInput {
    pub(crate) objects: Vec<String>,
    pub(crate) surfaces: Vec<SourceSurface>,
    pub(crate) render_visibility: BTreeMap<String, bool>,
}

#[derive(Deserialize)]
pub(crate) struct SourceSurface {
    name: String,
    triangles: usize,
}

pub(crate) struct VerifiedSurface {
    pub(crate) channel: u32,
    pub(crate) triangles: usize,
}

fn compare_corners(a: &Corner, b: &Corner) -> Ordering {
    a.partial_cmp(b).unwrap()
}

fn sort(triangles: &mut [Triangle]) {
    for triangle in triangles.iter_mut() {
        // The exporter may split vertices and rearrange both corners and faces.
        triangle.sort_unstable_by(compare_corners);
    }
    triangles.sort_unstable_by(|a, b| a.partial_cmp(b).unwrap())
}

fn source_triangles(bytes: &[u8]) -> Result<Vec<Triangle>> {
    let mut triangles = Vec::with_capacity(bytes.len() / TRIANGLE_BYTES);
    for triangle in bytes.chunks_exact(TRIANGLE_BYTES) {
        let corners: Triangle = std::array::from_fn(|vertex| {
            std::array::from_fn(|component| {
                let start = (vertex * 5 + component) * 4;
                f64::from(f32::from_le_bytes(
                    triangle[start..start + 4].try_into().unwrap(),
                ))
            })
        });
        if !corners.as_flattened().iter().all(|value| value.is_finite()) {
            return Err(INCOMPLETE.into());
        }
        triangles.push(corners);
    }
    sort(&mut triangles);
    Ok(triangles)
}

fn exported_triangles(
    glb: &LegacyGlb<'_>,
    parts: &[&Primitive],
    coordinate: &str,
    count: usize,
) -> Result<Vec<Triangle>> {
    let mut triangles = Vec::with_capacity(count);
    for part in parts {
        let indices = glb.indices(part)?;
        if indices.shape.count / 3 > count - triangles.len() {
            return Ok(Vec::new());
        }
        let positions = glb.attribute(part, "POSITION", "VEC3", 3)?;
        let uvs = glb.attribute(part, coordinate, "VEC2", 2)?;
        for start in (0..indices.shape.count).step_by(3) {
            let mut triangle = [[0.; 5]; 3];
            for (corner, offset) in triangle.iter_mut().zip(start..start + 3) {
                let vertex = indices.vertex_index(offset).ok_or(INCOMPLETE)?;
                let [x, y, z] = legacy_values::<3>(&positions, vertex)?;
                let [u, v] = legacy_values::<2>(&uvs, vertex)?;
                *corner = [x, y, z, u, v];
            }
            triangles.push(triangle);
        }
    }
    sort(&mut triangles);
    Ok(triangles)
}

pub(crate) fn verify_uv(
    glb: &LegacyGlb<'_>,
    source: &AuditInput,
    data: &[u8],
    material: &str,
) -> Result<VerifiedSurface> {
    let selected: Vec<_> = glb
        .scene
        .materials
        .iter()
        .enumerate()
        .filter_map(|(id, candidate)| {
            let name = candidate
                .extras
                .as_ref()
                .and_then(|extras| extras.source_material.as_deref())
                .or(candidate.name.as_deref());
            (name == Some(material)).then_some(id)
        })
        .collect();
    let [selected] = selected.as_slice() else {
        return Err("无法唯一定位旧工程的涂装材质".into());
    };
    let objects: HashMap<_, _> = glb
        .scene
        .nodes
        .iter()
        .filter_map(|node| Some((node.name.as_deref()?, node.mesh?)))
        .collect();
    let mut bytes = data;
    let mut result = None;
    let mut count = 0;
    for surface in &source.surfaces {
        let size = surface
            .triangles
            .checked_mul(TRIANGLE_BYTES)
            .ok_or(INCOMPLETE)?;
        let (raw, remaining) = bytes.split_at_checked(size).ok_or(INCOMPLETE)?;
        bytes = remaining;
        let reference = source_triangles(raw)?;
        if reference.is_empty() {
            return Err(INCOMPLETE.into());
        }
        let mesh = objects
            .get(surface.name.as_str())
            .and_then(|&id| glb.scene.meshes.get(id))
            .ok_or_else(|| format!("{}: GLB 缺少已登记的涂装网格", surface.name))?;
        let parts: Vec<_> = mesh
            .primitives
            .iter()
            .filter(|part| part.material == Some(*selected))
            .collect();
        let first = parts
            .first()
            .ok_or_else(|| format!("{}: GLB 缺少已登记的涂装材质", surface.name))?;
        let mut channel = None;
        for key in first
            .attributes
            .keys()
            .filter(|key| key.starts_with("TEXCOORD_"))
        {
            if parts.iter().all(|part| part.attributes.contains_key(key))
                && exported_triangles(glb, &parts, key, surface.triangles)? == reference
            {
                channel = Some(key["TEXCOORD_".len()..].parse::<u32>()?);
                break;
            }
        }
        let channel =
            channel.ok_or_else(|| format!("{}: GLB 顶点或 UV 与旧涂装表面不一致", surface.name))?;
        if result.is_some_and(|previous| previous != channel) {
            return Err(NO_UV.into());
        }
        result = Some(channel);
        count += reference.len();
    }
    if !bytes.is_empty() {
        return Err(INCOMPLETE.into());
    }
    Ok(VerifiedSurface {
        channel: result.ok_or(NO_UV)?,
        triangles: count,
    })
}
