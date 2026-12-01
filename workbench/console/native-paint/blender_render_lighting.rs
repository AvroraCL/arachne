//! Apply the Cycles lighting policy to Blender's disposable render scene.

use crate::{
    blender_api::{Api, Json, Object, Result},
    blender_scene_bounds::model_bounds,
    camera_framing::model_extent,
    cycles_lighting::{self, Background, ExistingLight, LightReport, Settings, World, WorldEdit},
};
use serde_json::Value;
use std::ffi::CString;

fn attributes(object: &Object<'_>, values: &Value, json: &Json<'_>) -> Result<()> {
    if let Some(values) = values.as_array() {
        for entry in values {
            let attr = CString::new(text(&entry[0])?)?;
            object.set(&attr, &json.encode(&entry[1])?)?;
        }
    }
    Ok(())
}

fn text(value: &Value) -> Result<&str> {
    value.as_str().ok_or_else(|| "Cycles 布光预设无效".into())
}

fn node<'py>(
    api: &'py Api,
    tree: &Object<'py>,
    entry: &Value,
    existing: Option<Object<'py>>,
    json: &Json<'py>,
) -> Result<Object<'py>> {
    let node = match existing {
        Some(node) => node,
        None => tree
            .attr(c"nodes")?
            .method(c"new", &[&api.string(text(&entry["kind"])?)?])?,
    };
    if let Some(label) = entry["label"].as_str() {
        node.set(c"label", &api.string(label)?)?;
    }
    attributes(&node, &entry["attributes"], json)?;
    if let Some(inputs) = entry["inputs"].as_array() {
        let sockets = node.attr(c"inputs")?;
        for input in inputs {
            sockets
                .item(&json.encode(&input[0])?)?
                .set(c"default_value", &json.encode(&input[1])?)?;
        }
    }
    Ok(node)
}

fn backgrounds<'py>(tree: &Object<'py>) -> Result<Vec<Object<'py>>> {
    let mut nodes = Vec::new();
    for node in tree.attr(c"nodes")?.items()? {
        if node.attr(c"type")?.text()? == "BACKGROUND" {
            nodes.push(node);
        }
    }
    Ok(nodes)
}

fn source<'py>(
    api: &'py Api,
    scene: &Object<'py>,
    lights: Vec<Object<'py>>,
    settings: &Settings,
) -> Result<(usize, Vec<Object<'py>>)> {
    let world = scene.attr(c"world")?;
    let mut strengths = Vec::new();
    let world_state = if !world.truth()? {
        None
    } else {
        let tree = world.attr(c"node_tree")?;
        if world.attr(c"use_nodes")?.truth()? && tree.truth()? {
            let mut observed = Vec::new();
            for node in backgrounds(&tree)? {
                let strength = node.attr(c"inputs")?.item(&api.string("Strength")?)?;
                observed.push(Background {
                    linked: strength.attr(c"links")?.truth()?,
                    strength: strength.attr(c"default_value")?.float()?,
                });
                strengths.push(strength);
            }
            Some(World::Nodes {
                backgrounds: observed,
            })
        } else {
            let color = world.attr(c"color")?.items()?;
            let color = std::array::from_fn(|index| color[index].float().map(|value| value as f32));
            let [r, g, b] = color;
            Some(World::Flat {
                color: [r?, g?, b?],
            })
        }
    };
    let observed = lights
        .iter()
        .map(|light| {
            let data = light.attr(c"data")?;
            Ok(ExistingLight {
                data: data.pointer()?,
                energy: data.attr(c"energy")?.float()?,
                hidden: light.attr(c"hide_render")?.truth()?,
            })
        })
        .collect::<Result<Vec<_>>>()?;
    let plan = cycles_lighting::source(
        observed,
        world_state,
        settings.light_strength,
        settings.environment_strength,
    );
    let json = api.json()?;
    for (index, energy) in plan.energies {
        lights[index]
            .attr(c"data")?
            .set(c"energy", &json.encode(&energy)?)?;
    }
    for edit in plan.world_edits {
        match edit {
            WorldEdit::Enable { node: spec } => {
                world.set(c"use_nodes", &api.boolean(true)?)?;
                let tree = world.attr(c"node_tree")?;
                let background = backgrounds(&tree)?
                    .into_iter()
                    .next()
                    .ok_or("找不到 Blender 环境背景节点")?;
                node(api, &tree, &spec, Some(background), &json)?;
            }
            WorldEdit::Set { index, strength } => {
                strengths[index].set(c"default_value", &json.encode(&strength)?)?;
            }
            WorldEdit::Multiply { index, node: spec } => {
                let tree = world.attr(c"node_tree")?;
                let strength = &strengths[index];
                let link = strength.attr(c"links")?.item(&json.encode(&0)?)?;
                let from = link.attr(c"from_socket")?;
                let multiplier = node(api, &tree, &spec, None, &json)?;
                let links = tree.attr(c"links")?;
                let zero = json.encode(&0)?;
                links.method(c"new", &[&from, &multiplier.attr(c"inputs")?.item(&zero)?])?;
                links.method(
                    c"new",
                    &[&multiplier.attr(c"outputs")?.item(&zero)?, strength],
                )?;
            }
        }
    }
    let mut lights: Vec<_> = lights.into_iter().map(Some).collect();
    Ok((
        plan.backgrounds,
        plan.visible
            .into_iter()
            .filter_map(|index| lights[index].take())
            .collect(),
    ))
}

