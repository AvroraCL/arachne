//! Update a private Blender viewport session using the native command plan.

use crate::{
    blender_api::{Api, Name, Object, Py, Result},
    blender_camera, blender_cycles,
    blender_json::return_plan,
    blender_material, blender_render_lighting, blender_render_settings, blender_render_visibility,
    blender_shader_graph::FrozenMaterial,
    blender_viewport_export::open_scene,
    cycles_policy::Device,
    cycles_viewport_plan::Plan,
    file_hash::file_sha256,
};
use serde::Deserialize;
use serde_json::{json, value::RawValue, Value};
use std::{
    collections::HashSet,
    ffi::{c_void, CStr},
    io::{self, Write},
    path::Path,
    ptr::null_mut,
};

#[derive(Deserialize)]
struct Envelope<'a> {
    #[serde(borrow)]
    command: Command<'a>,
    plan: Plan,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Command<'a> {
    sequence: u64,
    revision: u64,
    quality: String,
    settings: Value,
    paused: bool,
    hidden_objects: Vec<String>,
    #[serde(borrow)]
    config: &'a RawValue,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Config {
    source: Source,
    source_hash: String,
    render_lighting: Option<Value>,
    render_visibility: Option<Value>,
    render_appearance: Option<Value>,
    render_optics: Option<Value>,
    texture: Texture,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Source {
    review_source: String,
    material: String,
}

#[derive(Deserialize)]
struct Texture {
    sha256: String,
}

fn debug(state: &Object<'_>, text: &str) -> Result<()> {
    if state.attr(c"debug")?.truth()? {
        writeln!(io::stdout().lock(), "{text}")?;
    }
    Ok(())
}

fn empty_list(api: &Api) -> Result<Object<'_>> {
    api.import(c"builtins")?.method(c"list", &[])
}

fn open<'py>(api: &'py Api, state: &Object<'py>, request: &Envelope<'_>) -> Result<Value> {
    let config: Config = serde_json::from_str(request.command.config.get())?;
    let source = &config.source.review_source;
    if file_sha256(Path::new(source))? != config.source_hash {
        return Err("源场景指纹已变化".into());
    }
    debug(state, "Opening verified Blender scene")?;
    let bpy = api.import(c"bpy")?;
    open_scene(api, &bpy, source)?;
    debug(state, "Scene loaded")?;
    let window = bpy
        .attr(c"context")?
        .attr(c"window_manager")?
        .attr(c"windows")?
        .index(0)?;
    let mut largest = None;
    let mut pixels = 0;
    for area in window.attr(c"screen")?.attr(c"areas")?.items()? {
        if area.attr(c"type")?.text()? == "VIEW_3D" {
            let size = area.attr(c"width")?.unsigned()? * area.attr(c"height")?.unsigned()?;
            if largest.is_none() || size > pixels {
                pixels = size;
                largest = Some(area);
            }
        }
    }
    let area = largest.ok_or("工作进程的 Blender 窗口没有三维视口")?;
    let space = area.attr(c"spaces")?.attr(c"active")?;
    let no = api.boolean(false)?;
    let yes = api.boolean(true)?;
    space.attr(c"overlay")?.set(c"show_overlays", &no)?;
    space.set(c"show_gizmo", &no)?;
    let shading = space.attr(c"shading")?;
    shading.set(c"use_scene_world_render", &yes)?;
    shading.set(c"use_scene_lights_render", &yes)?;
    let material = bpy
        .attr(c"data")?
        .attr(c"materials")?
        .method(c"get", &[&api.string(&config.source.material)?])?;
    if !material.truth()? || !material.attr(c"use_nodes")?.truth()? {
        return Err("登记材质缺少着色器".into());
    }
    let none = api.import(c"builtins")?.attr(c"None")?;
    state.set(c"area", &area)?;
    state.set(c"original_material", &material)?;
    state.set(c"material", &material)?;
    state.set(c"imported_images", &empty_list(api)?)?;
    for property in [c"camera", c"image", c"device"] {
        state.set(property, &none)?;
    }
    let visibility = blender_render_visibility::base(&window.attr(c"scene")?)?;
    state.set(c"base_visibility", &api.json()?.encode(&visibility)?)?;
    state.set(c"fit_border", &yes)?;
    Ok(Value::Null)
}

fn update_material<'py>(
    api: &'py Api,
    state: &Object<'py>,
    bpy: &Object<'py>,
    config: &RawValue,
    texture: Texture,
) -> Result<()> {
    let mut input: FrozenMaterial = serde_json::from_str(config.get())?;
    input.color_sha256 = Some(texture.sha256);
    let data = bpy.attr(c"data")?;
    let images = data.attr(c"images")?;
    let before = images
        .items()?
        .iter()
        .map(Object::pointer)
        .collect::<Result<HashSet<_>>>()?;
    let original = state.attr(c"original_material")?;
    let material = original.method(c"copy", &[])?;
    blender_material::apply(api, &material, bpy, input)?;
    let previous = state.attr(c"material")?;
    previous.method(c"user_remap", &[&material])?;
    if previous.pointer()? != original.pointer()? {
        data.attr(c"materials")?.method(c"remove", &[&previous])?;
    }
    state.set(c"material", &material)?;
    for image in state.attr(c"imported_images")?.items()? {
        if image.attr(c"users")?.unsigned()? == 0 {
            images.method(c"remove", &[&image])?;
        }
    }
    let imported = empty_list(api)?;
    for image in images.items()? {
        if !before.contains(&image.pointer()?) {
            imported.method(c"append", &[&image])?;
        }
    }
    state.set(c"imported_images", &imported)
}

