//! Render a frozen UV-color input through Blender's in-process API.

use crate::{
    blender_api::{Api, Name, Object, Result},
    blender_camera, blender_cycles, blender_material, blender_render_lighting,
    blender_render_passes, blender_render_settings, blender_render_visibility,
    blender_shader_graph::FrozenMaterial,
    blender_uv_fingerprint::fingerprint,
    cycles_policy::Device,
    cycles_render_report::{write_observation, Observation},
    glb_surface_cache::read_json,
    registration_cache::write_error,
};
use serde::Deserialize;
use serde_json::{json, Value};
use std::{
    ffi::{c_void, CStr},
    path::{Path, PathBuf},
};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Source {
    review_source: String,
    material: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Frame {
    source: Source,
    out: PathBuf,
    primary_output: String,
    settings: Value,
    #[serde(flatten)]
    material: FrozenMaterial,
    #[serde(default)]
    hidden_objects: Vec<String>,
    render_lighting: Option<Value>,
    render_visibility: Option<Value>,
    render_appearance: Option<Value>,
    render_optics: Option<Value>,
    render_region: Option<blender_render_settings::Region>,
}

fn path_text(path: &Path) -> Result<&str> {
    path.to_str().ok_or_else(|| "Cycles 输出路径无效".into())
}

fn render(api: &Api, bpy: &Object<'_>, scene: &Object<'_>, requested: Device) -> Result<Value> {
    let (mut device, mut devices, allow_retry) =
        blender_cycles::choose(api, scene, bpy, requested)?;
    let operation = bpy.attr(c"ops")?.attr(c"render")?.attr(c"render")?;
    let yes = api.boolean(true)?;
    let call = || operation.call(&[], &[(c"write_still", &yes)]);
    let mut fallback = None;
    if allow_retry {
        let exception = api.import(c"builtins")?.attr(c"Exception")?;
        if let Err(error) = call() {
            let Some(message) = api.take_error_message(&exception)? else {
                return Err(error);
            };
            fallback = Some(message);
            device = "CPU";
            devices.clear();
            scene
                .attr(c"cycles")?
                .set(c"device", &api.string(device)?)?;
            call()?;
        }
    } else {
        call()?;
    }
    Ok(json!({"device":device, "devices":devices, "gpu_fallback":fallback}))
}

fn run(api: &Api, path: &Path) -> Result<()> {
    let frame: Frame = read_json(path)?;
    let bpy = api.import(c"bpy")?;
    let data = bpy.attr(c"data")?;
    bpy.attr(c"ops")?
        .attr(c"wm")?
        .attr(c"open_mainfile")?
        .call(
            &[],
            &[
                (c"filepath", &api.string(&frame.source.review_source)?),
                (c"load_ui", &api.boolean(false)?),
            ],
        )?;
    let scene = bpy.attr(c"context")?.attr(c"scene")?;
    let lighting = blender_render_lighting::apply(
        api,
        &scene,
        &bpy,
        frame.render_lighting.unwrap_or_default(),
    )?;
    let visibility = blender_render_visibility::apply(
        api,
        &scene,
        serde_json::from_value(json!({
            "overrides": frame.render_visibility, "hidden": frame.hidden_objects,
        }))?,
    )?;
    let uv_before = fingerprint(api, &scene)?;
    let material = data
        .attr(c"materials")?
        .method(c"get", &[&api.string(&frame.source.material)?])?;
    let mut material = blender_material::apply(api, &material, &bpy, frame.material)?;
    let settings = &frame.settings;
    blender_render_settings::configure(
        api,
        &scene,
        serde_json::from_value(json!({
            "settings": settings, "appearance": frame.render_appearance, "preview": false,
        }))?,
    )?;
    let output = scene.attr(c"render")?;
    output.set(
        c"filepath",
        &api.string(path_text(&frame.out.join(&frame.primary_output))?)?,
    )?;
    let camera = blender_camera::configure(
        api,
        &scene,
        serde_json::from_value(json!({
            "settings": settings, "optics": frame.render_optics, "reuse": false,
        }))?,
    )?;
    let region = blender_render_settings::configure_region(api, &scene, frame.render_region)?;
    let passes = blender_render_passes::configure(
        api,
        &scene,
        serde_json::from_value(json!({
            "selected": settings.get("renderPasses"), "directory": path_text(&frame.out)?,
        }))?,
    )?;
    let requested = settings
        .get("device")
        .cloned()
        .map(serde_json::from_value)
        .transpose()?
        .unwrap_or(Device::Auto);
    let mut actual = render(api, &bpy, &scene, requested)?;
    let mut observed = blender_render_settings::read_back(api, &scene)?;
    if let Some(file) = observed["preview"].as_str() {
        let image = data.attr(c"images")?.item(&api.string("Render Result")?)?;
        image.attr(c"save_render")?.call(
            &[&api.string(path_text(&frame.out.join(file))?)?],
            &[(c"scene", &scene)],
        )?;
    }
    let uv_after = fingerprint(api, &scene)?;
    let cycles = scene.attr(c"cycles")?;
    actual["engine"] = json!(output.attr(c"engine")?.text()?);
    actual["samples"] = json!(cycles.attr(c"samples")?.unsigned()?);
    actual["denoising"] = json!(cycles.attr(c"use_denoising")?.truth()?);
    actual["channels"] = material[0].take();
    actual["nodeMaterial"] = material[1].take();
    actual["render_effective"] = observed["effective"].take();
    actual["camera_framing"] = camera;
    actual["passes"] = passes;
    actual["render_region"] = region;
    actual["render_visibility"] = visibility;
    actual["lighting"] = lighting;
    write_observation(
        &frame.out,
        Observation {
            uv_before,
            uv_after,
            frame: [
                u32::try_from(output.attr(c"resolution_x")?.unsigned()?)?,
                u32::try_from(output.attr(c"resolution_y")?.unsigned()?)?,
            ],
            actual,
        },
    )
}

/// # Safety
/// Called with the GIL held and a live CPython handle. Path is a readable
/// NUL-terminated UTF-8 string. Error is writable for the stated capacity.
#[no_mangle]
pub unsafe extern "C" fn arachne_blender_render_frame_v1(
    python: *mut c_void,
    path: Name,
    error: *mut u8,
    capacity: usize,
) -> usize {
    let result = (|| {
        let api = unsafe { Api::load(python) }?;
        let path = unsafe { CStr::from_ptr(path) }.to_str()?;
        let result = run(&api, Path::new(path));
        // PyDLL propagates Blender's original exception when one is pending.
        if api.error_pending() {
            return Ok(());
        }
        result
    })();
    write_error(result, error, capacity)
}
