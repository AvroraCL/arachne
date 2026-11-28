//! Evaluate procedural Wave Texture from a tile of model UVs.

use std::mem::MaybeUninit;
use std::slice::{from_raw_parts, from_raw_parts_mut};

const BIAS: f32 = 1e-6;
const BOUNDARY_SCALE: f32 = 0.999999;

fn evaluate(
    uv: &[[f32; 2]],
    scale: &[f32],
    phase: &[f32],
    output: &mut [MaybeUninit<f32>],
    angle: impl Fn(f32, f32) -> f32,
    profile: impl Fn(f32) -> f32,
) {
    let scale_step = usize::from(scale.len() != 1);
    let phase_step = usize::from(phase.len() != 1);
    for (i, (&[u, v], destination)) in uv.iter().zip(output).enumerate() {
        let scale = scale[i * scale_step];
        let u = (u * scale + BIAS) * BOUNDARY_SCALE;
        let v = (v * scale + BIAS) * BOUNDARY_SCALE;
        destination.write(profile(angle(u, v) + phase[i * phase_step]));
    }
}

fn with_profile(
    uv: &[[f32; 2]],
    scale: &[f32],
    phase: &[f32],
    output: &mut [MaybeUninit<f32>],
    angle: impl Fn(f32, f32) -> f32,
    profile: u8,
) {
    match profile {
        0 => evaluate(uv, scale, phase, output, angle, |angle| 0.5 - 0.5 * angle.cos()),
        1 => evaluate(uv, scale, phase, output, angle, |angle| {
            let cycles = angle / std::f32::consts::TAU;
            2.0 * (cycles - (cycles + 0.5).floor()).abs()
        }),
        _ => evaluate(uv, scale, phase, output, angle, |angle| {
            let cycles = angle / std::f32::consts::TAU;
            cycles - cycles.floor()
        }),
    }
}

/// Evaluate a Wave node with the authored pattern and profile.
///
/// # Safety
/// UV and output have count entries. Scale and phase each have one entry or
/// count entries. Buffers are aligned and the output does not overlap the inputs.
#[no_mangle]
pub unsafe extern "C" fn arachne_material_wave_v1(
    uv: *const [f32; 2],
    count: usize,
    scale: *const f32,
    scale_count: usize,
    phase: *const f32,
    phase_count: usize,
    pattern: u8,
    profile: u8,
    output: *mut MaybeUninit<f32>,
) {
    let (uv, scale, phase, output) = unsafe {
        (
            from_raw_parts(uv, count),
            from_raw_parts(scale, scale_count),
            from_raw_parts(phase, phase_count),
            from_raw_parts_mut(output, count),
        )
    };
    match pattern {
        0 => with_profile(uv, scale, phase, output, |u, _| 20.0 * u, profile),
        1 => with_profile(uv, scale, phase, output, |_, v| 20.0 * v, profile),
        2 => with_profile(uv, scale, phase, output, |u, v| 10.0 * (u + v + BIAS * BOUNDARY_SCALE), profile),
        _ => with_profile(uv, scale, phase, output, |u, v| 20.0 * u.hypot(v), profile),
    }
}
