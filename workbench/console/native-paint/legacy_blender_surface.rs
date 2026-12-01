//! Gather the legacy cache faces in Blender's triangle order.

use crate::{blender_json::return_plan, registration_surface::uv_in_range};
use serde::Deserialize;
use serde_json::json;
use std::{
    collections::{BTreeSet, HashMap},
    ffi::c_void,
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
    material_slots: *const i32,
}

#[repr(C)]
pub struct BlenderFaces {
    positions: *mut c_void,
    shading: *mut c_void,
    normals: *mut c_void,
    uv: *mut MaybeUninit<Uv>,
    uv_valid: *mut MaybeUninit<u8>,
    polygons: *mut MaybeUninit<i32>,
    objects: *mut MaybeUninit<i32>,
    materials: *mut c_void,
    face_count: usize,
}

#[derive(Deserialize)]
struct MaterialSlots {
    slots: Vec<Vec<Option<String>>>,
    guides: bool,
}

impl MaterialSlots {
    fn plan(self) -> serde_json::Value {
        let mut ids = HashMap::new();
        let mut names = Vec::new();
        let slots: Vec<Vec<_>> = self
            .slots
            .iter()
            .map(|mesh| {
                mesh.iter()
                    .map(|name| name.as_deref())
                    .chain([None])
                    .map(|name| match name {
                        None if self.guides => -1,
                        name => {
                            let name = name.unwrap_or("(none)");
                            *ids.entry(name).or_insert_with(|| {
                                let id = names.len() as i32;
                                names.push(name);
                                id
                            })
                        }
                    })
                    .collect()
            })
            .collect();
        json!({ "names": names, "slots": slots })
    }
}

/// # Safety
/// Input contains length readable bytes. Size is writable and disjoint.
#[no_mangle]
pub unsafe extern "C" fn arachne_blender_surface_materials_v1(
    input: *const u8,
    length: usize,
    size: &mut usize,
) -> *mut u8 {
    let result = serde_json::from_slice::<MaterialSlots>(unsafe { from_raw_parts(input, length) })
        .map_err(|_| "旧投影表面的材质槽无效")
        .map(|request| serde_json::to_vec(&request.plan()));
    return_plan(result, size)
}

#[repr(C)]
pub struct MaterialOrder {
    ids: *mut i32,
    used: *mut i32,
    count: usize,
    used_count: usize,
}

impl MaterialOrder {
    fn resolve(&mut self, slot: i32) -> i32 {
        debug_assert!((slot as usize) < self.count);
        let slot = slot as usize;
        // Each catalog entry can be recorded at most once.
        unsafe {
            let id = &mut *self.ids.add(slot);
            if *id < 0 {
                self.used.add(self.used_count).write(slot as i32);
                *id = self.used_count as i32;
                self.used_count += 1;
            }
            *id
        }
    }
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
/// Source buffers are aligned and initialized with the descriptor lengths.
/// Material slots include one fallback entry. Output buffers are disjoint and
/// have room for triangle_count entries. Provide an atlas material order with
/// initialized IDs and room for all catalog entries for f32/i16 atlas output.
/// Use a null order for f64/i32 guide output. Shading is paired with vertex normals.
#[no_mangle]
pub unsafe extern "C" fn arachne_collect_blender_faces_v2(
    mesh: &BlenderSurface,
    out: &mut BlenderFaces,
    object_id: i32,
    order: *mut MaterialOrder,
) -> bool {
    unsafe {
        if let Some(order) = order.as_mut() {
            collect_faces::<f32, i16>(mesh, out, object_id, Some(order))
        } else {
            collect_faces::<f64, i32>(mesh, out, object_id, None)
        }
    }
}

unsafe fn collect_faces<F: From<f32>, M: TryFrom<i32>>(
    mesh: &BlenderSurface,
    out: &mut BlenderFaces,
    object_id: i32,
    mut order: Option<&mut MaterialOrder>,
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
    let slots = unsafe { from_raw_parts(mesh.material_slots, mesh.slot_count + 1) };
    let positions = unsafe {
        from_raw_parts_mut(
            out.positions.cast::<MaybeUninit<[[F; 3]; 3]>>(),
            mesh.triangle_count,
        )
    };
    let shading = vertex_normals.map(|_| unsafe {
        from_raw_parts_mut(
            out.shading.cast::<MaybeUninit<[[F; 3]; 3]>>(),
            mesh.triangle_count,
        )
    });
    let normals = unsafe {
        from_raw_parts_mut(
            out.normals.cast::<MaybeUninit<[F; 3]>>(),
            mesh.triangle_count,
        )
    };
    let uv = unsafe { from_raw_parts_mut(out.uv, mesh.triangle_count) };
    let uv_valid = unsafe { from_raw_parts_mut(out.uv_valid, mesh.triangle_count) };
    let polygons = unsafe { from_raw_parts_mut(out.polygons, mesh.triangle_count) };
    let objects = unsafe { from_raw_parts_mut(out.objects, mesh.triangle_count) };
    let materials =
        unsafe { from_raw_parts_mut(out.materials.cast::<MaybeUninit<M>>(), mesh.triangle_count) };
    let mut face = 0;
    let mut shading = shading.zip(vertex_normals);

    for ((&vertices, &loops), &polygon) in vertex_ids.iter().zip(loop_ids).zip(polygon_ids) {
        let Some((triangle_uv, valid)) = triangle_uv(corners, loops) else {
            return false;
        };
        if !valid && order.is_some() {
            continue;
        }
        let (Some(triangle), Some(&normal)) = (
            triangle_points(points, vertices),
            polygon_normals.get(polygon as usize),
        ) else {
            return false;
        };
        let slot = slots[(polygon_slots[polygon as usize] as usize).min(mesh.slot_count)];
        let material_id = order
            .as_deref_mut()
            .map_or(slot, |order| order.resolve(slot));
        let Ok(material) = M::try_from(material_id) else {
            return false;
        };
        positions[face].write(triangle.map(|point| point.map(F::from)));
        if let Some((shading, vertex_normals)) = &mut shading {
            // Positions already validated the same vertex indices.
            shading[face].write(vertices.map(|index| vertex_normals[index as usize].map(F::from)));
        }
        normals[face].write(normal.map(F::from));
        uv[face].write(triangle_uv);
        uv_valid[face].write(u8::from(valid));
        polygons[face].write(polygon);
        objects[face].write(object_id);
        materials[face].write(material);
        face += 1;
    }
    out.face_count = face;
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
