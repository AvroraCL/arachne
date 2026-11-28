//! Model-space value noise for an editable material mask.

use crate::material_ramp::GraphSamples;
use std::mem::MaybeUninit;
use std::slice::{from_raw_parts, from_raw_parts_mut};

fn smooth(value: f32) -> f32 {
    let value = value.clamp(0.0, 1.0);
    value * value * (3.0 - 2.0 * value)
}

fn hash_cell(x: u32, y: u32, z: u32, seed: u32) -> f32 {
    let hash = x.wrapping_mul(374761393)
        ^ y.wrapping_mul(668265263)
        ^ z.wrapping_mul(2246822519)
        ^ seed;
    let hash = (hash ^ (hash >> 13)).wrapping_mul(1274126177);
    ((hash ^ (hash >> 16)) >> 8) as f32 / 16777215.0
}

fn noise(coordinates: [f32; 3], seed: u32) -> Option<f32> {
    let cells = coordinates.map(f32::floor);
    // NumPy's float-to-unsigned cast for negative and overflow values
    // depends on the platform and input layout.
    if !cells.iter().all(|cell| (0.0..4294967296.0).contains(cell)) {
        return None;
    }
    let [x, y, z] = cells.map(|cell| cell as u32);
    let factors = std::array::from_fn::<_, 3, _>(|axis| smooth(coordinates[axis] - cells[axis]));
    let weights = factors.map(|value| [1.0 - value, value]);
    let mut total = 0.0;
    // Match the authored summation order and rounding at each corner.
    for (dx, wx) in weights[0].into_iter().enumerate() {
        for (dy, wy) in weights[1].into_iter().enumerate() {
            for (dz, wz) in weights[2].into_iter().enumerate() {
                let value = hash_cell(x.wrapping_add(dx as u32), y.wrapping_add(dy as u32),
                                      z.wrapping_add(dz as u32), seed);
                total += wx * wy * wz * value;
            }
        }
    }
    Some(total)
}

/// Generate a batch of surface-noise mask samples.
///
/// # Safety
/// Points describe point_count aligned, initialized f32 triples. IDs and
/// output have count entries, low has three f32 values, and the output does
/// not alias the inputs. A false return leaves the output partially written.
#[no_mangle]
pub unsafe extern "C" fn arachne_surface_mask_noise_v1(
    points: &GraphSamples,
    point_count: usize,
    ids: *const isize,
    count: usize,
    low: &[f32; 3],
    scale: f32,
    threshold: f32,
    softness: f32,
    seed: u32,
    output: *mut MaybeUninit<f32>,
) -> bool {
    let (ids, output) = unsafe { (from_raw_parts(ids, count), from_raw_parts_mut(output, count)) };
    for (&index, destination) in ids.iter().zip(output) {
        if (index as usize) >= point_count {
            return false;
        }
        let coordinates = std::array::from_fn(|axis| {
            let point = unsafe { points.sample::<f32>(index as usize, axis) };
            (point - low[axis]) * scale
        });
        let Some(value) = noise(coordinates, seed) else {
            return false;
        };
        destination.write(smooth((value - threshold) / softness + 0.5));
    }
    true
}
