//! Gather the legacy cache faces in Blender's triangle order.

use crate::{blender_json::return_plan, blender_model::transform_blender_surface, registration_surface::uv_in_range};
use serde::Deserialize;
use serde_json::json;
use std::{
    collections::{BTreeSet, HashMap},
    slice::{from_raw_parts, from_raw_parts_mut},
};

type Point = [f32; 3];
type Uv = [[f32; 2]; 3];
type Indices = [i32; 3];

pub(crate) fn is_scene_background(name: &str) -> bool {
    let lower = name.to_lowercase();
    ["ground", "floor", "backdrop"]
        .iter()
        .any(|prefix| lower.starts_with(prefix))
}

#[derive(Deserialize)]
pub(crate) struct SceneSelection {
    pub(crate) objects: Vec<String>,
    pub(crate) include_objects: Option<Vec<String>>,
    pub(crate) exclude_contains: Vec<String>,
    pub(crate) strict: Option<bool>,
}

impl SceneSelection {
    pub(crate) fn select(&self) -> Result<Vec<usize>, Vec<&str>> {
        let included: BTreeSet<_> = self
            .include_objects
            .as_deref()
            .unwrap_or_default()
            .iter()
            .map(String::as_str)
            .collect();
        if self.strict.unwrap_or(true) {
            let names: BTreeSet<_> = self.objects.iter().map(String::as_str).collect();
            let missing: Vec<_> = included.difference(&names).copied().collect();
            if !missing.is_empty() {
                return Err(missing);
            }
        }
        let selected: Vec<_> = self
            .objects
            .iter()
            .enumerate()
            .filter(|(_, name)| {
                (included.is_empty() || included.contains(name.as_str()))
                    && !self.exclude_contains.iter().any(|part| name.contains(part))
            })
            .map(|(index, _)| index)
            .collect();
        Ok(selected)
    }
}

/// # Safety
/// Input contains length readable bytes. Size is writable and disjoint.
#[no_mangle]
pub unsafe extern "C" fn arachne_blender_scene_selection_v1(
    input: *const u8,
    length: usize,
    size: &mut usize,
) -> *mut u8 {
    let result = serde_json::from_slice::<SceneSelection>(unsafe { from_raw_parts(input, length) })
        .map_err(|_| "旧投影场景的物体筛选设置无效")
        .map(|request| {
            serde_json::to_vec(&match request.select() {
                Ok(selected) => json!({ "selected": selected }),
                Err(missing) => json!({ "missing": missing }),
            })
        });
    return_plan(result, size)
}

#[repr(C)]
pub struct BlenderSurface {
    points: *mut Point,
    vertex_normals: *mut Point,
    vertex_count: usize,
    polygon_normals: *mut Point,
    polygon_slots: *const i32,
    polygon_count: usize,
    corners: *const [f32; 2],
    corner_count: usize,
    triangle_vertices: *const Indices,
    triangle_loops: *const Indices,
    triangle_polygons: *const i32,
    triangle_count: usize,
    world: [[f32; 4]; 4],
    signed_volume: f64,
}

#[derive(Deserialize)]
pub(crate) struct MeshSource {
    pub(crate) name: String,
    triangles: usize,
    slots: Vec<Option<String>>,
}

pub(crate) type ReadMesh = unsafe extern "C" fn(usize, *mut BlenderSurface) -> bool;

pub(crate) struct Faces<F, M> {
    pub(crate) positions: Vec<[[F; 3]; 3]>,
    pub(crate) shading: Vec<[[F; 3]; 3]>,
    pub(crate) normals: Vec<[F; 3]>,
    pub(crate) uv: Vec<Uv>,
    pub(crate) uv_valid: Vec<u8>,
    pub(crate) polygons: Vec<i32>,
    pub(crate) objects: Vec<i32>,
    pub(crate) materials: Vec<M>,
}

pub(crate) struct SceneFaces<'a, F, M> {
    pub(crate) faces: Faces<F, M>,
    pub(crate) materials: Vec<&'a str>,
    pub(crate) excluded: usize,
}

