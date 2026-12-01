//! Read the original mesh, UVs and visibility from Blender into the Rust cache builder.

use crate::{
    blender_api::{Api, Name, Object, Result},
    blender_scene_bounds::rows,
    blender_uv_fingerprint::{uv_values, write_stream},
    blender_viewport_export::{meshes, open_scene},
    glb_surface_cache::read_json,
    legacy_blender_surface::{BlenderSurface, MeshSource, SceneSelection},
    legacy_surface_capture::{write_capture, Capture},
    legacy_visibility::RayHit,
    registration_cache::write_error,
};
use serde::Deserialize;
use std::{
    collections::HashMap,
    ffi::{c_void, CStr},
    io::{self, Write},
    path::{Path, PathBuf},
    time::Instant,
};

#[derive(Deserialize)]
struct Settings {
    model: PathBuf,
    include_objects: Option<Vec<String>>,
    exclude_contains: Vec<String>,
    uv_layer: String,
    normal_policy: String,
}

fn ray_queries<'py>(
    api: &'py Api,
    bpy: &Object<'py>,
    scene: &Object<'py>,
) -> Result<impl FnMut(usize, [f32; 3], [f32; 3]) -> Result<Option<RayHit>> + 'py> {
    let graph = bpy
        .attr(c"context")?
        .method(c"evaluated_depsgraph_get", &[])?;
    let cast = scene.attr(c"ray_cast")?;
    let vector = api.import(c"mathutils")?.attr(c"Vector")?;
    let none = api.import(c"builtins")?.attr(c"None")?;
    let mut directions = HashMap::new();
    Ok(move |view, origin, direction| {
        use std::collections::hash_map::Entry;
        let direction = match directions.entry(view) {
            Entry::Occupied(entry) => entry.into_mut(),
            Entry::Vacant(entry) => entry.insert(vector.call(&[&api.point(direction)?], &[])?),
        };
        let start = vector.call(&[&api.point(origin)?], &[])?;
        let result = cast.call(&[&graph, &start, direction], &[])?;
        if !result.index(0)?.truth()? {
            return Ok(None);
        }
        let object = result.index(4)?;
        Ok(Some(RayHit {
            object: if object.raw() == none.raw() {
                0
            } else {
                object.pointer()?
            },
            polygon: i32::try_from(result.index(3)?.signed()?)?,
        }))
    })
}

fn float_rows<const N: usize>(object: &Object<'_>, name: &str) -> Result<Vec<[f32; N]>> {
    let len = object.len()?;
    let mut rows = Vec::new();
    rows.try_reserve_exact(len)?;
    rows.resize(len, [0.; N]);
    object.read_floats(name, rows.as_flattened_mut())?;
    Ok(rows)
}

fn index_rows<const N: usize>(object: &Object<'_>, name: &str) -> Result<Vec<[u32; N]>> {
    let len = object.len()?;
    let mut rows = Vec::new();
    rows.try_reserve_exact(len)?;
    rows.resize(len, [0; N]);
    object.read_indices(name, rows.as_flattened_mut())?;
    Ok(rows)
}

fn indices(object: &Object<'_>, name: &str) -> Result<Vec<u32>> {
    let len = object.len()?;
    let mut rows = Vec::new();
    rows.try_reserve_exact(len)?;
    rows.resize(len, 0);
    object.read_indices(name, &mut rows)?;
    Ok(rows)
}

fn signed_mesh_volume(api: &Api, mesh: &Object<'_>) -> Result<f64> {
    let bmesh = api.import(c"bmesh")?.method(c"new", &[])?;
    bmesh.method(c"from_mesh", &[mesh])?;
    let volume = bmesh
        .attr(c"calc_volume")?
        .call(&[], &[(c"signed", &api.boolean(true)?)])?
        .float()?;
    bmesh.method(c"free", &[])?;
    Ok(volume)
}

