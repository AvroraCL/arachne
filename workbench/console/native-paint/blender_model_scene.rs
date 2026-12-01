//! Replay a frozen legacy model into an independent Blender scene for rebaking.

use crate::{
    blender_api::{Api, Json, Name, Object, Result},
    blender_model::{
        self, apply_delta, transform_indexed, transform_point, transform_points, Step,
        VertexTransfer,
    },
    blender_scene_bounds::{rows, vector},
    blender_uv_fingerprint::write_stream,
    blender_viewport_export::{meshes, open_scene},
    glb_surface_cache::{read_json, stage},
    legacy_scene::LegacyScene,
    registration_cache::write_error,
};
use serde::Deserialize;
use std::{
    collections::HashMap,
    ffi::{c_void, CStr},
    path::{Path, PathBuf},
};

#[derive(Deserialize)]
struct Request {
    source: Source,
    out: PathBuf,
    modeling: Modeling,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Source {
    review_source: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Modeling {
    native_steps: Vec<Step>,
}

fn snapshot<'py>(
    api: &'py Api,
    objects: &Object<'py>,
    name: &str,
) -> Result<(Object<'py>, Object<'py>)> {
    let object = objects.item(&api.string(name)?)?;
    let world = object.attr(c"matrix_world")?.method(c"copy", &[])?;
    Ok((object, world))
}

fn edit_mesh<'py>(
    object: &Object<'py>,
    world: &Object<'py>,
    edit: &VertexTransfer,
    delta: &blender_model::Matrix,
    json: &Json<'py>,
) -> Result<()> {
    let mut data = object.attr(c"data")?;
    if data.attr(c"users")?.unsigned()? > 1 {
        // Linked mesh objects have independent edit targets.
        data = data.method(c"copy", &[])?;
        object.set(c"data", &data)?;
    }
    let local = apply_delta(
        delta,
        &rows(world)?,
        Some(&rows(&world.method(c"inverted", &[])?)?),
    );
    let vertices = data.attr(c"vertices")?;
    if let VertexTransfer::Sparse { indices } = edit {
        let mut edited = Vec::with_capacity(indices.len());
        for &index in indices {
            let vertex = vertices.item(&json.encode(&index)?)?;
            let position = transform_point(&local, vector(&vertex.attr(c"co")?)?);
            edited.push((vertex, position));
        }
        for (vertex, position) in edited {
            vertex.set(c"co", &json.encode(&position)?)?;
        }
    } else {
        let count = vertices.len()?;
        let mut coordinates = Vec::new();
        coordinates.try_reserve_exact(count)?;
        coordinates.resize(count, [0.; 3]);
        vertices.read_floats("co", coordinates.as_flattened_mut())?;
        match edit {
            VertexTransfer::Bulk { indices } => {
                transform_indexed(&local, &mut coordinates, indices)?
            }
            _ => transform_points(&local, &mut coordinates),
        }
        vertices.write_floats("co", coordinates.as_flattened_mut())?;
    }
    data.method(c"update", &[])?;
    Ok(())
}

fn apply_steps<'py>(api: &'py Api, bpy: &Object<'py>, steps: Vec<Step>) -> Result<()> {
    let json = api.json()?;
    let matrix = api.import(c"mathutils")?.attr(c"Matrix")?;
    // Use the host's basis and inverse to preserve its float32 rounding.
    let basis = matrix.method(
        c"Rotation",
        &[
            &json.encode(&(-std::f64::consts::FRAC_PI_2))?,
            &json.encode(&4)?,
            &api.string("X")?,
        ],
    )?;
    let inverse = basis.method(c"inverted", &[])?;
    let objects = bpy.attr(c"data")?.attr(c"objects")?;
    let mut counts = HashMap::new();
    for object in objects.items()? {
        if object.attr(c"type")?.text()? == "MESH" {
            counts.insert(
                object.attr(c"name")?.text()?.to_owned(),
                object.attr(c"data")?.attr(c"vertices")?.len()?,
            );
        }
    }
    let plans = blender_model::plan(blender_model::Request {
        basis: rows(&basis)?,
        inverse: rows(&inverse)?,
        steps,
        vertex_counts: counts,
    })?;
    let view_layer = bpy.attr(c"context")?.attr(c"view_layer")?;
    for plan in plans {
        let mut meshes = Vec::with_capacity(plan.meshes.len());
        for (name, edit) in plan.meshes {
            meshes.push((snapshot(api, &objects, &name)?, edit));
        }
        let targets = plan
            .objects
            .iter()
            .map(|name| snapshot(api, &objects, name))
            .collect::<Result<Vec<_>>>()?;
        for ((object, world), edit) in meshes {
            edit_mesh(&object, &world, &edit, &plan.delta, &json)?;
        }
        for (object, world) in targets {
            let updated = apply_delta(&plan.delta, &rows(&world)?, None);
            object.set(
                c"matrix_world",
                &matrix.call(&[&json.encode(&updated)?], &[])?,
            )?;
        }
        view_layer.method(c"update", &[])?;
    }
    Ok(())
}

fn path_text(path: &Path) -> Result<&str> {
    path.to_str().ok_or_else(|| "旧工程建模路径无效".into())
}

fn run(api: &Api, config: &Path) -> Result<()> {
    let Request {
        source,
        out,
        modeling,
    } = read_json(config)?;
    stage("保存模型副本")?;
    let bpy = api.import(c"bpy")?;
    let scene = open_scene(api, &bpy, &source.review_source)?;
    let meshes = meshes(&scene)?;
    write_stream(api, &meshes, &out.join("scene-uv-before.bin"))?;
    apply_steps(api, &bpy, modeling.native_steps)?;
    write_stream(api, &meshes, &out.join("scene-uv-after.bin"))?;
    bpy.attr(c"ops")?
        .attr(c"wm")?
        .attr(c"save_as_mainfile")?
        .call(
            &[],
            &[
                (
                    c"filepath",
                    &api.string(path_text(&out.join("model.blend"))?)?,
                ),
                (c"check_existing", &api.boolean(false)?),
            ],
        )?;
    let objects = meshes
        .iter()
        .map(|mesh| Ok(mesh.attr(c"name")?.text()?.to_owned()))
        .collect::<Result<Vec<_>>>()?;
    let captures = LegacyScene::load(config)?
        .prepare_capture(&objects)
        .map_err(|error| format!("准备旧模型投影缓存失败：{error}"))?;
    let capture = api.import(c"blender_mesh")?.attr(c"capture_scene")?;
    let path = api.import(c"pathlib")?.attr(c"Path")?;
    for input in captures {
        stage(input.stage)?;
        let folder = path.call(&[&api.string(path_text(&input.folder)?)?], &[])?;
        capture.call(&[&folder], &[(c"guides", &api.boolean(input.guides)?)])?;
    }
    Ok(())
}

/// # Safety
/// Called with the GIL held and a live CPython handle. Path is a readable
/// NUL-terminated UTF-8 string. Error is writable for the stated capacity.
#[no_mangle]
pub unsafe extern "C" fn arachne_blender_model_scene_v1(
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