struct MaterialOrder {
    ids: Vec<i32>,
    used: Vec<usize>,
}

impl MaterialOrder {
    fn resolve(&mut self, slot: i32) -> i32 {
        let slot = slot as usize;
        let id = &mut self.ids[slot];
        if *id < 0 {
            *id = self.used.len() as i32;
            self.used.push(slot);
        }
        *id
    }
}

/// The callback provides typed Blender buffers valid until its next call.
pub(crate) unsafe fn collect_scene<F: From<f32>, M: TryFrom<i32>>(
    sources: &[MeshSource],
    read: ReadMesh,
    guides: bool,
) -> Result<SceneFaces<'_, F, M>, &'static str> {
    let count = sources.iter().map(|mesh| mesh.triangles).sum();
    let mut faces = Faces {
        positions: Vec::with_capacity(count),
        shading: Vec::with_capacity(if guides { count } else { 0 }),
        normals: Vec::with_capacity(count),
        uv: Vec::with_capacity(count),
        uv_valid: Vec::with_capacity(if guides { count } else { 0 }),
        polygons: Vec::with_capacity(count),
        objects: Vec::with_capacity(count),
        materials: Vec::with_capacity(count),
    };
    let mut catalog = HashMap::new();
    let mut names = Vec::new();
    let slots: Vec<Vec<i32>> = sources
        .iter()
        .map(|source| {
            source
                .slots
                .iter()
                .map(Option::as_deref)
                .chain([None])
                .map(|name| {
                    if name.is_none() && guides {
                        return -1;
                    }
                    let name = name.unwrap_or("(none)");
                    *catalog.entry(name).or_insert_with(|| {
                        let id = names.len() as i32;
                        names.push(name);
                        id
                    })
                })
                .collect()
        })
        .collect();
    let mut order = (!guides).then(|| MaterialOrder {
        ids: vec![-1; names.len()],
        used: Vec::with_capacity(names.len()),
    });
    for (index, (source, slots)) in sources.iter().zip(&slots).enumerate() {
        if source.triangles == 0 {
            continue;
        }
        let mut mesh = std::mem::MaybeUninit::<BlenderSurface>::uninit();
        if !unsafe { read(index, mesh.as_mut_ptr()) } {
            return Err("无法读取 Blender 网格缓冲区");
        }
        let mesh = unsafe { mesh.assume_init() };
        if source.triangles != mesh.triangle_count || guides == mesh.vertex_normals.is_null() {
            return Err("Blender 网格与三角面捕获范围不一致");
        }
        // The adapter provides detached RNA buffers. Convert each vertex and
        // normal once before expanding the indexed geometry into faces.
        unsafe { transform_mesh(&mesh) }.ok_or("Blender 物体变换无法用于法线计算")?;
        unsafe { collect_faces(&mesh, &mut faces, index as i32, slots, order.as_mut()) }
            .ok_or("三角面的网格、UV 或材质索引无效")?;
    }
    unsafe { read(sources.len(), std::ptr::null_mut()) };
    let used = faces.positions.len();
    if used == 0 {
        return Err(if guides {
            "No triangles"
        } else {
            "No valid UV triangles in the 0–1 tile"
        });
    }
    let materials = match order {
        Some(order) => order.used.into_iter().map(|index| names[index]).collect(),
        None => names,
    };
    Ok(SceneFaces {
        faces,
        materials,
        excluded: count - used,
    })
}

unsafe fn transform_mesh(mesh: &BlenderSurface) -> Option<()> {
    let points = unsafe { from_raw_parts_mut(mesh.points, mesh.vertex_count) };
    let polygon_normals = unsafe { from_raw_parts_mut(mesh.polygon_normals, mesh.polygon_count) };
    let vertex_normals = if mesh.vertex_normals.is_null() {
        &mut []
    } else {
        unsafe { from_raw_parts_mut(mesh.vertex_normals, mesh.vertex_count) }
    };
    transform_blender_surface(&mesh.world, mesh.signed_volume, points, polygon_normals, vertex_normals)
}

