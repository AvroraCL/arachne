//! Apply and read back the disposable Blender camera's depth of field.

use crate::{
    blender_api::{Api, Object, Result},
    render_camera_math::resolve_lens,
};
use serde::Deserialize;
use serde_json::{json, Value};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Settings {
    pub(crate) enabled: bool,
    pub(crate) focus_mode: String,
    focus_distance: f64,
    f_stop: f64,
    blades: u32,
    rotation: f64,
    ratio: f64,
}

pub(crate) fn apply(
    api: &Api,
    camera: &Object<'_>,
    settings: Settings,
    target: f64,
) -> Result<Value> {
    let optics = camera.attr(c"data")?.attr(c"dof")?;
    let [focus, rotation] = resolve_lens(
        settings.focus_mode == "target",
        target,
        settings.focus_distance,
        settings.rotation,
    );
    let json = api.json()?;
    optics.set(c"use_dof", &api.boolean(settings.enabled)?)?;
    optics.set(c"focus_object", &api.import(c"builtins")?.attr(c"None")?)?;
    optics.set(c"focus_distance", &json.encode(&focus)?)?;
    optics.set(c"aperture_fstop", &json.encode(&settings.f_stop)?)?;
    optics.set(c"aperture_blades", &json.encode(&settings.blades)?)?;
    optics.set(c"aperture_rotation", &json.encode(&rotation)?)?;
    optics.set(c"aperture_ratio", &json.encode(&settings.ratio)?)?;
    Ok(json!({
        "enabled": optics.attr(c"use_dof")?.truth()?,
        "focusMode": settings.focus_mode,
        "focusDistance": optics.attr(c"focus_distance")?.float()?,
        "targetDistance": target,
        "fStop": optics.attr(c"aperture_fstop")?.float()?,
        "blades": optics.attr(c"aperture_blades")?.unsigned()?,
        "rotation": optics.attr(c"aperture_rotation")?.float()?.to_degrees(),
        "ratio": optics.attr(c"aperture_ratio")?.float()?,
    }))
}
