//! Select Blender viewport meshes and plan their material and topology tags.

use crate::{blender_json::return_plan, legacy_blender_surface::is_scene_background};
use serde::{Deserialize, Serialize};
use std::{
    collections::HashMap,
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

const UNASSIGNED: &str = "(none)";

#[derive(Deserialize)]
struct MaterialSlots {
    material: String,
    slots: Vec<Vec<Slot>>,
    fallback_name: Option<String>,
}

#[derive(Deserialize)]
struct Slot {
    address: [u64; 2],
    name: Option<String>,
}

#[derive(Serialize)]
struct MaterialTags<'a> {
    #[serde(rename = "sourceMaterial")]
    source_material: &'a str,
    #[serde(rename = "arachneTarget", skip_serializing_if = "Option::is_none")]
    target: Option<bool>,
}

#[derive(Serialize)]
#[serde(tag = "action", rename_all = "camelCase")]
enum SlotEdit<'a> {
    Tag {
        at: [usize; 2],
        tags: MaterialTags<'a>,
    },
    Assign {
        at: [usize; 2],
        source: Option<[usize; 2]>,
    },
}

#[derive(Serialize)]
struct SlotPlan<'a> {
    names: Vec<&'a str>,
    edits: Vec<SlotEdit<'a>>,
    fallback: Option<MaterialTags<'a>>,
}

impl MaterialSlots {
    fn plan(&self) -> Result<Option<SlotPlan<'_>>, &'static str> {
        let mut names = Vec::new();
        let mut edits = Vec::new();
        let mut fallback = None;
        let mut unassigned_material = None;
        let mut assigned = HashMap::new();
        for (mesh, slots) in self.slots.iter().enumerate() {
            for (index, slot) in slots.iter().enumerate() {
                let at = [mesh, index];
                // An earlier object may have filled this shared mesh-data slot.
                let name = assigned
                    .get(&slot.address)
                    .copied()
                    .or(slot.name.as_deref());
                names.push(name.unwrap_or(UNASSIGNED));
                if let Some(name) = name {
                    if name == UNASSIGNED {
                        unassigned_material = Some(at);
                    }
                    edits.push(SlotEdit::Tag {
                        at,
                        tags: MaterialTags {
                            source_material: name,
                            target: Some(name == self.material),
                        },
                    });
                } else {
                    let name = if unassigned_material.is_some() {
                        UNASSIGNED
                    } else {
                        let Some(name) = self.fallback_name.as_deref() else {
                            return Ok(None);
                        };
                        fallback = Some(MaterialTags {
                            source_material: UNASSIGNED,
                            target: None,
                        });
                        name
                    };
                    assigned.insert(slot.address, name);
                    edits.push(SlotEdit::Assign {
                        at,
                        source: unassigned_material,
                    });
                }
            }
        }
        if !names.contains(&self.material.as_str()) {
            return Err("Registered target material is absent from source scene");
        }
        Ok(Some(SlotPlan {
            names,
            edits,
            fallback,
        }))
    }
}

/// # Safety
/// Input contains length readable bytes. Size is writable and disjoint.
#[no_mangle]
pub unsafe extern "C" fn arachne_legacy_viewport_materials_v1(
    input: *const u8,
    length: usize,
    size: &mut usize,
) -> *mut u8 {
    let result = serde_json::from_slice::<MaterialSlots>(unsafe { from_raw_parts(input, length) })
        .map_err(|_| "旧视口材质槽数据无效")
        .and_then(|request| request.plan().map(|plan| serde_json::to_vec(&plan)));
    return_plan(result, size)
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
