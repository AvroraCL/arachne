//! Capture the original paint surface during one-shot Blender-to-GLB migration.

use crate::{
    blender_api::{Api, Name, Object, Result},
    blender_uv_fingerprint::{uv_values, write_stream},
    blender_viewport_export::{export_viewport, meshes, open_scene},
    glb_surface_cache::read_json,
    legacy_blender_surface::SceneSelection,
    legacy_uv_audit::{write_migration_capture, CapturedTriangle, TriangleFilter},
    registration_cache::write_error,
};
use serde::Deserialize;
use std::{
    ffi::{c_void, CStr},
    path::{Path, PathBuf},
};

#[derive(Deserialize)]
struct Config {
    source: String,
    out: PathBuf,
    material: String,
    settings: Settings,
}

#[derive(Deserialize)]
struct Settings {
    uv_layer: Option<String>,
    include_objects: Option<Vec<String>>,
    #[serde(default)]
    exclude_contains: Vec<String>,
}

fn allocate<T: Clone>(count: usize, value: T) -> Result<Vec<T>> {
    let mut buffer = Vec::new();
    buffer.try_reserve_exact(count)?;
    buffer.resize(count, value);
    Ok(buffer)
}

fn original_triangles<'py>(
    api: &'py Api,
    object: &Object<'py>,
    name: &str,
    uv_name: &str,
    material: &str,
) -> Result<Vec<CapturedTriangle>> {
    let mesh = object.attr(c"data")?;
    let layers = mesh.attr(c"uv_layers")?;
    let layer = if uv_name == "active" {
        layers.attr(c"active")?
    } else {
        layers.method(c"get", &[&api.string(uv_name)?])?
    };
    let none = api.import(c"builtins")?.attr(c"None")?;
    if layer.raw() == none.raw() {
        return Err(format!("{name}: 找不到已登记的 UV 图层").into());
    }
    mesh.method(c"calc_loop_triangles", &[])?;
    let mut slots = Vec::new();
    for slot in object.attr(c"material_slots")?.items()? {
        let assigned = slot.attr(c"material")?;
        slots.push(assigned.raw() != none.raw() && assigned.attr(c"name")?.text()? == material);
    }

    let triangles = mesh.attr(c"loop_triangles")?;
    let polygons = mesh.attr(c"polygons")?;
    let mut triangle_polygons = allocate(triangles.len()?, 0_u32)?;
    let mut polygon_materials = allocate(polygons.len()?, 0_u32)?;
    triangles.read_indices("polygon_index", &mut triangle_polygons)?;
    polygons.read_indices("material_index", &mut polygon_materials)?;
    let filter = TriangleFilter {
        triangle_polygons: &triangle_polygons,
        polygon_materials: &polygon_materials,
        target_materials: &slots,
    };
    let count = filter
        .count()
        .ok_or_else(|| format!("{name}: 旧工程的三角面材质索引无效"))?;
    if count == 0 {
        return Ok(Vec::new());
    }

    let (uv_values, property) = uv_values(api, &layer)?;
    let vertices = mesh.attr(c"vertices")?;
    let mut positions = allocate(vertices.len()?, [0.0_f32; 3])?;
    let mut uv = allocate(uv_values.len()?, [0.0_f32; 2])?;
    let mut triangle_vertices = allocate(triangle_polygons.len(), [0_u32; 3])?;
    let mut triangle_loops = allocate(triangle_polygons.len(), [0_u32; 3])?;
    vertices.read_floats("co", positions.as_flattened_mut())?;
    uv_values.read_floats(property, uv.as_flattened_mut())?;
    triangles.read_indices("vertices", triangle_vertices.as_flattened_mut())?;
    triangles.read_indices("loops", triangle_loops.as_flattened_mut())?;
    let mut captured = Vec::new();
    captured.try_reserve_exact(count)?;
    filter
        .capture(
            &mut captured,
            &positions,
            &uv,
            &triangle_vertices,
            &triangle_loops,
        )
        .ok_or_else(|| format!("{name}: 三角面引用了原拓扑或 UV 图层之外的角点"))?;
    Ok(captured)
}

fn run(api: &Api, config: &Path) -> Result<()> {
    let Config {
        source,
        out,
        material,
        settings,
    } = read_json(config)?;
    let bpy = api.import(c"bpy")?;
    let scene = open_scene(api, &bpy, &source)?;
    // Preserve the viewport's node and primitive order for existing model history.
    export_viewport(api, &bpy, &scene, &out, material.clone())?;
    let objects = meshes(&scene)?;
    let records = objects
        .iter()
        .map(|object| {
            Ok((
                object.attr(c"name")?.text()?.to_owned(),
                !object.attr(c"hide_render")?.truth()?,
            ))
        })
        .collect::<Result<Vec<_>>>()?;
    let selected = SceneSelection {
        objects: records.iter().map(|(name, _)| name.clone()).collect(),
        include_objects: settings.include_objects,
        exclude_contains: settings.exclude_contains,
        strict: Some(false),
    }
    .select()
    .map_err(|_| "旧投影场景的物体筛选设置无效")?;
    let painted_objects: Vec<_> = selected
        .iter()
        .map(|&index| objects[index].share())
        .collect();
    write_stream(api, &painted_objects, &out.join("migration-uv.bin"))?;
    let uv_name = settings.uv_layer.as_deref().unwrap_or("active");
    write_migration_capture(&out, &records, &selected, |index| {
        original_triangles(api, &objects[index], &records[index].0, uv_name, &material)
    })
}

/// # Safety
/// Called with the GIL held and a live CPython handle. Path is a readable
/// NUL-terminated UTF-8 string. Error is writable for the stated capacity.
#[no_mangle]
pub unsafe extern "C" fn arachne_blender_migrate_glb_v1(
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
