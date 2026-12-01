//! Probe and select Cycles devices through Blender RNA.

use crate::{
    blender_api::{Api, Name, Object, Py, Result},
    blender_camera,
    blender_json::return_plan,
    blender_material, blender_render_lighting, blender_render_passes, blender_render_settings,
    blender_render_visibility,
    cycles_policy::{device_policy, Device},
    registration_cache::write_error,
};
use serde_json::{json, Value};
use std::ffi::{c_void, CStr};
use std::io::{self, Write};
use std::ptr::null_mut;

const PLATFORM: &str = if cfg!(target_os = "macos") {
    "darwin"
} else {
    std::env::consts::OS
};

fn preferences<'py>(api: &'py Api, bpy: &Object<'py>) -> Result<Option<Object<'py>>> {
    if !bpy
        .attr(c"app")?
        .attr(c"build_options")?
        .attr(c"cycles")?
        .truth()?
    {
        return Ok(None);
    }
    let addons = bpy
        .attr(c"context")?
        .attr(c"preferences")?
        .attr(c"addons")?;
    let addon = addons.method(c"get", &[&api.string("cycles")?])?;
    let none = api.import(c"builtins")?.attr(c"None")?;
    if addon.raw() == none.raw() {
        Ok(None)
    } else {
        Ok(Some(addon.attr(c"preferences")?))
    }
}

fn devices<'py>(
    api: &'py Api,
    preferences: &Object<'py>,
    backend: &str,
    ignored: &[Object<'py>],
) -> Result<Vec<(Object<'py>, bool)>> {
    let refresh = || {
        preferences.set(c"compute_device_type", &api.string(backend)?)?;
        preferences.method(c"refresh_devices", &[])?;
        preferences
            .attr(c"devices")?
            .items()?
            .into_iter()
            .map(|device| {
                let matches = device.attr(c"type")?.text()? == backend;
                Ok((device, matches))
            })
            .collect()
    };
    match refresh() {
        Err(_) if api.discard_error(ignored) => Ok(Vec::new()),
        result => result,
    }
}

fn ignored_errors(api: &Api) -> Result<[Object<'_>; 3]> {
    let builtins = api.import(c"builtins")?;
    Ok([
        builtins.attr(c"TypeError")?,
        builtins.attr(c"ValueError")?,
        builtins.attr(c"RuntimeError")?,
    ])
}

pub(crate) fn render_passes(api: &Api, bpy: &Object<'_>) -> Result<bool> {
    let types = bpy.attr(c"types")?;
    let contains = |ty: &Object<'_>, name| {
        ty.attr(c"bl_rna")?
            .attr(c"properties")?
            .contains(&api.string(name)?)
    };
    if !contains(&types.attr(c"Scene")?, "compositing_node_group")? {
        return Ok(false);
    }
    let output = types.attr(c"CompositorNodeOutputFile")?;
    Ok(output.has_attr(c"bl_rna")
        && contains(&output, "file_output_items")?
        && contains(&types.attr(c"ImageFormatSettings")?, "use_exr_interleave")?)
}

fn probe(api: &Api) -> Result<()> {
    let bpy = api.import(c"bpy")?;
    let preferences = preferences(api, &bpy)?;
    let mut gpus = Vec::new();
    if let Some(preferences) = &preferences {
        let ignored = ignored_errors(api)?;
        for backend in device_policy(PLATFORM, Device::Auto).backends {
            for (device, enabled) in devices(api, preferences, backend, &ignored)? {
                if enabled {
                    gpus.push(json!({ "backend":backend, "name":device.attr(c"name")?.text()? }));
                }
            }
        }
    }
    let report = json!({
        "version":bpy.attr(c"app")?.attr(c"version_string")?.text()?,
        "available":preferences.is_some(),
        "renderPasses":render_passes(api, &bpy)?,
        "gpus":gpus,
    });
    writeln!(io::stdout().lock(), "ARACHNE_CYCLES_DEVICES {report}")?;
    Ok(())
}