fn apply<'py>(api: &'py Api, state: &Object<'py>, request: Envelope<'_>) -> Result<Value> {
    let Envelope { command, plan } = request;
    let config: Config = serde_json::from_str(command.config.get())?;
    let bpy = api.import(c"bpy")?;
    let scene = bpy.attr(c"context")?.attr(c"window")?.attr(c"scene")?;
    let codec = api.json()?;
    let settings = &command.settings;
    if plan.reload_scene {
        blender_render_lighting::apply(
            api,
            &scene,
            &bpy,
            config.render_lighting.unwrap_or(Value::Null),
        )?;
    }
    if plan.update_material {
        update_material(api, state, &bpy, command.config, config.texture)?;
        state.set(c"revision", &codec.encode(&command.revision)?)?;
        state.set(c"options", &api.string(&command.quality)?)?;
    }
    if plan.update_visibility {
        let base: Value = codec.decode(&state.attr(c"base_visibility")?)?;
        blender_render_visibility::apply(
            api,
            &scene,
            serde_json::from_value(json!({
                "base": base, "overrides": config.render_visibility, "hidden": command.hidden_objects,
            }))?,
        )?;
    }
    if plan.update_settings {
        blender_render_settings::configure(
            api,
            &scene,
            serde_json::from_value(json!({
                "settings": settings, "appearance": config.render_appearance, "preview": true,
            }))?,
        )?;
    }
    if plan.choose_device {
        let wanted = settings
            .get("device")
            .cloned()
            .map(serde_json::from_value)
            .transpose()?
            .unwrap_or(Device::Auto);
        let (device, _, _) = blender_cycles::choose(api, &scene, &bpy, wanted)?;
        state.set(c"device", &api.string(device)?)?;
    }
    let camera = state.attr(c"camera")?;
    if plan.configure_camera {
        blender_camera::configure(
            api,
            &scene,
            serde_json::from_value(json!({
                "settings": settings, "optics": config.render_optics, "reuse": camera.truth()?,
            }))?,
        )?;
        state.set(c"camera", &scene.attr(c"camera")?)?;
    } else if plan.update_pose || plan.update_ortho {
        blender_camera::navigate(
            api,
            &camera,
            serde_json::from_value(json!({
                "camera": settings["camera"], "optics": config.render_optics,
                "updatePose": plan.update_pose, "updateOrtho": plan.update_ortho,
            }))?,
        )?;
    }
    let space = state.attr(c"area")?.attr(c"spaces")?.attr(c"active")?;
    if space.attr(c"use_local_camera")?.truth()? {
        space.set(c"use_local_camera", &api.boolean(false)?)?;
    }
    let region = space.attr(c"region_3d")?;
    if region.attr(c"view_perspective")?.text()? != "CAMERA" {
        region.set(c"view_perspective", &api.string("CAMERA")?)?;
    }
    if plan.fit_border {
        region.set(c"view_camera_offset", &codec.encode(&[0, 0])?)?;
        region.set(c"view_camera_zoom", &codec.encode(&0)?)?;
        state.set(c"fit_border", &api.boolean(true)?)?;
    }
    let shading = space.attr(c"shading")?;
    if shading.attr(c"type")?.text()? != "RENDERED" {
        shading.set(c"type", &api.string("RENDERED")?)?;
    }
    let paused = api.boolean(command.paused)?;
    state.set(c"paused", &paused)?;
    let cycles = scene.attr(c"cycles")?;
    if cycles.attr(c"preview_pause")?.truth()? != command.paused {
        cycles.set(c"preview_pause", &paused)?;
    }
    state.set(c"sequence", &codec.encode(&command.sequence)?)?;
    Ok(json!(plan.skip_capture))
}

/// # Safety
/// Blender calls with the GIL held and a live CPython handle and viewport.
/// Operation and payload are NUL-terminated UTF-8. Length is writable.
/// Release the returned buffer with arachne_free_document_png_v1.
#[no_mangle]
pub unsafe extern "C" fn arachne_blender_viewport_rna_v1(
    python: *mut c_void,
    viewport: Py,
    operation: Name,
    payload: Name,
    size: &mut usize,
) -> *mut u8 {
    let api = match unsafe { Api::load(python) } {
        Ok(api) => api,
        Err(error) => {
            return return_plan(
                Ok(serde_json::to_vec(&json!({"error":error.to_string()}))),
                size,
            )
        }
    };
    let run = || -> Result<Value> {
        let state = unsafe { api.borrow(viewport) }?;
        let payload = unsafe { CStr::from_ptr(payload) }.to_bytes();
        let request = serde_json::from_slice(payload)?;
        match unsafe { CStr::from_ptr(operation) }.to_bytes() {
            b"open" => open(&api, &state, &request),
            b"apply" => apply(&api, &state, request),
            _ => Err("Cycles 视口操作无效".into()),
        }
    };
    let result = run();
    if api.error_pending() {
        // PyDLL propagates Blender exceptions with their original traceback.
        return null_mut();
    }
    let result = result.unwrap_or_else(|error| json!({"error":error.to_string()}));
    return_plan(Ok(serde_json::to_vec(&result)), size)
}
