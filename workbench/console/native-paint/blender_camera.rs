//! Configure or move Blender's disposable Cycles camera through RNA.

use crate::{
    blender_api::{Api, Json, Object, Result},
    blender_render_optics::{self, Settings as Optics},
    blender_scene_bounds::{model_bounds, rows, vector},
    camera_framing::{
        aim_negative_z, fit_camera, frame_bounds, model_extent, viewport_camera, CameraPlacement,
        ViewportCamera,
    },
};
use serde::Deserialize;
use serde_json::{json, Value};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Pose {
    projection: String,
    eye: [f32; 3],
    target: [f32; 3],
    up: [f32; 3],
    fov: f64,
    ortho_height: f64,
}

impl Pose {
    fn transform(&self) -> Result<ViewportCamera> {
        viewport_camera(self.eye, self.target, self.up, self.fov)
            .ok_or_else(|| "相机方向或上方向退化".into())
    }
}

#[derive(Deserialize)]
struct Frame {
    width: u32,
    height: u32,
    camera: Option<Pose>,
}

#[derive(Deserialize)]
pub(crate) struct CameraRequest {
    settings: Frame,
    optics: Option<Optics>,
    reuse: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Navigation {
    camera: Pose,
    optics: Option<Optics>,
    update_pose: bool,
    update_ortho: bool,
}

fn link_camera<'py>(
    scene: &Object<'py>,
    data: &Object<'py>,
    name: &Object<'py>,
    bpy_data: &Object<'py>,
) -> Result<Object<'py>> {
    let camera = bpy_data.attr(c"objects")?.method(c"new", &[name, data])?;
    scene
        .attr(c"collection")?
        .attr(c"objects")?
        .method(c"link", &[&camera])?;
    Ok(camera)
}

fn set_transform(
    api: &Api,
    camera: &Object<'_>,
    pose: &ViewportCamera,
    values: &Json<'_>,
) -> Result<()> {
    let matrix = api.import(c"mathutils")?.attr(c"Matrix")?;
    let matrix = matrix.call(&[&values.encode(&pose.matrix)?], &[])?;
    camera.set(c"matrix_world", &matrix)
}

fn read_camera(camera: &Object<'_>, data: &Object<'_>, optics: Option<Value>) -> Result<Value> {
    let matrix: [[f32; 4]; 4] = rows(&camera.attr(c"matrix_world")?)?;
    let mut report = json!({
        "projection": data.attr(c"type")?.text()?,
        "matrixWorld": matrix.map(|row| row.map(f64::from)),
        "lens": data.attr(c"lens")?.float()?,
        "orthoScale": data.attr(c"ortho_scale")?.float()?,
    });
    if let Some(optics) = optics {
        report["optics"] = optics;
    }
    Ok(report)
}

fn view_frame<'py>(data: &Object<'py>, scene: &Object<'py>) -> Result<[[f32; 3]; 4]> {
    rows(&data.attr(c"view_frame")?.call(&[], &[(c"scene", scene)])?)
}

fn fit<'py>(
    api: &'py Api,
    scene: &Object<'py>,
    bpy: &Object<'py>,
    optics: Option<Optics>,
    values: &Json<'py>,
) -> Result<Value> {
    let model = model_bounds(scene, bpy)?;
    let points = &model.points;
    let extent = model_extent(points).ok_or("模型取景边界无效")?;
    let source = scene.attr(c"camera")?;
    let has_source = source.truth()?;
    let context = bpy.attr(c"context")?;
    let bpy_data = bpy.attr(c"data")?;
    let name = api.string("ArachneRenderCamera")?;
    let (orientation, data) = if has_source {
        let depsgraph = context.method(c"evaluated_depsgraph_get", &[])?;
        let evaluated = source.method(c"evaluated_get", &[&depsgraph])?;
        let orientation = evaluated
            .attr(c"matrix_world")?
            .method(c"to_quaternion", &[])?;
        let data = evaluated.attr(c"data")?.method(c"copy", &[])?;
        data.method(c"animation_data_clear", &[])?;
        (orientation, data)
    } else {
        let outward = aim_negative_z([1.0, -1.0, 0.75]);
        let quaternion = api.import(c"mathutils")?.attr(c"Quaternion")?;
        (
            quaternion.call(&[&values.encode(&outward)?], &[])?,
            bpy_data.attr(c"cameras")?.method(c"new", &[&name])?,
        )
    };
    let projection = data.attr(c"type")?;
    let ortho = projection.text()? == "ORTHO";
    if !ortho && projection.text()? != "PERSP" {
        data.set(c"type", &api.string("PERSP")?)?;
    }
    let zero = values.encode(&0)?;
    data.set(c"shift_x", &zero)?;
    data.set(c"shift_y", &zero)?;
    let camera = link_camera(scene, &data, &name, &bpy_data)?;
    scene.set(c"camera", &camera)?;
    if ortho {
        data.set(c"ortho_scale", &values.encode(&1)?)?;
    }
    let source_position = if ortho && has_source {
        vector(&source.attr(c"matrix_world")?.attr(c"translation")?)?
    } else {
        extent.center
    };
    let placement = CameraPlacement {
        center: extent.center,
        orientation: vector(&orientation)?,
        inverse: vector(&orientation.method(c"inverted", &[])?)?,
        source_position,
        frame: view_frame(&data, scene)?,
        size: extent.diagonal,
        ortho,
    };
    let fit = fit_camera(points, &placement).ok_or("相机取景参数无效")?;
    if ortho {
        data.set(c"ortho_scale", &values.encode(&fit.ortho_scale)?)?;
    }
    let rotation = orientation
        .method(c"to_matrix", &[])?
        .method(c"to_4x4", &[])?;
    camera.set(c"matrix_world", &rotation)?;
    camera.set(c"location", &values.encode(&fit.position)?)?;
    data.set(c"clip_start", &values.encode(&fit.clip_start)?)?;
    data.set(c"clip_end", &values.encode(&fit.clip_end)?)?;
    let dof = data.attr(c"dof")?;
    if dof.attr(c"use_dof")?.truth()? {
        dof.set(c"focus_object", &api.import(c"builtins")?.attr(c"None")?)?;
        dof.set(c"focus_distance", &values.encode(&fit.distance)?)?;
    }
    let optics = optics
        .map(|optics| blender_render_optics::apply(api, &camera, optics, fit.distance))
        .transpose()?;
    context.attr(c"view_layer")?.method(c"update", &[])?;
    let inverse = camera
        .attr(c"matrix_world")?
        .method(c"normalized", &[])?
        .method(c"inverted", &[])?;
    let bounds = frame_bounds(
        points,
        &rows(&inverse)?,
        &view_frame(&data, scene)?,
        ortho,
        data.attr(c"clip_start")?.float()?,
        data.attr(c"clip_end")?.float()?,
    )
    .ok_or("模型取景边界无效")?;
    if !bounds.inside {
        return Err("默认相机未完整包含模型，请调整视角后重试".into());
    }
    let mut report = read_camera(&camera, &data, optics)?;
    report["mode"] = json!("auto_fit");
    report["margin"] = json!(1.08);
    report["modelObjects"] = json!(model.names);
    report["ndcBounds"] = json!(bounds.bounds);
    report["boundsInFrame"] = json!(bounds.inside);
    report["scope"] = json!("World bounding boxes of render-visible mesh objects; ground/floor/backdrop excluded. Framing only, not occlusion or artwork acceptance.");
    Ok(report)
}

