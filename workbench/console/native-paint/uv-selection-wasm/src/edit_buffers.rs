//! GLB edit buffers. Preserve the first accessor index as the topological
//! identity, without stringifying positions or merging split UV corners.
use crate::mesh_vectors::{cross, difference, dot, Point};
use std::{collections::HashMap, slice};

/// # Safety
/// Caller supplies count initialized positions and count disjoint output IDs.
#[no_mangle]
pub unsafe extern "C" fn edit_vertex_ids(p: *const Point, out: *mut u32, count: usize) -> bool {
    let points = unsafe { slice::from_raw_parts(p, count) };
    let ids = unsafe { slice::from_raw_parts_mut(out, count) };
    let mut seen = HashMap::with_capacity(count);
    for (i, (&point, id)) in points.iter().zip(ids).enumerate() {
        if !point.iter().all(|x| x.is_finite()) {
            return false;
        }
        let key = point.map(|x| if x == 0. { 0 } else { x.to_bits() });
        *id = *seen.entry(key).or_insert(i as u32);
    }
    true
}

/// # Safety
/// Input holds three rows per triangle (xyz, normal, uv, normal present).
/// The output holds eight floats per corner in separate GLB attribute planes.
#[no_mangle]
pub unsafe extern "C" fn edit_triangles(
    input: *const [[f64; 9]; 3],
    out: *mut f32,
    triangles: usize,
) -> u32 {
    let faces = unsafe { slice::from_raw_parts(input, triangles) };
    let output = unsafe { slice::from_raw_parts_mut(out, triangles * 24) };
    let (pos, rest) = output.split_at_mut(triangles * 9);
    let (norm, uv) = rest.split_at_mut(triangles * 9);
    for (t, face) in faces.iter().enumerate() {
        let [a, b, c] = face.map(|v| [v[0], v[1], v[2]]);
        let normal = cross(difference(b, a), difference(c, a));
        let length = dot(normal, normal);
        if length < 1e-26 {
            return 1;
        }
        let factor = 1. / length.sqrt();
        for (j, row) in face.iter().enumerate() {
            let i = 3 * t + j;
            for k in 0..3 {
                pos[3 * i + k] = row[k] as f32;
                norm[3 * i + k] = if row[8] != 0. {
                    row[k + 3]
                } else {
                    normal[k] * factor
                } as f32;
            }
            uv[2 * i] = row[6] as f32;
            uv[2 * i + 1] = row[7] as f32;
        }
    }
    if output.iter().all(|v| v.is_finite()) {
        0
    } else {
        2
    }
}

/// Validate the source before emitting shared-index copies. Never weld UV or
/// split-normal rows, even when the geometric positions are equal.
///
/// # Safety
/// xyz has vertices rows. indices has copies * faces rows, the first faces
/// initialized by the host. Both are aligned, non-overlapping allocations.
#[no_mangle]
pub unsafe extern "C" fn edit_repeat_indices(
    xyz: *const [f32; 3],
    vertices: usize,
    indices: *mut [u32; 3],
    faces: usize,
    copies: usize,
    mirror: bool,
) -> u32 {
    if faces == 0
        || copies == 0
        || vertices.checked_mul(copies).is_none()
        || faces.checked_mul(copies).is_none()
    {
        return 2;
    }
    let points = unsafe { slice::from_raw_parts(xyz, vertices) };
    let rows = unsafe { slice::from_raw_parts_mut(indices, faces * copies) };
    let (source, rest) = rows.split_at_mut(faces);
    for tri in source.iter() {
        if tri.iter().any(|&i| i as usize >= vertices) {
            return 2;
        }
        let [a, b, c] = tri.map(|i| points[i as usize].map(f64::from));
        let n = cross(difference(b, a), difference(c, a));
        let d = dot(n, n);
        if !d.is_finite() {
            return 2;
        }
        if d < 1e-26 {
            return 1;
        }
    }
    for (j, chunk) in rest.chunks_exact_mut(faces).enumerate() {
        let base = ((j + 1) * vertices) as u32;
        for (src, dst) in source.iter().zip(chunk) {
            *dst = src.map(|i| i + base);
            if mirror {
                dst.reverse();
            }
        }
    }
    0
}
