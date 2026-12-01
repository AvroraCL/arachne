//! Select Blender viewport meshes and plan their material and topology tags.

use crate::legacy_blender_surface::is_scene_background;
use std::collections::{HashMap, HashSet};

pub(crate) struct Mesh {
    pub(crate) name: String,
    pub(crate) vertices: usize,
    pub(crate) empty_slots: Vec<usize>,
    pub(crate) topology: Option<TopologySource>,
}

pub(crate) struct TopologySource {
    pub(crate) data: u64,
    pub(crate) polygons: usize,
}

pub(crate) struct Attribute {
    pub(crate) name: &'static str,
    pub(crate) domain: &'static str,
    pub(crate) count: usize,
}

pub(crate) struct Annotation {
    pub(crate) mesh: usize,
    pub(crate) attributes: [Attribute; 2],
}

pub(crate) struct Plan {
    pub(crate) meshes: Vec<usize>,
    pub(crate) vertex_count: usize,
    pub(crate) empty_slots: Vec<[usize; 2]>,
    pub(crate) annotations: Vec<Annotation>,
}

pub(crate) fn plan(meshes: Vec<Mesh>) -> Result<Plan, &'static str> {
    let mut plan = Plan {
        meshes: Vec::new(),
        vertex_count: 0,
        empty_slots: Vec::new(),
        annotations: Vec::new(),
    };
    let mut shared = HashSet::new();
    for (index, mesh) in meshes.into_iter().enumerate() {
        if is_scene_background(&mesh.name) {
            continue;
        }
        plan.meshes.push(index);
        plan.vertex_count += mesh.vertices;
        plan.empty_slots
            .extend(mesh.empty_slots.into_iter().map(|slot| [index, slot]));
        if let Some(source) = mesh
            .topology
            .filter(|source| source.polygons > 0 && shared.insert(source.data))
        {
            plan.annotations.push(Annotation {
                mesh: index,
                attributes: [
                    Attribute {
                        name: "_arachne_vertex",
                        domain: "POINT",
                        count: mesh.vertices,
                    },
                    Attribute {
                        name: "_arachne_polygon",
                        domain: "FACE",
                        count: source.polygons,
                    },
                ],
            });
        }
    }
    if plan.meshes.is_empty() {
        return Err("Source scene contains no model meshes");
    }
    Ok(plan)
}

const UNASSIGNED: &str = "(none)";

pub(crate) struct MaterialSlots {
    pub(crate) material: String,
    pub(crate) slots: Vec<Vec<Slot>>,
    pub(crate) fallback_name: Option<String>,
}

pub(crate) struct Slot {
    pub(crate) address: [u64; 2],
    pub(crate) name: Option<String>,
}

pub(crate) struct MaterialTags<'a> {
    pub(crate) source_material: &'a str,
    pub(crate) target: Option<bool>,
}

pub(crate) enum SlotEdit<'a> {
    Tag {
        at: [usize; 2],
        tags: MaterialTags<'a>,
    },
    Assign {
        at: [usize; 2],
        source: Option<[usize; 2]>,
    },
}

pub(crate) struct SlotPlan<'a> {
    pub(crate) names: Vec<&'a str>,
    pub(crate) edits: Vec<SlotEdit<'a>>,
    pub(crate) fallback: Option<MaterialTags<'a>>,
}

impl MaterialSlots {
    pub(crate) fn plan(&self) -> Result<Option<SlotPlan<'_>>, &'static str> {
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
