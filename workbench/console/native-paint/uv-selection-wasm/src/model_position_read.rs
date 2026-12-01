//! Gather typed Three.js vertex positions from a bounded raw buffer span.

use crate::{
    mesh_attribute::{integer_max, MeshSpan},
    mesh_vectors::Point,
};
use std::slice::{from_raw_parts, from_raw_parts_mut};

fn gather<T: Copy>(
    input: &[T],
    span: &MeshSpan,
    indices: Option<&[u32]>,
    output: &mut [Point],
    decode: impl Fn(T) -> f64,
) {
    let stride = span.stride as usize;
    for (row, point) in output.iter_mut().enumerate() {
        let local = indices.map_or(row, |indices| {
            indices[row].wrapping_sub(span.start) as usize
        });
        if local < span.rows as usize {
            let start = local * stride + span.offset as usize;
            *point = [
                decode(input[start]),
                decode(input[start + 1]),
                decode(input[start + 2]),
            ];
        } else {
            *point = [f64::NAN; 3];
        }
    }
}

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
    let length = span.rows as usize * span.stride as usize;
    let output = unsafe { from_raw_parts_mut(output, count) };
    let indices = (!indices.is_null()).then(|| unsafe { from_raw_parts(indices, count) });
    macro_rules! read {
        ($type:ty, $decode:expr) => {{
            let input = unsafe { from_raw_parts(input.cast::<$type>(), length) };
            gather(input, span, indices, output, $decode);
        }};
    }
    macro_rules! integer {
        ($type:ty,$bits:literal) => {
            if span.normalized == 0 {
                read!($type, f64::from)
            } else {
                let max = integer_max($bits);
                read!($type, |value| (f64::from(value) / max).max(-1.0))
            }
        };
    }
    match span.bits {
        0 => read!(f32, f64::from),
        64 => read!(f64, |value| value),
        1 => read!(u8, f64::from),
        8 => integer!(u8, 8),
        -8 => integer!(i8, -8),
        16 => integer!(u16, 16),
        -16 => integer!(i16, -16),
        32 => integer!(u32, 32),
        -32 => integer!(i32, -32),
        _ => unreachable!("unknown mesh attribute storage"),
    }
}
