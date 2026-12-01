//! Produce the legacy viewport and topology GLBs through Blender's in-process API.

use crate::{
    blender_api::{Api, Name, Object, Result},
    blender_uv_fingerprint::write_stream,
    glb_surface_cache::{read_json, write_json},
    legacy_viewport_scene::{
        self, Annotation, MaterialSlots, MaterialTags, Mesh, Slot, SlotEdit, TopologySource,
    },
    registration_cache::write_error,
};
use serde::Deserialize;
use serde_json::json;
use std::{
    ffi::{c_void, CStr},
    fs,
    path::{Path, PathBuf},
};

#[derive(Deserialize)]
struct Config {
    source: String,
    annotated: Option<PathBuf>,
    out: Option<PathBuf>,
    material: Option<String>,
}

pub(crate) fn meshes<'py>(scene: &Object<'py>) -> Result<Vec<Object<'py>>> {
    let mut meshes = Vec::new();
    for object in scene.attr(c"objects")?.items()? {
        if object.attr(c"type")?.text()? == "MESH" {
            meshes.push(object);
        }
    }
    Ok(meshes)
}

fn inspect(mesh: &Object<'_>, topology: bool) -> Result<Mesh> {
    let data = mesh.attr(c"data")?;
    let mut empty_slots = Vec::new();
    let topology = if topology {
        for (index, slot) in mesh
            .attr(c"material_slots")?
            .items()?
            .into_iter()
            .enumerate()
        {
            if !slot.attr(c"material")?.truth()? {
                empty_slots.push(index);
            }
        }
        Some(TopologySource {
            data: data.pointer()?,
            polygons: data.attr(c"polygons")?.len()?,
        })
    } else {
        None
    };
    Ok(Mesh {
        name: mesh.attr(c"name")?.text()?.to_owned(),
        vertices: data.attr(c"vertices")?.len()?,
        empty_slots,
        topology,
    })
}

fn fallback_material<'py>(api: &'py Api, bpy: &Object<'py>) -> Result<Object<'py>> {
    let fallback = bpy
        .attr(c"data")?
        .attr(c"materials")?
        .method(c"new", &[&api.string("Unassigned viewport material")?])?;
    fallback.set(c"use_nodes", &api.boolean(true)?)?;
    Ok(fallback)
}

fn tag(api: &Api, material: &Object<'_>, tags: MaterialTags<'_>) -> Result<()> {
    material.set_item(
        &api.string("sourceMaterial")?,
        &api.string(tags.source_material)?,
    )?;
    if let Some(target) = tags.target {
        material.set_item(&api.string("arachneTarget")?, &api.boolean(target)?)?;
    }
    Ok(())
}

fn slots(mesh: &Object<'_>, slots: &[Object<'_>]) -> Result<Vec<Slot>> {
    let data = mesh.attr(c"data")?;
    slots
        .iter()
        .enumerate()
        .map(|(index, slot)| {
            let owner = if slot.attr(c"link")?.text()? == "DATA" {
                &data
            } else {
                mesh
            };
            let material = slot.attr(c"material")?;
            let name = if material.truth()? {
                Some(material.attr(c"name")?.text()?.to_owned())
            } else {
                None
            };
            Ok(Slot {
                address: [owner.pointer()?, index as u64],
                name,
            })
        })
        .collect()
}

fn apply_materials<'py>(
    api: &'py Api,
    bpy: &Object<'py>,
    meshes: &[Object<'py>],
    material: String,
) -> Result<Vec<String>> {
    let slots_by_mesh = meshes
        .iter()
        .map(|mesh| mesh.attr(c"material_slots")?.items())
        .collect::<Result<Vec<_>>>()?;
    let records = meshes
        .iter()
        .zip(&slots_by_mesh)
        .map(|(mesh, group)| slots(mesh, group))
        .collect::<Result<Vec<_>>>()?;
    let mut request = MaterialSlots {
        material,
        slots: records,
        fallback_name: None,
    };
    let mut fallback = None;
    let plan = match request.plan()? {
        Some(plan) => plan,
        None => {
            let material = fallback_material(api, bpy)?;
            request.fallback_name = Some(material.attr(c"name")?.text()?.to_owned());
            fallback = Some(material);
            request.plan()?.ok_or("旧视口缺少备用材质")?
        }
    };
    if let Some(tags) = plan.fallback {
        tag(api, fallback.as_ref().ok_or("旧视口缺少备用材质")?, tags)?;
    }
    for edit in plan.edits {
        match edit {
            SlotEdit::Tag {
                at: [mesh, slot],
                tags,
            } => {
                tag(api, &slots_by_mesh[mesh][slot].attr(c"material")?, tags)?;
            }
            SlotEdit::Assign {
                at: [mesh, slot],
                source,
            } => {
                let assigned;
                let material = if let Some([source_mesh, source_slot]) = source {
                    assigned = slots_by_mesh[source_mesh][source_slot].attr(c"material")?;
                    &assigned
                } else {
                    fallback.as_ref().ok_or("旧视口缺少备用材质")?
                };
                slots_by_mesh[mesh][slot].set(c"material", material)?;
            }
        }
    }
    Ok(plan.names.into_iter().map(str::to_owned).collect())
}

