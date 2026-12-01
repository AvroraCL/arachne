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
        let json = api.json()?;
        for (target, property, value) in assignments {
            let value = json.encode(&value)?;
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
    let json = api.json()?;
    let values = readings()
        .map(|(_, target, property)| {
            let object = objects.target(target)?.attr(&CString::new(property)?)?;
            json.decode(&object)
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
    render.set(c"use_border", &api.boolean(region.is_some())?)?;
    let crop = region.as_ref().is_some_and(|region| region.crop);
    render.set(c"use_crop_to_border", &api.boolean(crop)?)?;
    let Some(region) = region else {
        return Ok(Value::Null);
    };
    if !crop {
        render
            .attr(c"image_settings")?
            .set(c"color_mode", &api.string("RGBA")?)?;
    }

    let frame = [
        u32::try_from(render.attr(c"resolution_x")?.unsigned()?)?,
        u32::try_from(render.attr(c"resolution_y")?.unsigned()?)?,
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
    let json = api.json()?;
    for index in [0, 2, 1, 3] {
        render.set(names[index], &json.encode(&border[index])?)?;
    }
    let mut stored = [0.; 4];
    for (value, name) in stored.iter_mut().zip(names) {
        *value = render.attr(name)?.float()?;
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
