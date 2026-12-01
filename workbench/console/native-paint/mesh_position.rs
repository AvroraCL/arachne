//! Read packed and interleaved browser mesh attributes without expanding the mesh.

use crate::mesh_attribute::{integer_max, MeshSpan};
use core::slice::from_raw_parts;

type Point = [f64; 3];

fn visit<T: Copy>(
    input: &[T],
    span: &MeshSpan,
    indices: Option<&[u32]>,
    count: usize,
    decode: impl Fn(T) -> f64,
    mut emit: impl FnMut(usize, Point),
) {
    let stride = span.stride as usize;
    for row in 0..count {
        let local = indices.map_or(row, |indices| {
            indices[row].wrapping_sub(span.start) as usize
        });
        let point = if local < span.rows as usize {
            let start = local * stride + span.offset as usize;
            [
                decode(input[start]),
                decode(input[start + 1]),
                decode(input[start + 2]),
            ]
        } else {
            [f64::NAN; 3]
        };
        emit(row, point);
    }
}

/// # Safety
/// The input has span.rows * span.stride aligned components in span.bits
/// format, with three readable components at span.offset. Optional indices
/// contains count entries. The callback does not mutate the input.
pub(crate) unsafe fn visit_mesh_positions(
    input: *const u8,
    span: &MeshSpan,
    indices: Option<&[u32]>,
    count: usize,
    emit: impl FnMut(usize, Point),
) {
    let length = span.rows as usize * span.stride as usize;
    macro_rules! read {
        ($type:ty, $decode:expr) => {{
            let input = unsafe { from_raw_parts(input.cast::<$type>(), length) };
            visit(input, span, indices, count, $decode, emit);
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
