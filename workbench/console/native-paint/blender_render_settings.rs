//! Apply the Cycles policy and pixel-aligned render region through Blender RNA.

use crate::{
    blender_api::{Api, Object, Result},
    cycles_policy::{observe, readings, render_assignments, Assignment},
    render_region::{blender_border, blender_pixels, output_size},
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::ffi::CString;

#[derive(Deserialize)]
pub(crate) struct Settings {
    settings: Value,
    appearance: Option<Value>,
    preview: bool,
}

struct RenderObjects<'py> {
    render: Object<'py>,
    image: Object<'py>,
    cycles: Object<'py>,
    view: Object<'py>,
    display: Object<'py>,
}

impl<'py> RenderObjects<'py> {
    fn new(scene: &Object<'py>) -> Result<Self> {
        let render = scene.attr(c"render")?;
        Ok(Self {
            image: render.attr(c"image_settings")?,
            render,
            cycles: scene.attr(c"cycles")?,
            view: scene.attr(c"view_settings")?,
            display: scene.attr(c"display_settings")?,
        })
    }

    fn target(&self, target: &str) -> Result<&Object<'py>> {
        match target {
            "render" => Ok(&self.render),
            "image" => Ok(&self.image),
            "cycles" => Ok(&self.cycles),
            "view" => Ok(&self.view),
            "display" => Ok(&self.display),
            _ => Err("Cycles 渲染属性目标无效".into()),
        }
    }

    fn assign(&self, api: &Api, assignments: Vec<Assignment>) -> Result<()> {
        let loads = api.import(c"json")?.attr(c"loads")?;
        for (target, property, value) in assignments {
            let input = api.string(&serde_json::to_string(&value)?)?;
            let value = loads.call(&[&input], &[])?;
            self.target(target)?.set(&CString::new(property)?, &value)?;
        }
        Ok(())
    }
}

pub(crate) fn configure(api: &Api, scene: &Object<'_>, input: Settings) -> Result<Value> {
    let objects = RenderObjects::new(scene)?;
    let assignments = render_assignments(
        &input.settings,
        input.appearance.as_ref(),
        objects.render.attr(c"film_transparent")?.truth()?,
        input.preview,
    )?;
    objects.assign(api, assignments)?;
    Ok(Value::Null)
}

pub(crate) fn read_back(api: &Api, scene: &Object<'_>) -> Result<Value> {
    let objects = RenderObjects::new(scene)?;
    let dumps = api.import(c"json")?.attr(c"dumps")?;
    let values = readings()
        .map(|(_, target, property)| {
            let object = objects.target(target)?.attr(&CString::new(property)?)?;
            let encoded = dumps.call(&[&object], &[])?;
            Ok(serde_json::from_str(encoded.text()?)?)
        })
        .collect::<Result<Vec<_>>>()?;
    let observed = observe(values)?;
    let mut display_file = None;
    if let Some((file, assignments)) = observed.preview {
        // Capture the EXR settings above before converting the same buffer for the UI.
        objects.assign(api, assignments)?;
        display_file = Some(file);
    }
    Ok(json!({ "effective": observed.effective, "preview": display_file }))
}

#[derive(Deserialize, Serialize, PartialEq, Eq)]
pub(crate) struct Region {
    frame: [u32; 2],
    pixels: [u32; 4],
    crop: bool,
    output: [u32; 2],
}

pub(crate) fn configure_region(
    api: &Api,
    scene: &Object<'_>,
    region: Option<Region>,
) -> Result<Value> {
    let render = scene.attr(c"render")?;
    let json = api.import(c"json")?;
    let loads = json.attr(c"loads")?;
    let parse = |text: &str| loads.call(&[&api.string(text)?], &[]);
    render.set(
        c"use_border",
        &parse(if region.is_some() { "true" } else { "false" })?,
    )?;
    let crop = region.as_ref().is_some_and(|region| region.crop);
    render.set(
        c"use_crop_to_border",
        &parse(if crop { "true" } else { "false" })?,
    )?;
    let Some(region) = region else {
        return Ok(Value::Null);
    };
    if !crop {
        render
            .attr(c"image_settings")?
            .set(c"color_mode", &api.string("RGBA")?)?;
    }

    let dumps = json.attr(c"dumps")?;
    let property = |name| -> Result<Value> {
        let value = render.attr(name)?;
        let encoded = dumps.call(&[&value], &[])?;
        Ok(serde_json::from_str(encoded.text()?)?)
    };
    let frame = [
        serde_json::from_value(property(c"resolution_x")?)?,
        serde_json::from_value(property(c"resolution_y")?)?,
    ];
    let invalid_region = "渲染区域与相机画面不一致";
    if frame != region.frame {
        return Err(invalid_region.into());
    }
    let border = blender_border(frame, region.pixels).ok_or(invalid_region)?;
    let names = [
        c"border_min_x",
        c"border_min_y",
        c"border_max_x",
        c"border_max_y",
    ];
    // Blender stores the bounds in f32, so recover the actual pixel coordinates.
    for index in [0, 2, 1, 3] {
        render.set(names[index], &parse(&border[index].to_string())?)?;
    }
    let mut stored = [0.; 4];
    for (value, name) in stored.iter_mut().zip(names) {
        *value = serde_json::from_value(property(name)?)?;
    }
    let misaligned = "Blender 渲染边界无法对齐到请求的像素";
    let pixels = blender_pixels(frame, stored).ok_or(misaligned)?;
    let crop = render.attr(c"use_crop_to_border")?.truth()?;
    let actual = Region {
        frame,
        pixels,
        crop,
        output: output_size(frame, pixels, crop),
    };
    if actual != region {
        return Err(misaligned.into());
    }
    Ok(serde_json::to_value(actual)?)
}
