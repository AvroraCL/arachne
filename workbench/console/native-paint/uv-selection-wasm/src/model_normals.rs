//! Normal recomputation after browser mesh edits.

use crate::{
    draft::round_for_drag,
    mesh_vectors::{cross, difference, dot, Point},
};
use std::slice::{from_raw_parts, from_raw_parts_mut};

fn stored_normal(value: f64, bits: i32, normalized: bool) -> f64 {
    match bits {
        0 => f64::from(value as f32),
        64 => value,
        // Uint8ClampedArray rounds to the nearest even byte on a tie.
        1 => value.clamp(0.0, 255.0).round_ties_even(),
        _ => {
            let signed = bits < 0;
            let width = bits.unsigned_abs();
            let range = (1u64 << width) as f64;
            let maximum = if signed {
                range / 2.0 - 1.0
            } else {
                range - 1.0
            };
            let raw = if normalized {
                round_for_drag(value * maximum)
            } else {
                value.trunc()
            };
            let raw = if raw.is_finite() {
                raw.rem_euclid(range)
            } else {
                0.0
            };
            let raw = if signed && raw >= range / 2.0 {
                raw - range
            } else {
                raw
            };
            if normalized {
                (raw / maximum).max(-1.0)
            } else {
                raw
            }
        }
    }
}

/// Rebuild either indexed area-weighted normals or individual face normals.
/// Indexed accumulation rounds through the original attribute storage after
/// each face, matching the existing Float32 and normalized integer semantics.
///
/// # Safety
/// Positions and normals have count points, and their buffers are disjoint.
/// Indices, when present, has index_count entries.
#[no_mangle]
pub unsafe extern "C" fn calculate_model_normals(
    positions: *const Point,
    normals: *mut Point,
    count: usize,
    indices: *const u32,
    index_count: usize,
    indexed: bool,
    bits: i32,
    normalized: bool,
) -> bool {
    let positions = unsafe { from_raw_parts(positions, count) };
    let normals = unsafe { from_raw_parts_mut(normals, count) };
    let face = |[a, b, c]: [Point; 3]| cross(difference(c, b), difference(a, b));
    if indexed {
        let indices = unsafe { from_raw_parts(indices, index_count) };
        if indices.len() % 3 != 0 || indices.iter().any(|&i| i as usize >= count) {
            return false;
        }
        normals.fill([0.0; 3]);
        for triangle in indices.chunks_exact(3) {
            let ids = [triangle[0], triangle[1], triangle[2]].map(|i| i as usize);
            let weighted = face(ids.map(|i| positions[i]));
            let accumulated = ids.map(|i| {
                std::array::from_fn(|axis| {
                    stored_normal(normals[i][axis] + weighted[axis], bits, normalized)
                })
            });
            for (i, normal) in ids.into_iter().zip(accumulated) {
                normals[i] = normal;
            }
        }
    } else {
        if count % 3 != 0 {
            return false;
        }
        for (triangle, output) in positions.chunks_exact(3).zip(normals.chunks_exact_mut(3)) {
            output.fill(
                face([triangle[0], triangle[1], triangle[2]])
                    .map(|v| stored_normal(v, bits, normalized)),
            );
        }
    }
    for normal in normals {
        let norm = dot(*normal, *normal).sqrt();
        let reciprocal = if norm == 0.0 { 1.0 } else { 1.0 / norm };
        *normal = normal.map(|v| v * reciprocal);
    }
    true
}
