//! Verify that a legacy Blender export carries the original painted UV triangles.

use crate::legacy_gltf::{legacy_values, LegacyGlb, Primitive, Result};
use crate::{glb_surface_cache::write_json, registration_cache::write_error};
use serde::{Deserialize, Serialize};
use std::cmp::Ordering;
use std::collections::{BTreeMap, HashMap};
use std::fs::File;
use std::io::{BufWriter, Write};
use std::path::PathBuf;
use std::slice::{from_raw_parts, from_raw_parts_mut};

const NO_UV: &str = "旧涂装材质的原 UV 不存在或各物体使用的 UV 通道不一致";
const INCOMPLETE: &str = "旧工程的原 UV 数据不完整";

type Corner = [f64; 5];
type Triangle = [Corner; 3];
const TRIANGLE_BYTES: usize = 3 * 5 * size_of::<f32>();

#[repr(C)]
pub struct SourceMesh {
    positions: *const [f32; 3],
    vertex_count: usize,
    uv: *const [f32; 2],
    uv_count: usize,
    triangle_vertices: *const [i32; 3],
    triangle_loops: *const [i32; 3],
    triangle_polygons: *const i32,
    triangle_count: usize,
    polygon_materials: *const i32,
    polygon_count: usize,
    target_materials: *const u8,
    slot_count: usize,
}

// Blender's array API can return a null pointer for an empty collection.
unsafe fn rows<'a, T>(pointer: *const T, count: usize) -> &'a [T] {
    if count == 0 {
        &[]
    } else {
        unsafe { from_raw_parts(pointer, count) }
    }
}

/// Capture original vertex/UV pairs in Blender's existing tessellation order.
/// A null output counts the eligible triangles without testing unused corners.
///
/// # Safety
/// Nonempty input buffers are aligned with the lengths in SourceMesh.
/// If supplied, output is aligned, initialized and disjoint and has capacity
/// triangles of three XYZUV corners.
#[no_mangle]
pub unsafe extern "C" fn arachne_legacy_projection_triangles_v1(
    mesh: &SourceMesh,
    output: *mut [[f32; 5]; 3],
    capacity: usize,
) -> isize {
    let (polygons, materials, slots) = unsafe {
        (
            rows(mesh.triangle_polygons, mesh.triangle_count),
            rows(mesh.polygon_materials, mesh.polygon_count),
            rows(mesh.target_materials, mesh.slot_count),
        )
    };
    let allowed = |polygon: i32| {
        materials
            .get(polygon as usize)
            .map(|&slot| slots.get(slot as usize) == Some(&1))
    };
    if output.is_null() {
        let mut count = 0;
        for &polygon in polygons {
            match allowed(polygon) {
                Some(eligible) => count += isize::from(eligible),
                None => return -1,
            }
        }
        return count;
    }
    let (positions, uv, vertices, loops, output) = unsafe {
        (
            rows(mesh.positions, mesh.vertex_count),
            rows(mesh.uv, mesh.uv_count),
            rows(mesh.triangle_vertices, mesh.triangle_count),
            rows(mesh.triangle_loops, mesh.triangle_count),
            from_raw_parts_mut(output, capacity),
        )
    };
    let mut count = 0;
    for (index, &polygon) in polygons.iter().enumerate() {
        match allowed(polygon) {
            Some(false) => continue,
            Some(true) => (),
            None => return -1,
        }
        let Some(triangle) = output.get_mut(count) else {
            return -1;
        };
        for (corner, (vertex, uv_index)) in triangle
            .iter_mut()
            .zip(vertices[index].into_iter().zip(loops[index]))
        {
            let (Some(&[x, y, z]), Some(&[u, v])) =
                (positions.get(vertex as usize), uv.get(uv_index as usize))
            else {
                return -1;
            };
            *corner = [x, z, -y, u, (1.0 - f64::from(v)) as f32];
        }
        count += 1;
    }
    count as isize
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct AuditInput {
    pub(crate) objects: Vec<String>,
    pub(crate) surfaces: Vec<SourceSurface>,
    pub(crate) render_visibility: BTreeMap<String, bool>,
}

#[derive(Deserialize, Serialize)]
pub(crate) struct SourceSurface {
    name: String,
    triangles: usize,
}

#[derive(Deserialize)]
struct MigrationCapture {
    out: PathBuf,
    meshes: Vec<(String, bool)>,
    selected: Vec<usize>,
}

#[repr(C)]
pub struct CapturedTriangles {
    data: *const [[f32; 5]; 3],
    count: usize,
}

type ReadTriangles = extern "C" fn(usize, &mut CapturedTriangles) -> bool;

fn write_migration_capture(request: MigrationCapture, read: ReadTriangles) -> Result<()> {
    let mut audit = AuditInput {
        objects: Vec::new(),
        surfaces: Vec::new(),
        render_visibility: request.meshes.iter().cloned().collect(),
    };
    let mut stream = BufWriter::new(File::create(request.out.join("migration-triangles.bin"))?);
    for index in request.selected {
        let (name, _) = request.meshes.get(index).ok_or(INCOMPLETE)?;
        audit.objects.push(name.clone());
        let mut capture = CapturedTriangles {
            data: std::ptr::null(),
            count: 0,
        };
        if !read(index, &mut capture) || (capture.count != 0 && capture.data.is_null()) {
            return Err(INCOMPLETE.into());
        }
        if capture.count == 0 {
            continue;
        }
        let triangles = unsafe { rows(capture.data, capture.count) };
        #[cfg(target_endian = "little")]
        stream.write_all(unsafe {
            from_raw_parts(triangles.as_ptr().cast(), size_of_val(triangles))
        })?;
        #[cfg(target_endian = "big")]
        for value in triangles.as_flattened().as_flattened() {
            stream.write_all(&value.to_le_bytes())?;
        }
        audit.surfaces.push(SourceSurface {
            name: name.clone(),
            triangles: capture.count,
        });
    }
    stream.flush()?;
    write_json(&request.out.join("migration-source.json"), audit)
}

/// Write the unmodified original triangle stream and the associated scene audit.
///
/// # Safety
/// Input has length initialized bytes. Error is writable for capacity bytes,
/// disjoint from input. A successful callback keeps its initialized triangle
/// buffer alive until the next call or return and never unwinds.
#[no_mangle]
pub unsafe extern "C" fn arachne_write_legacy_migration_v1(
    input: *const u8,
    length: usize,
    read: ReadTriangles,
    error: *mut u8,
    capacity: usize,
) -> usize {
    let request = unsafe { from_raw_parts(input, length) };
    let result = serde_json::from_slice::<MigrationCapture>(request)
        .map_err(Into::into)
        .and_then(|request| write_migration_capture(request, read));
    write_error(result, error, capacity)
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