fn triangle_points<T: Copy>(values: &[T], [a, b, c]: Indices) -> Option<[T; 3]> {
    Some([
        *values.get(a as usize)?,
        *values.get(b as usize)?,
        *values.get(c as usize)?,
    ])
}

fn triangle_uv(corners: &[[f32; 2]], loops: Indices) -> Option<(Uv, bool)> {
    let uv = triangle_points(corners, loops)?;
    let valid = uv_in_range(uv.map(|point| point.map(f64::from)));
    Some((uv, valid))
}

unsafe fn mesh_slice<T>(_mesh: &BlenderSurface, pointer: *const T, count: usize) -> &[T] {
    if count == 0 {
        &[]
    } else {
        unsafe { from_raw_parts(pointer, count) }
    }
}

unsafe fn collect_faces<F: From<f32>, M: TryFrom<i32>>(
    mesh: &BlenderSurface,
    out: &mut Faces<F, M>,
    object_id: i32,
    slots: &[i32],
    mut order: Option<&mut MaterialOrder>,
) -> Option<()> {
    let points = unsafe { mesh_slice(mesh, mesh.points, mesh.vertex_count) };
    let vertex_normals = (!mesh.vertex_normals.is_null())
        .then(|| unsafe { mesh_slice(mesh, mesh.vertex_normals, mesh.vertex_count) });
    let polygon_normals = unsafe { mesh_slice(mesh, mesh.polygon_normals, mesh.polygon_count) };
    let polygon_slots = unsafe { mesh_slice(mesh, mesh.polygon_slots, mesh.polygon_count) };
    let corners = unsafe { mesh_slice(mesh, mesh.corners, mesh.corner_count) };
    let vertex_ids = unsafe { mesh_slice(mesh, mesh.triangle_vertices, mesh.triangle_count) };
    let loop_ids = unsafe { mesh_slice(mesh, mesh.triangle_loops, mesh.triangle_count) };
    let polygon_ids = unsafe { mesh_slice(mesh, mesh.triangle_polygons, mesh.triangle_count) };

    for ((&vertices, &loops), &polygon) in vertex_ids.iter().zip(loop_ids).zip(polygon_ids) {
        let (triangle_uv, valid) = triangle_uv(corners, loops)?;
        if !valid && order.is_some() {
            continue;
        }
        let triangle = triangle_points(points, vertices)?;
        let normal = *polygon_normals.get(polygon as usize)?;
        let slot = slots[(polygon_slots[polygon as usize] as usize).min(slots.len() - 1)];
        let material_id = order
            .as_deref_mut()
            .map_or(slot, |order| order.resolve(slot));
        let material = M::try_from(material_id).ok()?;
        out.positions.push(triangle.map(|point| point.map(F::from)));
        if let Some(vertex_normals) = vertex_normals {
            out.shading
                .push(vertices.map(|index| vertex_normals[index as usize].map(F::from)));
            out.uv_valid.push(u8::from(valid));
        }
        out.normals.push(normal.map(F::from));
        out.uv.push(triangle_uv);
        out.polygons.push(polygon);
        out.objects.push(object_id);
        out.materials.push(material);
    }
    Some(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn blender_triangle_uvs_keep_corner_order_and_reject_invalid_tiles() {
        let uv = [
            [-0.0, 1.0],
            [0.0, 0.0],
            [0.7, 0.3],
            [1.01, 0.0],
            [f32::NAN, 0.0],
        ];
        let (first, valid) = triangle_uv(&uv, [2, 0, 1]).unwrap();
        assert!(valid);
        assert_eq!(first, [uv[2], uv[0], uv[1]]);
        assert_eq!(first[1][0].to_bits(), (-0.0_f32).to_bits());
        assert!(!triangle_uv(&uv, [2, 3, 0]).unwrap().1);
        assert!(!triangle_uv(&uv, [4, 1, 2]).unwrap().1);
        assert!(triangle_uv(&uv, [2, -1, 0]).is_none());
    }
}
