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
/// Positions and representatives each contain `count` elements and are disjoint.
#[no_mangle]
pub unsafe extern "C" fn weld_model_positions(
    positions: *const Point,
    count: usize,
    representatives: *mut u32,
) {
    let (positions, representatives) = unsafe {
        (
            from_raw_parts(positions, count),
            from_raw_parts_mut(representatives, count),
        )
    };
    position_aliases(positions, representatives);
}

pub(crate) fn position_aliases(positions: &[Point], representatives: &mut [u32]) {
    let mut first = HashMap::new();
    for (vertex, (&point, representative)) in
        positions.iter().zip(representatives.iter_mut()).enumerate()
    {
        *representative = *first.entry(position_key(point)).or_insert(vertex as u32);
    }
}