fn buffers(
    api: &Api,
    object: &Object<'_>,
    layer: &Object<'_>,
    guides: bool,
    volume: bool,
) -> Result<BlenderSurface> {
    let mesh = object.attr(c"data")?;
    let vertices = mesh.attr(c"vertices")?;
    let polygons = mesh.attr(c"polygons")?;
    let triangles = mesh.attr(c"loop_triangles")?;
    let (uv, property) = uv_values(api, layer)?;
    Ok(BlenderSurface {
        points: float_rows(&vertices, "co")?,
        vertex_normals: guides
            .then(|| float_rows(&vertices, "normal"))
            .transpose()?,
        polygon_normals: float_rows(&polygons, "normal")?,
        polygon_slots: indices(&polygons, "material_index")?,
        corners: float_rows(&uv, property)?,
        triangle_vertices: index_rows(&triangles, "vertices")?,
        triangle_loops: index_rows(&triangles, "loops")?,
        triangle_polygons: indices(&triangles, "polygon_index")?,
        world: rows(&object.attr(c"matrix_world")?)?,
        signed_volume: if volume {
            signed_mesh_volume(api, &mesh)?
        } else {
            0.
        },
    })
}

fn source_meshes<'py>(
    api: &'py Api,
    objects: &[Object<'py>],
    names: &[String],
    uv_name: &str,
    guides: bool,
) -> Result<(Vec<Object<'py>>, Vec<MeshSource>)> {
    let none = api.import(c"builtins")?.attr(c"None")?;
    let mut layers = Vec::new();
    let mut sources = Vec::new();
    for (obj, name) in objects.iter().zip(names) {
        if guides {
            for modifier in obj.attr(c"modifiers")?.items()? {
                if modifier.attr(c"show_viewport")?.truth()? {
                    return Err(format!(
                        "Apply geometry modifiers/instances in a separate asset copy first: {name}"
                    )
                    .into());
                }
            }
            if obj.attr(c"instance_type")?.text()? != "NONE" {
                return Err(format!(
                    "Apply geometry modifiers/instances in a separate asset copy first: {name}"
                )
                .into());
            }
        }
        let mesh = obj.attr(c"data")?;
        let uv = mesh.attr(c"uv_layers")?;
        let layer = if uv_name == "active" {
            uv.attr(c"active")?
        } else {
            uv.method(c"get", &[&api.string(uv_name)?])?
        };
        if layer.raw() == none.raw() {
            return Err(format!("Missing UV layer: {name}").into());
        }
        mesh.method(c"calc_loop_triangles", &[])?;
        let slots = obj
            .attr(c"material_slots")?
            .items()?
            .iter()
            .map(|entry| {
                let material = entry.attr(c"material")?;
                if material.raw() == none.raw() {
                    Ok(None)
                } else {
                    Ok(Some(material.attr(c"name")?.text()?.to_owned()))
                }
            })
            .collect::<Result<_>>()?;
        layers.push(layer);
        sources.push(MeshSource {
            name: name.clone(),
            triangles: mesh.attr(c"loop_triangles")?.len()?,
            slots,
        });
    }
    Ok((layers, sources))
}