fn annotate(api: &Api, meshes: &[Object<'_>], annotations: Vec<Annotation>) -> Result<()> {
    let mut ids = Vec::new();
    let kind = api.string("FLOAT")?;
    for entry in annotations {
        let attrs = meshes[entry.mesh].attr(c"data")?.attr(c"attributes")?;
        for spec in entry.attributes {
            let attribute = attrs.method(
                c"new",
                &[&api.string(spec.name)?, &kind, &api.string(spec.domain)?],
            )?;
            ids.try_reserve_exact(spec.count.saturating_sub(ids.len()))?;
            ids.clear();
            ids.extend((0..spec.count).map(|id| id as f32));
            attribute.attr(c"data")?.write_floats("value", &mut ids)?;
        }
    }
    Ok(())
}

fn export(
    api: &Api,
    bpy: &Object<'_>,
    output: &Path,
    meshes: &[Object<'_>],
    topology: bool,
) -> Result<()> {
    let ops = bpy.attr(c"ops")?;
    ops.attr(c"object")?
        .attr(c"select_all")?
        .call(&[], &[(c"action", &api.string("DESELECT")?)])?;
    let no = api.boolean(false)?;
    let yes = api.boolean(true)?;
    for mesh in meshes {
        mesh.method(c"hide_set", &[&no])?;
        mesh.method(c"select_set", &[&yes])?;
    }
    bpy.attr(c"context")?
        .attr(c"view_layer")?
        .attr(c"objects")?
        .set(c"active", &meshes[0])?;
    let file = api.string(output.to_str().ok_or("旧视口导出路径无效")?)?;
    ops.attr(c"export_scene")?.attr(c"gltf")?.call(
        &[],
        &[
            (c"filepath", &file),
            (c"export_format", &api.string("GLB")?),
            (c"use_selection", &yes),
            (c"export_texcoords", &yes),
            (c"export_normals", &yes),
            (c"export_cameras", &no),
            (c"export_lights", &no),
            (c"export_animations", &no),
            (c"export_apply", &no),
            (
                if topology {
                    c"export_attributes"
                } else {
                    c"export_extras"
                },
                &yes,
            ),
        ],
    )?;
    Ok(())
}

fn run(api: &Api, request: &Path) -> Result<()> {
    let Config {
        source,
        annotated,
        out,
        material,
    } = read_json(request)?;
    let bpy = api.import(c"bpy")?;
    let scene = open_scene(api, &bpy, &source)?;
    if let Some(target) = annotated {
        let (meshes, _) = prepare_meshes(api, &bpy, &scene, true)?;
        return export(api, &bpy, &target, &meshes, true);
    }
    export_viewport(
        api,
        &bpy,
        &scene,
        &out.ok_or("缺少旧视口输出目录")?,
        material.ok_or("缺少登记的目标材质")?,
    )
}

pub(crate) fn open_scene<'py>(
    api: &'py Api,
    bpy: &Object<'py>,
    source: &str,
) -> Result<Object<'py>> {
    bpy.attr(c"ops")?
        .attr(c"wm")?
        .attr(c"open_mainfile")?
        .call(
            &[],
            &[
                (c"filepath", &api.string(source)?),
                (c"load_ui", &api.boolean(false)?),
            ],
        )?;
    bpy.attr(c"context")?.attr(c"scene")
}

fn prepare_meshes<'py>(
    api: &'py Api,
    bpy: &Object<'py>,
    scene: &Object<'py>,
    topology: bool,
) -> Result<(Vec<Object<'py>>, usize)> {
    let objects = meshes(scene)?;
    let plan = legacy_viewport_scene::plan(
        objects
            .iter()
            .map(|mesh| inspect(mesh, topology))
            .collect::<Result<_>>()?,
    )?;
    if !plan.empty_slots.is_empty() {
        let fallback = fallback_material(api, bpy)?;
        let values = api.json()?;
        for [mesh, slot] in plan.empty_slots {
            objects[mesh]
                .attr(c"material_slots")?
                .item(&values.encode(&slot)?)?
                .set(c"material", &fallback)?;
        }
    }
    annotate(api, &objects, plan.annotations)?;
    let meshes: Vec<_> = plan
        .meshes
        .into_iter()
        .map(|index| objects[index].share())
        .collect();
    Ok((meshes, plan.vertex_count))
}

pub(crate) fn export_viewport<'py>(
    api: &'py Api,
    bpy: &Object<'py>,
    scene: &Object<'py>,
    out: &Path,
    material: String,
) -> Result<()> {
    let (meshes, vertices) = prepare_meshes(api, bpy, scene, false)?;
    fs::create_dir_all(&out)?;
    write_stream(api, &meshes, &out.join("viewport-uv-before.bin"))?;
    let names = apply_materials(api, bpy, &meshes, material)?;
    export(api, bpy, &out.join("model.glb"), &meshes, false)?;
    write_stream(api, &meshes, &out.join("viewport-uv-after.bin"))?;
    write_json(
        &out.join("viewport-scene.json"),
        json!({
            "mesh_count": meshes.len(), "vertex_count": vertices, "material_slots": names,
        }),
    )?;
    Ok(())
}

/// # Safety
/// Called with the GIL held and a live CPython handle. Path is a readable
/// NUL-terminated UTF-8 string. Error is writable for the stated capacity.
#[no_mangle]
pub unsafe extern "C" fn arachne_blender_export_viewport_v1(
    python: *mut c_void,
    path: Name,
    error: *mut u8,
    capacity: usize,
) -> usize {
    let result = (|| {
        let api = unsafe { Api::load(python) }?;
        let path = unsafe { CStr::from_ptr(path) }.to_str()?;
        let result = run(&api, Path::new(path));
        if api.error_pending() {
            return Ok(());
        }
        result
    })();
    write_error(result, error, capacity)
}