pub(crate) fn configure<'py>(
    api: &'py Api,
    scene: &Object<'py>,
    request: CameraRequest,
) -> Result<Value> {
    let CameraRequest {
        settings,
        optics,
        reuse,
    } = request;
    let values = api.json()?;
    let render = scene.attr(c"render")?;
    render.set(c"resolution_x", &values.encode(&settings.width)?)?;
    render.set(c"resolution_y", &values.encode(&settings.height)?)?;
    render.set(c"resolution_percentage", &values.encode(&100)?)?;
    let one = values.encode(&1)?;
    render.set(c"pixel_aspect_x", &one)?;
    render.set(c"pixel_aspect_y", &one)?;
    let bpy = api.import(c"bpy")?;
    let Some(requested) = settings.camera else {
        return fit(api, scene, &bpy, optics, &values);
    };
    let pose = requested.transform()?;
    let (camera, data) = if reuse {
        let camera = scene.attr(c"camera")?;
        let data = camera.attr(c"data")?;
        (camera, data)
    } else {
        let name = api.string("ArachneCyclesCamera")?;
        let bpy_data = bpy.attr(c"data")?;
        let data = bpy_data.attr(c"cameras")?.method(c"new", &[&name])?;
        (link_camera(scene, &data, &name, &bpy_data)?, data)
    };
    set_transform(api, &camera, &pose, &values)?;
    data.set(c"sensor_fit", &api.string("VERTICAL")?)?;
    data.set(c"sensor_height", &values.encode(&24)?)?;
    let projection = if requested.projection == "orthographic" {
        "ORTHO"
    } else {
        "PERSP"
    };
    data.set(c"type", &api.string(projection)?)?;
    data.set(c"lens", &values.encode(&pose.focal_length)?)?;
    data.set(c"ortho_scale", &values.encode(&requested.ortho_height)?)?;
    data.set(c"clip_start", &values.encode(&0.001)?)?;
    data.set(c"clip_end", &values.encode(&1_000_000)?)?;
    scene.set(c"camera", &camera)?;
    let optics = optics
        .map(|optics| blender_render_optics::apply(api, &camera, optics, pose.target_distance))
        .transpose()?;
    bpy.attr(c"context")?
        .attr(c"view_layer")?
        .method(c"update", &[])?;
    let mut report = read_camera(&camera, &data, optics)?;
    report["mode"] = json!("viewport");
    report["autoFit"] = json!(false);
    Ok(report)
}

pub(crate) fn navigate(api: &Api, camera: &Object<'_>, request: Navigation) -> Result<Value> {
    let data = camera.attr(c"data")?;
    let values = api.json()?;
    // Only navigation properties tag the scene during incremental movement.
    if request.update_pose {
        let pose = request.camera.transform()?;
        set_transform(api, camera, &pose, &values)?;
        if request
            .optics
            .is_some_and(|optics| optics.enabled && optics.focus_mode == "target")
        {
            let dof = data.attr(c"dof")?;
            let previous = dof.attr(c"focus_distance")?.float()?;
            let distance = pose.target_distance;
            let tolerance = 1e-6 * previous.abs().max(distance.abs()).max(1.0);
            if (previous - distance).abs() > tolerance {
                dof.set(c"focus_distance", &values.encode(&distance)?)?;
            }
        }
    }
    if request.update_ortho {
        data.set(
            c"ortho_scale",
            &values.encode(&request.camera.ortho_height)?,
        )?;
    }
    Ok(Value::Null)
}
