//! Generate and transform material UVs and assemble the terminal PBR surface.

use crate::material_ramp::GraphSamples;
use std::ffi::c_void;
use std::mem::MaybeUninit;
use std::slice::{from_raw_parts, from_raw_parts_mut};

/// # Safety
/// The input and output are disjoint, aligned and valid for count elements.
/// Dimensions are positive.
#[no_mangle]
pub unsafe extern "C" fn arachne_material_texel_uvs_v1(
    indices: *const i64,
    count: usize,
    width: i64,
    height: i64,
    output: *mut MaybeUninit<[f64; 2]>,
) {
    let (indices, output) = unsafe { (from_raw_parts(indices, count), from_raw_parts_mut(output, count)) };
    for (&index, pixel) in indices.iter().zip(output) {
        let column = index.rem_euclid(width);
        let row = index.div_euclid(width);
        pixel.write([(column as f64 + 0.5) / width as f64, (row as f64 + 0.5) / height as f64]);
    }
}

/// Apply the material mapping node's scale, rotation and offset to a UV tile.
///
/// # Safety
/// The input describes count aligned pairs in f32 or f64. The output has
/// count aligned pairs in f64 and does not overlap the input.
#[no_mangle]
pub unsafe extern "C" fn arachne_material_map_uvs_v1(
    input: &GraphSamples,
    count: usize,
    scale: f64,
    degrees: f64,
    offset_u: f64,
    offset_v: f64,
    output: *mut MaybeUninit<[f64; 2]>,
) {
    let (sin, cos) = (degrees * std::f64::consts::PI / 180.0).sin_cos();
    let output = unsafe { from_raw_parts_mut(output, count) };
    let transform = |u: f64, v: f64| {
        [u * cos + v * -sin + offset_u, u * sin + v * cos + offset_v]
    };
    if input.kind == 0 {
        // The Python node scaled f32 inputs before promoting for rotation.
        let scale = scale as f32;
        for (row, destination) in output.iter_mut().enumerate() {
            let u = unsafe { input.sample::<f32>(row, 0) } * scale;
            let v = unsafe { input.sample::<f32>(row, 1) } * scale;
            destination.write(transform(u.into(), v.into()));
        }
    } else {
        for (row, destination) in output.iter_mut().enumerate() {
            let u = unsafe { input.sample::<f64>(row, 0) } * scale;
            let v = unsafe { input.sample::<f64>(row, 1) } * scale;
            destination.write(transform(u, v));
        }
    }
}

#[repr(C)]
pub struct SurfaceInput {
    samples: GraphSamples,
    components: usize,
}

fn write_surface<F>(
    inputs: &[SurfaceInput],
    pixels: &mut [MaybeUninit<F>],
    width: usize,
    write: impl Fn(&GraphSamples, usize, usize) -> F,
) {
    let mut offset = 0;
    for input in inputs {
        for channel in 0..input.components {
            let column = offset + channel;
            for (row, pixel) in pixels.chunks_exact_mut(width).enumerate() {
                pixel[column].write(write(&input.samples, row, channel));
            }
        }
        offset += input.components;
    }
}

/// Pack the connected input channels and clamp the terminal surface in one pass.
///
/// # Safety
/// Each input describes a readable, aligned strided field of the specified
/// scalar type (f32, f64 or i64), including zero strides for broadcasts. Their
/// component counts sum to width. Output contains count * width values of
/// the specified precision, aligned and disjoint from all input fields.
#[no_mangle]
pub unsafe extern "C" fn arachne_material_surface_v1(
    inputs: *const SurfaceInput,
    input_count: usize,
    count: usize,
    width: usize,
    output: *mut c_void,
    wide: bool,
) {
    let inputs = unsafe { from_raw_parts(inputs, input_count) };
    macro_rules! pack {
        ($kind:ty) => {{
            let pixels = unsafe { from_raw_parts_mut(output.cast::<MaybeUninit<$kind>>(), count * width) };
            write_surface(inputs, pixels, width, |samples, row, channel| {
                let value = unsafe {
                    match samples.kind {
                        0 => samples.sample::<f32>(row, channel) as $kind,
                        1 => samples.sample::<f64>(row, channel) as $kind,
                        _ => samples.sample::<i64>(row, channel) as $kind,
                    }
                };
                if value.is_nan() { 0.0 } else { value.clamp(0.0, 1.0) }
            })
        }};
    }
    if wide { pack!(f64) } else { pack!(f32) }
}
