//! Prepare native Cycles light geometry and environment color.

use crate::render_lighting::{profile, rotate};
use crate::transfer::decode_srgb64;
use std::ffi::{c_char, CStr};

#[repr(C)]
pub(crate) struct Light {
    position: [f32; 3],
    energy: f64,
    size: f64,
}

#[repr(C)]
pub(crate) struct Rig {
    lights: [Light; 3],
    environment: [f64; 3],
}

/// # Safety
/// The preset is a NUL-terminated string. All arrays and the result are
/// initialized, with the result disjoint from the inputs.
#[no_mangle]
pub(crate) unsafe extern "C" fn arachne_cycles_light_rig_v1(
    preset: *const c_char,
    center: &[f32; 3],
    radius: f64,
    rotation: f64,
    gain: f64,
    color: &[u8; 3],
    result: &mut Rig,
) -> bool {
    let Ok(preset) = unsafe { CStr::from_ptr(preset) }.to_str() else {
        return false;
    };
    let Some(profile) = profile(preset) else {
        return false;
    };
    let angle = rotation.to_radians().sin_cos();
    result.lights = std::array::from_fn(|i| {
        let rotated = rotate(profile.positions[i], angle);
        // Blender Vector operations performed this step at float precision.
        let position =
            std::array::from_fn(|axis| center[axis] + rotated[axis] as f32 * radius as f32);
        Light {
            position,
            energy: profile.intensities[1][i] * radius * radius * gain,
            size: profile.sizes[i] * radius,
        }
    });
    result.environment = color.map(|channel| decode_srgb64(f64::from(channel) / 255.0));
    true
}
