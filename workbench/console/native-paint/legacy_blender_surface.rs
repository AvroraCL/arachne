//! Gather the legacy cache faces in Blender's triangle order.

use crate::{blender_json::return_plan, registration_surface::uv_in_range};
use serde::Deserialize;
use serde_json::json;
use std::{
    collections::BTreeSet,
    mem::MaybeUninit,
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
struct SceneSelection {
    objects: Vec<String>,
    include_objects: Option<Vec<String>>,
    exclude_contains: Vec<String>,
    strict: Option<bool>,
}

impl SceneSelection {
    fn plan(self) -> serde_json::Value {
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
                return json!({ "missing": missing });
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
        json!({ "selected": selected })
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
        .map(|request| serde_json::to_vec(&request.plan()));
    return_plan(result, size)
}

#[repr(C)]
pub struct BlenderSurface {
    points: *const Point,
    vertex_normals: *const Point,
    vertex_count: usize,
    polygon_normals: *const Point,
    polygon_slots: *const i32,
    polygon_count: usize,
    corners: *const [f32; 2],
    corner_count: usize,
    triangle_vertices: *const Indices,
    triangle_loops: *const Indices,
    triangle_polygons: *const i32,
    triangle_count: usize,
    slot_count: usize,
}

#[repr(C)]
pub struct BlenderFaces {
    positions: *mut MaybeUninit<[Point; 3]>,
    shading: *mut MaybeUninit<[Point; 3]>,
    normals: *mut MaybeUninit<Point>,
    uv: *mut MaybeUninit<Uv>,
    uv_valid: *mut MaybeUninit<u8>,
    polygons: *mut MaybeUninit<i32>,
    material_indices: *mut MaybeUninit<i32>,
    used_slots: *mut MaybeUninit<i32>,
    face_count: usize,
    used_count: usize,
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

/// # Safety
/// Source buffers are aligned, initialized, and have the corresponding counts
/// in the descriptor. The vertex normals and shading pointers may both be null.
/// Output buffers are writable and disjoint, with room for triangle_count
/// entries each, except used_slots which has slot_count + 1 entries.
#[no_mangle]
pub unsafe extern "C" fn arachne_collect_blender_faces_v1(
    mesh: &BlenderSurface,
    out: &mut BlenderFaces,
    keep_outside_uv: bool,
) -> bool {
    let points = unsafe { from_raw_parts(mesh.points, mesh.vertex_count) };
    let vertex_normals = (!mesh.vertex_normals.is_null())
        .then(|| unsafe { from_raw_parts(mesh.vertex_normals, mesh.vertex_count) });
    let polygon_normals = unsafe { from_raw_parts(mesh.polygon_normals, mesh.polygon_count) };
    let polygon_slots = unsafe { from_raw_parts(mesh.polygon_slots, mesh.polygon_count) };
    let corners = unsafe { from_raw_parts(mesh.corners, mesh.corner_count) };
    let vertex_ids = unsafe { from_raw_parts(mesh.triangle_vertices, mesh.triangle_count) };
    let loop_ids = unsafe { from_raw_parts(mesh.triangle_loops, mesh.triangle_count) };
    let polygon_ids = unsafe { from_raw_parts(mesh.triangle_polygons, mesh.triangle_count) };
    let positions = unsafe { from_raw_parts_mut(out.positions, mesh.triangle_count) };
    let shading =
        vertex_normals.map(|_| unsafe { from_raw_parts_mut(out.shading, mesh.triangle_count) });
    let normals = unsafe { from_raw_parts_mut(out.normals, mesh.triangle_count) };
    let uv = unsafe { from_raw_parts_mut(out.uv, mesh.triangle_count) };
    let uv_valid = unsafe { from_raw_parts_mut(out.uv_valid, mesh.triangle_count) };
    let polygons = unsafe { from_raw_parts_mut(out.polygons, mesh.triangle_count) };
    let material_indices = unsafe { from_raw_parts_mut(out.material_indices, mesh.triangle_count) };
    let used_slots = unsafe { from_raw_parts_mut(out.used_slots, mesh.slot_count + 1) };
    let mut seen = vec![-1; used_slots.len()];
    let (mut face, mut used) = (0, 0);
    let mut shading = shading.zip(vertex_normals);

    for ((&vertices, &loops), &polygon) in vertex_ids.iter().zip(loop_ids).zip(polygon_ids) {
        let Some((triangle_uv, valid)) = triangle_uv(corners, loops) else {
            return false;
        };
        if !valid && !keep_outside_uv {
            continue;
        }
        let (Some(triangle), Some(&normal)) = (
            triangle_points(points, vertices),
            polygon_normals.get(polygon as usize),
        ) else {
            return false;
        };
        let slot = (polygon_slots[polygon as usize] as usize).min(mesh.slot_count);
        if seen[slot] < 0 {
            seen[slot] = used as i32;
            used_slots[used].write(slot as i32);
            used += 1;
        }
        positions[face].write(triangle);
        if let Some((shading, vertex_normals)) = &mut shading {
            // Positions already validated the same vertex indices.
            shading[face].write(vertices.map(|index| vertex_normals[index as usize]));
        }
        normals[face].write(normal);
        uv[face].write(triangle_uv);
        uv_valid[face].write(u8::from(valid));
        polygons[face].write(polygon);
        material_indices[face].write(seen[slot]);
        face += 1;
    }
    out.face_count = face;
    out.used_count = used;
    true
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
