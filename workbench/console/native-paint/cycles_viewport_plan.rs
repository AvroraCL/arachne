//! Determine which Blender properties need to change for a viewport command.
use crate::blender_json::{equal_value, return_plan};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::slice::from_raw_parts;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct State {
    scene: [Value; 3],
    revision: u64,
    quality: String,
    settings: Value,
    hidden_objects: Vec<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Request {
    previous: Option<State>,
    current: State,
    has_device: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Plan {
    reload_scene: bool,
    update_material: bool,
    update_visibility: bool,
    update_settings: bool,
    choose_device: bool,
    configure_camera: bool,
    update_pose: bool,
    update_ortho: bool,
    fit_border: bool,
    skip_capture: bool,
}

fn fixed_fields(value: &Value) -> impl Iterator<Item = (&String, &Value)> {
    value
        .as_object()
        .into_iter()
        .flatten()
        .filter(|(key, _)| !matches!(key.as_str(), "camera" | "width" | "height"))
}

fn changed_settings(before: &Value, after: &Value) -> bool {
    fixed_fields(before).count() != fixed_fields(after).count()
        || fixed_fields(after)
            .any(|(key, value)| before.get(key).is_none_or(|old| !equal_value(old, value)))
}

fn plan(request: Request) -> Plan {
    let Request {
        previous,
        current,
        has_device,
    } = request;
    let reload_scene = previous.as_ref().is_none_or(|old| {
        old.scene
            .iter()
            .zip(&current.scene)
            .any(|(a, b)| !equal_value(a, b))
    });
    let previous = previous.as_ref().filter(|_| !reload_scene);
    let changed_revision = previous.is_none_or(|old| old.revision != current.revision);
    let update_material =
        changed_revision || previous.is_none_or(|old| old.quality != current.quality);
    let update_visibility =
        update_material || previous.is_none_or(|old| old.hidden_objects != current.hidden_objects);
    let before = previous.map_or(&Value::Null, |old| &old.settings);
    let after = &current.settings;
    let fit_border = ["width", "height"]
        .iter()
        .any(|key| !equal_value(&before[key], &after[key]));
    let camera_before = &before["camera"];
    let camera_after = &after["camera"];
    let configure_camera = changed_revision
        || fit_border
        || camera_before.is_null()
        || ["projection", "fov"]
            .iter()
            .any(|key| !equal_value(&camera_before[key], &camera_after[key]));
    let update_pose = !configure_camera
        && ["eye", "target", "up"]
            .iter()
            .any(|key| !equal_value(&camera_before[key], &camera_after[key]));
    let update_ortho = !configure_camera
        && camera_after["projection"] == "orthographic"
        && !equal_value(&camera_before["orthoHeight"], &camera_after["orthoHeight"]);
    let update_settings = changed_settings(before, after);
    Plan {
        reload_scene,
        update_material,
        update_visibility,
        update_settings,
        choose_device: update_settings
            && (reload_scene || !has_device || !equal_value(&before["device"], &after["device"])),
        configure_camera,
        update_pose,
        update_ortho,
        fit_border,
        skip_capture: configure_camera
            || update_settings
            || !equal_value(camera_before, camera_after),
    }
}

/// # Safety
/// Input contains length readable bytes and size is writable and disjoint.
/// Release the result with arachne_free_document_png_v1.
#[no_mangle]
pub unsafe extern "C" fn arachne_cycles_viewport_plan_v1(
    input: *const u8,
    length: usize,
    size: &mut usize,
) -> *mut u8 {
    let bytes = unsafe { from_raw_parts(input, length) };
    let result = serde_json::from_slice(bytes)
        .map_err(|_| "Cycles 视口设置无效")
        .map(|request| serde_json::to_vec(&plan(request)));
    return_plan(result, size)
}