pub(crate) fn capture_scene(api: &Api, folder: &Path, guides: bool) -> Result<()> {
    let settings: Settings = read_json(&folder.join("resolved_config.json"))?;
    let start = Instant::now();
    let bpy = api.import(c"bpy")?;
    let model = settings.model.to_str().ok_or("旧版表面模型路径无效")?;
    let ext = settings
        .model
        .extension()
        .and_then(|ext| ext.to_str())
        .unwrap_or("");
    let scene = if ext.eq_ignore_ascii_case("obj") {
        let wm = bpy.attr(c"ops")?.attr(c"wm")?;
        wm.attr(c"read_factory_settings")?
            .call(&[], &[(c"use_empty", &api.boolean(true)?)])?;
        wm.attr(c"obj_import")?
            .call(&[], &[(c"filepath", &api.string(model)?)])?;
        bpy.attr(c"context")?.attr(c"scene")?
    } else if guides || ext.eq_ignore_ascii_case("blend") {
        open_scene(api, &bpy, model)?
    } else {
        return Err("Supported model formats: .obj and .blend".into());
    };
    let objects = meshes(&scene)?;
    let selection = SceneSelection {
        objects: objects
            .iter()
            .map(|obj| Ok(obj.attr(c"name")?.text()?.to_owned()))
            .collect::<Result<_>>()?,
        include_objects: settings.include_objects,
        exclude_contains: settings.exclude_contains,
        strict: None,
    };
    let selected = selection
        .select()
        .map_err(|missing| format!("缺少指定的物体：{}", missing.join(", ")))?;
    if selected.is_empty() {
        return Err("没有可参与投影的网格物体".into());
    }
    if !guides {
        // Excluded objects may not occlude hits in the disposable scene.
        let data = bpy.attr(c"data")?.attr(c"objects")?;
        let yes = api.boolean(true)?;
        for (index, obj) in objects.iter().enumerate() {
            if selected.binary_search(&index).is_err() {
                data.attr(c"remove")?
                    .call(&[obj], &[(c"do_unlink", &yes)])?;
            }
        }
    }
    let names: Vec<_> = selected
        .iter()
        .map(|&index| selection.objects[index].clone())
        .collect();
    let objects: Vec<_> = selected
        .into_iter()
        .map(|index| objects[index].share())
        .collect();
    write_stream(api, &objects, &folder.join("original-uv-before.bin"))?;
    let (layers, sources) = source_meshes(api, &objects, &names, &settings.uv_layer, guides)?;
    let query = (!guides)
        .then(|| ray_queries(api, &bpy, &scene))
        .transpose()?;
    let handles = if guides {
        Vec::new()
    } else {
        objects.iter().map(Object::pointer).collect::<Result<_>>()?
    };
    let request = Capture {
        folder: folder.to_owned(),
        blender: bpy
            .attr(c"app")?
            .attr(c"version_string")?
            .text()?
            .to_owned(),
        meshes: sources,
        handles,
        elapsed: start.elapsed().as_secs_f64(),
    };
    let volume = settings.normal_policy == "signed_volume";
    write_capture(
        request,
        |index| buffers(api, &objects[index], &layers[index], guides, volume),
        query,
    )?;
    write_stream(api, &objects, &folder.join("original-uv-after.bin"))?;
    writeln!(
        io::stdout().lock(),
        "{} geometry objects={}",
        if guides { "guide" } else { "projection" },
        objects.len()
    )?;
    Ok(())
}

unsafe fn run_capture(
    python: *mut c_void,
    folder: Name,
    error: *mut u8,
    capacity: usize,
    guides: bool,
) -> usize {
    let result = (|| {
        let api = unsafe { Api::load(python) }?;
        let folder = unsafe { CStr::from_ptr(folder) }.to_str()?;
        let result = capture_scene(&api, Path::new(folder), guides);
        if api.error_pending() {
            return Ok(());
        }
        result
    })();
    write_error(result, error, capacity)
}

/// # Safety
/// Run with the GIL and a live CPython handle. Folder is NUL-terminated UTF-8.
/// Error is writable for the stated capacity.
#[no_mangle]
pub unsafe extern "C" fn arachne_blender_capture_projection_v1(
    python: *mut c_void,
    folder: Name,
    error: *mut u8,
    capacity: usize,
) -> usize {
    unsafe { run_capture(python, folder, error, capacity, false) }
}

/// # Safety
/// Run with the GIL and a live CPython handle. Folder is NUL-terminated UTF-8.
/// Error is writable for the stated capacity.
#[no_mangle]
pub unsafe extern "C" fn arachne_blender_capture_guides_v1(
    python: *mut c_void,
    folder: Name,
    error: *mut u8,
    capacity: usize,
) -> usize {
    unsafe { run_capture(python, folder, error, capacity, true) }
}
