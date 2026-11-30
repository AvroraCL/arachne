//! Select Blender viewport meshes and plan their material and topology tags.

use crate::{blender_json::return_plan, legacy_blender_surface::is_scene_background};
use serde::{Deserialize, Serialize};
use std::{
    mem::MaybeUninit,
    slice::{from_raw_parts, from_raw_parts_mut},
};

#[derive(Deserialize)]
struct Mesh {
    name: String,
    vertices: usize,
    empty_slots: Vec<usize>,
}

#[derive(Serialize)]
struct Plan {
    meshes: Vec<usize>,
    vertex_count: usize,
    empty_slots: Vec<[usize; 2]>,
}

fn plan(meshes: Vec<Mesh>) -> Result<Plan, &'static str> {
    let mut plan = Plan {
        meshes: Vec::new(),
        vertex_count: 0,
        empty_slots: Vec::new(),
    };
    for (index, mesh) in meshes.into_iter().enumerate() {
        if is_scene_background(&mesh.name) {
            continue;
        }
        plan.meshes.push(index);
        plan.vertex_count += mesh.vertices;
        plan.empty_slots
            .extend(mesh.empty_slots.into_iter().map(|slot| [index, slot]));
    }
    if plan.meshes.is_empty() {
        return Err("Source scene contains no model meshes");
    }
    Ok(plan)
}

/// # Safety
/// Input contains length readable bytes. Size is writable and disjoint.
#[no_mangle]
pub unsafe extern "C" fn arachne_legacy_viewport_scene_v1(
    input: *const u8,
    length: usize,
    size: &mut usize,
) -> *mut u8 {
    let result = serde_json::from_slice::<Vec<Mesh>>(unsafe { from_raw_parts(input, length) })
        .map_err(|_| "旧视口场景数据无效")
        .and_then(plan)
        .map(|value| serde_json::to_vec(&value));
    return_plan(result, size)
}

/// # Safety
/// Destination is aligned writable storage for count floats.
#[no_mangle]
pub unsafe extern "C" fn arachne_blender_topology_ids_v1(
    destination: *mut MaybeUninit<f32>,
    count: usize,
) {
    for (id, value) in unsafe { from_raw_parts_mut(destination, count) }
        .iter_mut()
        .enumerate()
    {
        value.write(id as f32);
    }
}