pub(crate) fn choose(
    api: &Api,
    scene: &Object<'_>,
    bpy: &Object<'_>,
    request: Device,
) -> Result<(&'static str, Vec<String>, bool)> {
    let policy = device_policy(PLATFORM, request);
    let cycles = scene.attr(c"cycles")?;
    if !policy.backends.is_empty() {
        if let Some(preferences) = preferences(api, bpy)? {
            let ignored = ignored_errors(api)?;
            let parse = api.import(c"json")?.attr(c"loads")?;
            let yes = parse.call(&[&api.string("true")?], &[])?;
            let no = parse.call(&[&api.string("false")?], &[])?;
            for backend in policy.backends {
                let devices = devices(api, &preferences, backend, &ignored)?;
                if !devices.iter().any(|(_, enabled)| *enabled) {
                    continue;
                }
                let mut names = Vec::new();
                for (device, enabled) in devices {
                    device.set(c"use", if enabled { &yes } else { &no })?;
                    if enabled {
                        names.push(device.attr(c"name")?.text()?.to_owned());
                    }
                }
                cycles.set(c"device", &api.string("GPU")?)?;
                return Ok((backend, names, policy.retry_gpu_failure));
            }
        }
    }
    if let Some(message) = policy.missing_device {
        return Err(message.into());
    }
    cycles.set(c"device", &api.string("CPU")?)?;
    Ok(("CPU", Vec::new(), false))
}

/// # Safety
/// Blender calls this on its main thread with the GIL held, a live CPython
/// module handle and a writable error buffer of the stated capacity.
#[no_mangle]
pub unsafe extern "C" fn arachne_blender_probe_cycles_v1(
    python: *mut c_void,
    _unused: Name,
    error: *mut u8,
    capacity: usize,
) -> usize {
    let result = unsafe { Api::load(python) }.and_then(|api| probe(&api));
    write_error(result, error, capacity)
}

/// # Safety
/// Blender holds the GIL and supplies a live CPython handle and borrowed
/// scene, NUL-terminated operation and JSON data, and a writable length. Release the
/// returned JSON with arachne_free_document_png_v1.
#[no_mangle]
pub unsafe extern "C" fn arachne_blender_cycles_rna_v2(
    python: *mut c_void,
    scene: Py,
    request: Name,
    data: Name,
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
    let apply = || -> Result<Value> {
        let request = unsafe { CStr::from_ptr(request) }.to_bytes();
        let scene = unsafe { api.borrow(scene) }?;
        let data = unsafe { CStr::from_ptr(data) }.to_bytes();
        match request {
            b"material" => blender_material::apply(
                &api,
                &scene,
                &api.import(c"bpy")?,
                serde_json::from_slice(data)?,
            ),
            b"outputPasses" => {
                blender_render_passes::configure(&api, &scene, serde_json::from_slice(data)?)
            }
            b"lighting" => blender_render_lighting::apply(
                &api,
                &scene,
                &api.import(c"bpy")?,
                serde_json::from_slice(data)?,
            ),
            b"baseVisibility" => blender_render_visibility::base(&scene),
            b"visibility" => {
                blender_render_visibility::apply(&api, &scene, serde_json::from_slice(data)?)
            }
            b"camera" => blender_camera::configure(&api, &scene, serde_json::from_slice(data)?),
            b"navigateCamera" => {
                blender_camera::navigate(&api, &scene, serde_json::from_slice(data)?)
            }
            b"settings" => {
                blender_render_settings::configure(&api, &scene, serde_json::from_slice(data)?)
            }
            b"observe" => blender_render_settings::read_back(&api, &scene),
            b"region" => blender_render_settings::configure_region(
                &api,
                &scene,
                serde_json::from_slice(data)?,
            ),
            b"auto" | b"cpu" | b"gpu" => {
                let device = match request {
                    b"cpu" => Device::Cpu,
                    b"gpu" => Device::Gpu,
                    _ => Device::Auto,
                };
                Ok(json!(choose(&api, &scene, &api.import(c"bpy")?, device)?))
            }
            _ => Err("Cycles 渲染参数无效".into()),
        }
    };
    let result = apply();
    if api.error_pending() {
        // PyDLL propagates Blender's exception instead of reading a JSON reply.
        return null_mut();
    }
    let result = result.unwrap_or_else(|error| json!({ "error":error.to_string() }));
    return_plan(Ok(serde_json::to_vec(&result)), size)
}