fn preset<'py>(
    api: &'py Api,
    scene: &Object<'py>,
    bpy: &Object<'py>,
    originals: Vec<Object<'py>>,
    settings: &Settings,
) -> Result<Vec<Object<'py>>> {
    let extent = model_extent(&model_bounds(scene, bpy)?.points).ok_or("模型取景边界无效")?;
    let plan = cycles_lighting::preset(settings, extent.center, extent.diagonal)?;
    let yes = api.boolean(true)?;
    for object in originals {
        object.set(c"hide_render", &yes)?;
    }
    let json = api.json()?;
    let data = bpy.attr(c"data")?;
    let lights = data.attr(c"lights")?;
    let objects = data.attr(c"objects")?;
    let collection = scene.attr(c"collection")?.attr(c"objects")?;
    let quaternion = api.import(c"mathutils")?.attr(c"Quaternion")?;
    let mut created = Vec::new();
    for spec in plan["lights"].as_array().ok_or("缺少 Cycles 灯光")? {
        let name = api.string(text(&spec["name"])?)?;
        let light = lights
            .attr(c"new")?
            .call(&[&name], &[(c"type", &api.string(text(&spec["type"])?)?)])?;
        let object = objects.method(c"new", &[&name, &light])?;
        collection.method(c"link", &[&object])?;
        object.set(c"location", &json.encode(&spec["position"])?)?;
        let rotation = quaternion
            .call(&[&json.encode(&spec["orientation"])?], &[])?
            .method(c"to_euler", &[])?;
        object.set(c"rotation_euler", &rotation)?;
        attributes(&light, &spec["attributes"], &json)?;
        created.push(object);
    }
    let spec = &plan["world"];
    let world = data
        .attr(c"worlds")?
        .method(c"new", &[&api.string(text(&spec["name"])?)?])?;
    world.set(c"use_nodes", &yes)?;
    let tree = world.attr(c"node_tree")?;
    tree.attr(c"nodes")?.method(c"clear", &[])?;
    let nodes = spec["nodes"]
        .as_array()
        .ok_or("缺少 Cycles 背景节点")?
        .iter()
        .map(|entry| node(api, &tree, entry, None, &json))
        .collect::<Result<Vec<_>>>()?;
    let socket = |group, address: &Value| -> Result<Object<'_>> {
        let index = serde_json::from_value::<usize>(address[0].clone())?;
        nodes[index].attr(group)?.item(&json.encode(&address[1])?)
    };
    let links = tree.attr(c"links")?;
    for link in spec["links"].as_array().ok_or("缺少 Cycles 背景节点连接")? {
        links.method(
            c"new",
            &[
                &socket(c"outputs", &link[0])?,
                &socket(c"inputs", &link[1])?,
            ],
        )?;
    }
    scene.set(c"world", &world)?;
    Ok(created)
}

pub(crate) fn apply<'py>(
    api: &'py Api,
    scene: &Object<'py>,
    bpy: &Object<'py>,
    options: Value,
) -> Result<Value> {
    if options.is_null() || options.as_object().is_some_and(|value| value.is_empty()) {
        return Ok(Value::Null);
    }
    let settings: Settings = serde_json::from_value(options.clone())?;
    let mut lights = Vec::new();
    for object in scene.attr(c"objects")?.items()? {
        if object.attr(c"type")?.text()? == "LIGHT" {
            lights.push(object);
        }
    }
    let (backgrounds, lights) = if settings.preset == "source" {
        source(api, scene, lights, &settings)?
    } else {
        (1, preset(api, scene, bpy, lights, &settings)?)
    };
    let lights = lights
        .into_iter()
        .map(|light| {
            let data = light.attr(c"data")?;
            Ok(LightReport {
                name: light.attr(c"name")?.text()?.to_owned(),
                kind: data.attr(c"type")?.text()?.to_owned(),
                energy: data.attr(c"energy")?.float()?,
            })
        })
        .collect::<Result<Vec<_>>>()?;
    Ok(cycles_lighting::report(options, backgrounds, lights))
}
