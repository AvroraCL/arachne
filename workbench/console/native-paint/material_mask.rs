//! Model-space generators for editable material masks.

use crate::material_ramp::GraphSamples;
use std::ffi::c_void;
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

fn dot(a: [f32; 3], b: [f32; 3]) -> f32 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

fn edge_coverage(
    point: [f32; 3], triangle: &[[f32; 3]; 3], angles: &[f32; 3],
    direction: u8, minimum: f32, width: f32, softness: f32, weight_angle: bool,
) -> f32 {
    let mut coverage = 0.0_f32;
    for (side, &signed_angle) in angles.iter().enumerate() {
        let angle = match direction {
            0 => signed_angle,
            1 => -signed_angle,
            _ => signed_angle.abs(),
        };
        if !(angle >= minimum) {
            continue;
        }
        let start = triangle[side];
        let end = triangle[(side + 1) % 3];
        let edge = std::array::from_fn(|axis| end[axis] - start[axis]);
        let delta = std::array::from_fn(|axis| point[axis] - start[axis]);
        let along = (dot(delta, edge) / dot(edge, edge).max(1e-30)).clamp(0.0, 1.0);
        let offset = std::array::from_fn(|axis| delta[axis] - along * edge[axis]);
        let distance = dot(offset, offset).sqrt();
        let mut value = smooth((1.0 - distance / width) / softness);
        if weight_angle {
            value *= (angle / 90.0).min(1.0);
        }
        if value.is_nan() {
            return value;
        }
        coverage = coverage.max(value);
    }
    coverage
}

/// Evaluate distance to eligible creases in a single pass over the tile.
///
/// # Safety
/// Points describe point_count aligned, initialized f32 triples, and owners
/// holds point_count i32 or i64 entries. Triangles and angles have face_count
/// entries each. IDs and output have count entries and output is disjoint.
#[no_mangle]
pub unsafe extern "C" fn arachne_material_edge_wear_v1(
    points: &GraphSamples, point_count: usize, owners: *const c_void, owners_wide: bool,
    triangles: *const [[f32; 3]; 3], angles: *const [f32; 3], face_count: usize,
    ids: *const isize, count: usize, direction: u8, minimum: f32, width: f32, softness: f32,
    weight_angle: bool, output: *mut MaybeUninit<f32>,
) -> bool {
    let (ids, triangles, angles, output) = unsafe {
        (from_raw_parts(ids, count), from_raw_parts(triangles, face_count),
         from_raw_parts(angles, face_count), from_raw_parts_mut(output, count))
    };
    for (&index, destination) in ids.iter().zip(output) {
        let index = index as usize;
        if index >= point_count {
            return false;
        }
        let owner = unsafe {
            if owners_wide { *owners.cast::<i64>().add(index) }
            else { i64::from(*owners.cast::<i32>().add(index)) }
        } as usize;
        let (Some(triangle), Some(angles)) = (triangles.get(owner), angles.get(owner)) else {
            return false;
        };
        let point = std::array::from_fn(|axis| unsafe { points.sample::<f32>(index, axis) });
        destination.write(edge_coverage(point, triangle, angles, direction, minimum, width, softness, weight_angle));
    }
    true
}
