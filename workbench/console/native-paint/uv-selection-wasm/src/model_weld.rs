//! Exact-position aliases for primitives without complete source topology.

use crate::mesh_vectors::Point;
use std::{
    collections::HashMap,
    slice::{from_raw_parts, from_raw_parts_mut},
};

fn position_key(point: Point) -> [u64; 3] {
    point.map(|value| {
        if value == 0.0 {
            0
        } else if value.is_nan() {
            f64::NAN.to_bits()
        } else {
            value.to_bits()
        }
    })
}

/// # Safety
/// Positions, representatives and members each contain `count` elements.
/// Offsets contains `count + 1` entries. All buffers are disjoint and aligned.
#[no_mangle]
pub unsafe extern "C" fn weld_model_positions(
    positions: *const Point,
    count: usize,
    representatives: *mut u32,
    members: *mut u32,
    offsets: *mut u32,
) {
    let (positions, representatives, members, offsets) = unsafe {
        (
            from_raw_parts(positions, count),
            from_raw_parts_mut(representatives, count),
            from_raw_parts_mut(members, count),
            from_raw_parts_mut(offsets, count + 1),
        )
    };
    offsets.fill(0);
    let mut first = HashMap::new();
    for (vertex, (&point, representative)) in
        positions.iter().zip(representatives.iter_mut()).enumerate()
    {
        *representative = *first.entry(position_key(point)).or_insert(vertex as u32);
        offsets[*representative as usize + 1] += 1;
    }
    for vertex in 0..count {
        offsets[vertex + 1] += offsets[vertex];
    }
    // Fill each group backwards to retain the order of the original vertices.
    for (vertex, &representative) in representatives.iter().enumerate().rev() {
        let end = &mut offsets[representative as usize + 1];
        *end -= 1;
        members[*end as usize] = vertex as u32;
    }
    offsets.copy_within(1.., 0);
    offsets[count] = count as u32;
}
