//! Batch-transform the captured vertices of a browser modeling gesture.

use core::slice::{from_raw_parts, from_raw_parts_mut};

type Point = [f64; 3];

fn transformed([x, y, z]: Point, matrix: &[f64; 16]) -> Point {
    let component = |axis| matrix[axis] * x + matrix[axis + 4] * y + matrix[axis + 8] * z + matrix[axis + 12];
    let reciprocal = 1.0 / component(3);
    [component(0) * reciprocal, component(1) * reciprocal, component(2) * reciprocal]
}

fn map_batch(
    positions: &mut [Point], matrix: &[f64; 16], bounds: Option<&mut [Point; 2]>,
    mut scatter: impl FnMut(usize, Point),
) {
    if let Some([low, high]) = bounds {
        for (row, position) in positions.iter_mut().enumerate() {
            *position = transformed(*position, matrix);
            for axis in 0..3 {
                let value = position[axis];
                low[axis] = if low[axis].is_nan() || value.is_nan() { f64::NAN } else { low[axis].min(value) };
                high[axis] = if high[axis].is_nan() || value.is_nan() { f64::NAN } else { high[axis].max(value) };
            }
            scatter(row, *position);
        }
    } else {
        for (row, position) in positions.iter_mut().enumerate() {
            *position = transformed(*position, matrix);
            scatter(row, *position);
        }
    }
}

/// Transform a compact batch, optionally writing into a packed Float32 mesh
/// and expanding a bounding box using the unrounded f64 coordinates.
///
/// # Safety
/// Positions is writable for count points and bounds, if present, has two.
/// When the mesh is supplied, indices has count entries and mesh has
/// mesh_count entries. All buffers are aligned, initialized and disjoint.
#[no_mangle]
pub unsafe extern "C" fn transform_viewport_vertices(
    positions: *mut Point, count: usize, matrix: &[f64; 16], bounds: *mut [Point; 2],
    indices: *const u32, mesh: *mut [f32; 3], mesh_count: usize,
) {
    let positions = unsafe { from_raw_parts_mut(positions, count) };
    let bounds = unsafe { bounds.as_mut() };
    if mesh.is_null() {
        map_batch(positions, matrix, bounds, |_, _| {});
    } else {
        let (indices, mesh) = unsafe { (from_raw_parts(indices, count), from_raw_parts_mut(mesh, mesh_count)) };
        map_batch(positions, matrix, bounds, |row, point| {
            if let Some(target) = mesh.get_mut(indices[row] as usize) {
                *target = point.map(|value| value as f32);
            }
        });
    }
}
