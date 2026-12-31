//! Normal recomputation after browser mesh edits.

use crate::{
    mesh_attribute::{integer_component, integer_max},
    mesh_vectors::{cross, difference, dot, Point},
};
use std::slice::{from_raw_parts, from_raw_parts_mut};

fn stored_normal(value: f64, bits: i32, normalized: bool) -> f64 {
    match bits {
        64 => value,
        // Uint8ClampedArray rounds to the nearest even byte on a tie.
        1 => value.clamp(0.0, 255.0).round_ties_even(),
        _ => {
            let raw = integer_component(value, bits, normalized);
            let value = if bits < 0 {
                let shift = 32 - bits.unsigned_abs();
                f64::from(((raw << shift) as i32) >> shift)
            } else {
                f64::from(raw)
            };
            if normalized {
                (value / integer_max(bits)).max(-1.0)
            } else {
                value
            }
        }
    }
}

// Decide the storage once per primitive. In particular, a skinned f32
// mesh still rounds each face contribution before adding the next face.
fn accumulate(
    positions: &[Point],
    normals: &mut [Point],
    indices: Option<&[u32]>,
    store: impl Fn(f64) -> f64 + Copy,
) -> bool {
    let count = positions.len();
    let face = |[a, b, c]: [Point; 3]| cross(difference(c, b), difference(a, b));
    if let Some(indices) = indices {
        if indices.len() % 3 != 0 || indices.iter().any(|&i| i as usize >= count) {
            return false;
        }
        normals.fill([0.0; 3]);
        for triangle in indices.chunks_exact(3) {
            let ids = [triangle[0], triangle[1], triangle[2]].map(|i| i as usize);
            let weighted = face(ids.map(|i| positions[i]));
            let accumulated =
                ids.map(|i| std::array::from_fn(|axis| store(normals[i][axis] + weighted[axis])));
            for (i, normal) in ids.into_iter().zip(accumulated) {
                normals[i] = normal;
            }
        }
    } else {
        if count % 3 != 0 {
            return false;
        }
        for (triangle, output) in positions.chunks_exact(3).zip(normals.chunks_exact_mut(3)) {
            output.fill(face([triangle[0], triangle[1], triangle[2]]).map(store));
        }
    }
    true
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
    let indices = indexed.then(|| unsafe { from_raw_parts(indices, index_count) });
    let valid = if bits == 0 {
        accumulate(positions, normals, indices, |v| f64::from(v as f32))
    } else {
        accumulate(positions, normals, indices, |v| {
            stored_normal(v, bits, normalized)
        })
    };
    if !valid {
        return false;
    }
    for normal in normals {
        let norm = dot(*normal, *normal).sqrt();
        let reciprocal = if norm == 0.0 { 1.0 } else { 1.0 / norm };
        *normal = normal.map(|v| v * reciprocal);
    }
    true
}

#[test]
fn shared_vertex_rounds_after_each_face_in_the_destination_format() {
    let xyz = [
        [0.0, 0.0, 0.0],
        [1.0, 0.0, 0.0],
        [0.0, 16777216.0, 0.0],
        [0.0, 1.0, 0.0],
        [0.0, -16777216.0, 0.0],
        [0.0, 0.0, 1.0],
    ];
    // At 2^24 the second face's unit Z contribution rounds away in f32.
    let triangles = [0, 1, 2, 0, 1, 3, 0, 1, 4, 0, 3, 5];
    let normal = |bits| {
        let mut output = [[0.0; 3]; 6];
        assert!(unsafe {
            calculate_model_normals(
                xyz.as_ptr(),
                output.as_mut_ptr(),
                xyz.len(),
                triangles.as_ptr(),
                triangles.len(),
                true,
                bits,
                false,
            )
        });
        output[0]
    };
    assert_eq!(normal(0), [1.0, 0.0, 0.0]);
    let component = 1.0 / 2.0_f64.sqrt();
    assert_eq!(normal(64), [component, 0.0, component]);
}
