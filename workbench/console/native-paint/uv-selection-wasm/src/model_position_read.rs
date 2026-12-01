//! Gather vertex positions into the viewport selection kernel's working buffer.

use crate::{mesh_attribute::MeshSpan, mesh_position::visit_mesh_positions, mesh_vectors::Point};
use std::slice::{from_raw_parts, from_raw_parts_mut};

/// # Safety
/// The input has span.rows * span.stride aligned components. Three components
/// fit at span.offset. Optional indices has count entries. The buffers and
/// layout are initialized and disjoint from the writable count XYZ points.
#[no_mangle]
pub unsafe extern "C" fn read_model_positions(
    input: *const u8,
    span: &MeshSpan,
    indices: *const u32,
    output: *mut Point,
    count: usize,
) {
    let output = unsafe { from_raw_parts_mut(output, count) };
    let indices = (!indices.is_null()).then(|| unsafe { from_raw_parts(indices, count) });
    unsafe {
        visit_mesh_positions(input, span, indices, count, |row, point| {
            output[row] = point
        })
    };
}
