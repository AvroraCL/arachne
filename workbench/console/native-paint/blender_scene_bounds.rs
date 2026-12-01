//! Read render-visible evaluated bounds from Blender's active view layer.

use crate::{
    blender_api::{Object, Result},
    blender_model::{transform_point, Matrix},
    legacy_blender_surface::is_scene_background,
};
use std::collections::HashSet;

fn visible_collections(layer: &Object<'_>, visible: &mut HashSet<u64>) -> Result<()> {
    let collection = layer.attr(c"collection")?;
    if layer.attr(c"exclude")?.truth()? || collection.attr(c"hide_render")?.truth()? {
        return Ok(());
    }
    for object in collection.attr(c"objects")?.items()? {
        visible.insert(object.pointer()?);
    }
    for child in layer.attr(c"children")?.items()? {
        visible_collections(&child, visible)?;
    }
    Ok(())
}

pub(crate) fn vector<const N: usize>(object: &Object<'_>) -> Result<[f32; N]> {
    let values = object.items()?;
    if values.len() != N {
        return Err("Blender 模型取景边界无效".into());
    }
    let mut vector = [0.0; N];
    for (field, value) in vector.iter_mut().zip(values) {
        *field = value.float()? as f32;
    }
    Ok(vector)
}

pub(crate) fn rows<const R: usize, const C: usize>(object: &Object<'_>) -> Result<[[f32; C]; R]> {
    let values = object.items()?;
    if values.len() != R {
        return Err("Blender 模型取景边界无效".into());
    }
    let mut result = [[0.0; C]; R];
    for (row, value) in result.iter_mut().zip(values) {
        *row = vector(&value)?;
    }
    Ok(result)
}

pub(crate) struct ModelBounds {
    pub(crate) points: Vec<[f32; 3]>,
    pub(crate) names: Vec<String>,
}

pub(crate) fn model_bounds(scene: &Object<'_>, bpy: &Object<'_>) -> Result<ModelBounds> {
    let context = bpy.attr(c"context")?;
    let layer = context.attr(c"view_layer")?.attr(c"layer_collection")?;
    let mut visible = HashSet::new();
    visible_collections(&layer, &mut visible)?;
    let depsgraph = context.method(c"evaluated_depsgraph_get", &[])?;
    let mut points = Vec::new();
    let mut names = Vec::new();
    for object in scene.attr(c"objects")?.items()? {
        if object.attr(c"type")?.text()? != "MESH"
            || object.attr(c"hide_render")?.truth()?
            || is_scene_background(object.attr(c"name")?.text()?)
            || !visible.contains(&object.pointer()?)
        {
            continue;
        }
        let evaluated = object.method(c"evaluated_get", &[&depsgraph])?;
        if evaluated.attr(c"data")?.attr(c"vertices")?.len()? == 0 {
            continue;
        }
        let world: Matrix = rows(&evaluated.attr(c"matrix_world")?)?;
        let corners: [[f32; 3]; 8] = rows(&evaluated.attr(c"bound_box")?)?;
        for corner in corners {
            points.push(transform_point(&world, corner));
        }
        names.push(object.attr(c"name")?.text()?.to_owned());
    }
    if points.is_empty() {
        return Err("场景没有可取景的模型表面".into());
    }
    Ok(ModelBounds { points, names })
}
