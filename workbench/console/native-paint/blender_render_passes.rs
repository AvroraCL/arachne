//! Write scene-linear auxiliary layers from Blender's Cycles compositor.

use crate::{
    blender_api::{Api, Object, Result},
    blender_cycles::render_passes,
    cycles_passes::{self, BIT_DEPTH, COMBINED, EXR_STEM},
};
use serde::Deserialize;
use serde_json::{json, Value};
use std::ffi::CString;

#[derive(Deserialize)]
pub(crate) struct Request {
    selected: Option<Vec<String>>,
    directory: String,
}

pub(crate) fn configure(api: &Api, scene: &Object<'_>, request: Request) -> Result<Value> {
    let Some(selected) = request.selected.filter(|names| !names.is_empty()) else {
        return Ok(Value::Null);
    };
    let bpy = api.import(c"bpy")?;
    if !render_passes(api, &bpy)? {
        return Err("此 Blender 版本不支持工作台的多层 EXR 渲染通道".into());
    }
    let passes = cycles_passes::select(selected.iter().map(String::as_str))?;
    let layers: Vec<_> = std::iter::once(&COMBINED).chain(passes).collect();
    let view_layer = bpy.attr(c"context")?.attr(c"view_layer")?;
    let view_layer_name = view_layer.attr(c"name")?;
    let yes = api.boolean(true)?;
    for property in layers.iter().filter_map(|pass| pass.enable) {
        view_layer.set(&CString::new(property)?, &yes)?;
    }
    let render = scene.attr(c"render")?;
    let existing = scene.attr(c"compositing_node_group")?;
    let create_group = !render.attr(c"use_compositing")?.truth()? || !existing.truth()?;
    let group = if create_group {
        let group = bpy.attr(c"data")?.attr(c"node_groups")?.method(
            c"new",
            &[
                &api.string("Arachne · Render Passes")?,
                &api.string("CompositorNodeTree")?,
            ],
        )?;
        scene.set(c"compositing_node_group", &group)?;
        group.attr(c"interface")?.attr(c"new_socket")?.call(
            &[],
            &[
                (c"name", &api.string("Image")?),
                (c"in_out", &api.string("OUTPUT")?),
                (c"socket_type", &api.string("NodeSocketColor")?),
            ],
        )?;
        group
    } else {
        existing
    };
    render.set(c"use_compositing", &yes)?;
    let values = api.json()?;
    let nodes = group.attr(c"nodes")?;
    let source = nodes.method(c"new", &[&api.string("CompositorNodeRLayers")?])?;
    source.set(c"label", &api.string("Arachne · Render Layers")?)?;
    source.set(c"layer", &view_layer_name)?;
    let group_output = if create_group {
        let output = nodes.method(c"new", &[&api.string("NodeGroupOutput")?])?;
        output.set(c"location", &values.encode(&[315, 130])?)?;
        Some(output)
    } else {
        None
    };
    let file = nodes.method(c"new", &[&api.string("CompositorNodeOutputFile")?])?;
    file.set(c"label", &api.string("Arachne · Linear EXR Passes")?)?;
    file.set(c"location", &values.encode(&[315, -65])?)?;
    file.set(c"directory", &api.string(&request.directory)?)?;
    file.set(c"file_name", &api.string(EXR_STEM)?)?;
    file.set(c"save_as_render", &api.boolean(false)?)?;
    file.set(c"use_file_extension", &yes)?;
    let outputs = source.attr(c"outputs")?;
    for layer in &layers {
        let socket = outputs.method(c"get", &[&api.string(layer.output)?])?;
        if !socket.truth()? || !socket.attr(c"enabled")?.truth()? {
            return Err(format!("Cycles 未提供已选渲染通道：{}", layer.output).into());
        }
    }
    let format = file.attr(c"format")?;
    format.set(c"media_type", &api.string("MULTI_LAYER_IMAGE")?)?;
    format.set(c"exr_codec", &api.string("ZIP")?)?;
    format.set(c"color_depth", &api.string(&BIT_DEPTH.to_string())?)?;
    format.set(c"use_exr_interleave", &yes)?;
    let items = file.attr(c"file_output_items")?;
    for layer in &layers {
        items.method(
            c"new",
            &[&api.string(layer.kind)?, &api.string(layer.layer)?],
        )?;
    }
    let links = group.attr(c"links")?;
    if let Some(group_output) = group_output {
        let name = api.string("Image")?;
        links.method(
            c"new",
            &[
                &outputs.item(&name)?,
                &group_output.attr(c"inputs")?.item(&name)?,
            ],
        )?;
    }
    let sockets = file.attr(c"inputs")?;
    for layer in layers {
        links.method(
            c"new",
            &[
                &outputs.item(&api.string(layer.output)?)?,
                &sockets.item(&api.string(layer.layer)?)?,
            ],
        )?;
    }
    Ok(
        json!({"file": cycles_passes::file_name(), "bitDepth": BIT_DEPTH,
        "selected": selected, "viewLayer": view_layer_name.text()?}),
    )
}
