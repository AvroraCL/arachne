//! Batch-transform the captured vertices of a browser modeling gesture.

use crate::mesh_attribute::{integer_component, MeshSpan};
use core::slice::{from_raw_parts, from_raw_parts_mut};

type Point = [f64; 3];

fn transformed([x, y, z]: Point, matrix: &[f64; 16]) -> Point {
    let component =
        |axis| matrix[axis] * x + matrix[axis + 4] * y + matrix[axis + 8] * z + matrix[axis + 12];
    let reciprocal = 1.0 / component(3);
    [
        component(0) * reciprocal,
        component(1) * reciprocal,
        component(2) * reciprocal,
    ]
}

fn map_batch(
    positions: &mut [Point],
    matrix: &[f64; 16],
    bounds: Option<&mut [Point; 2]>,
    mut scatter: impl FnMut(usize, Point),
) {
    if let Some([low, high]) = bounds {
        for (row, position) in positions.iter_mut().enumerate() {
            *position = transformed(*position, matrix);
            for axis in 0..3 {
                let value = position[axis];
                low[axis] = if low[axis].is_nan() || value.is_nan() {
                    f64::NAN
                } else {
                    low[axis].min(value)
                };
                high[axis] = if high[axis].is_nan() || value.is_nan() {
                    f64::NAN
                } else {
                    high[axis].max(value)
                };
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

fn write_span<T: Copy>(
    mesh: &mut [T],
    span: &MeshSpan,
    positions: &mut [Point],
    matrix: Option<&[f64; 16]>,
    bounds: Option<&mut [Point; 2]>,
    indices: Option<&[u32]>,
    encode: impl Fn(f64) -> T,
) {
    let stride = span.stride as usize;
    let offset = span.offset as usize;
    let mut scatter = |row, point: Point| {
        let vertex = indices.map_or(row as u32, |indices| indices[row]);
        let local = vertex.wrapping_sub(span.start) as usize;
        let values = point.map(&encode);
        if stride == 3 {
            if let Some(out) = mesh.as_chunks_mut::<3>().0.get_mut(local) {
                *out = values;
            }
        } else if local < span.rows as usize {
            let start = local * stride + offset;
            mesh[start..start + 3].copy_from_slice(&values);
        }
    };
    if let Some(matrix) = matrix {
        map_batch(positions, matrix, bounds, scatter);
    } else {
        for (row, &point) in positions.iter().enumerate() {
            scatter(row, point);
        }
    }
}

/// # Safety
/// Positions holds count writable points, disjoint from matrix and bounds.
#[no_mangle]
pub unsafe extern "C" fn transform_viewport_points(
    positions: *mut Point,
    count: usize,
    matrix: &[f64; 16],
    bounds: Option<&mut [Point; 2]>,
) {
    map_batch(
        unsafe { from_raw_parts_mut(positions, count) },
        matrix,
        bounds,
        |_, _| {},
    );
}

/// Apply an optional transform and write its result, or already-computed
/// points, into the selected span. Bounds use unrounded f64 coordinates.
///
/// # Safety
/// Positions holds count writable points. Optional indices has count entries.
/// Mesh holds span.rows * span.stride components in the declared format, and
/// three components fit each row at span.offset. Buffers are aligned, initialized and disjoint.
#[no_mangle]
pub unsafe extern "C" fn transform_viewport_vertices(
    positions: *mut Point,
    count: usize,
    matrix: Option<&[f64; 16]>,
    bounds: Option<&mut [Point; 2]>,
    indices: *const u32,
    mesh: *mut u8,
    span: &MeshSpan,
) {
    let positions = unsafe { from_raw_parts_mut(positions, count) };
    let count = span.rows as usize * span.stride as usize;
    let indices = (!indices.is_null()).then(|| unsafe { from_raw_parts(indices, positions.len()) });
    macro_rules! write {
        ($type:ty, $encode:expr) => {{
            let mesh = unsafe { from_raw_parts_mut(mesh.cast::<$type>(), count) };
            write_span(mesh, span, positions, matrix, bounds, indices, $encode);
        }};
    }
    let normalized = span.normalized != 0;
    match span.bits {
        0 => write!(f32, |value| value as f32),
        64 => write!(f64, |value| value),
        1 => write!(u8, |value| integer_component(value, 1, false) as u8),
        8 => write!(u8, |value| integer_component(value, 8, normalized) as u8),
        -8 => write!(u8, |value| integer_component(value, -8, normalized) as u8),
        16 => write!(u16, |value| integer_component(value, 16, normalized) as u16),
        -16 => write!(u16, |value| integer_component(value, -16, normalized)
            as u16),
        32 => write!(u32, |value| integer_component(value, 32, normalized)),
        -32 => write!(u32, |value| integer_component(value, -32, normalized)),
        _ => unreachable!("unknown mesh attribute storage"),
    }
}
