//! Scalar arithmetic for material graph tiles.

use crate::material_ramp::GraphSamples;
use std::ffi::c_void;
use std::mem::MaybeUninit;
use std::slice::from_raw_parts_mut;

const ADD: u8 = 0;
const SUBTRACT: u8 = 1;
const MULTIPLY: u8 = 2;
const DIVIDE: u8 = 3;
const MINIMUM: u8 = 4;
const MAXIMUM: u8 = 5;

macro_rules! float_math {
    ($name:ident, $ty:ty) => {
        fn $name<const OP: u8, const CHECK_ZERO: bool>(a: $ty, b: $ty) -> Option<$ty> {
            if CHECK_ZERO && matches!(OP, MINIMUM | MAXIMUM) && a == 0.0 && b == 0.0
                && a.is_sign_negative() != b.is_sign_negative()
            {
                // NumPy chooses the zero sign differently in its scalar and
                // vector paths. Let it handle this case using the actual layout.
                return None;
            }
            Some(match OP {
                ADD => a + b,
                SUBTRACT => a - b,
                MULTIPLY => a * b,
                MINIMUM => if a.is_nan() || a < b { a } else { b },
                MAXIMUM => if a.is_nan() || a > b { a } else { b },
                _ => unreachable!(),
            })
        }
    };
}

float_math!(math32, f32);
float_math!(math64, f64);

fn integer_math<const OP: u8>(a: i64, b: i64) -> i64 {
    match OP {
        ADD => a.wrapping_add(b),
        SUBTRACT => a.wrapping_sub(b),
        MULTIPLY => a.wrapping_mul(b),
        MINIMUM => a.min(b),
        MAXIMUM => a.max(b),
        _ => unreachable!(),
    }
}

unsafe fn divide(a: &GraphSamples, b: &GraphSamples, row: usize) -> f64 {
    // The denominator's comparison uses its own precision. Two f32
    // inputs also round the quotient to f32 before writing the f64 output.
    if a.kind == 0 && b.kind == 0 {
        let denominator: f32 = unsafe { b.sample(row, 0) };
        return if denominator.abs() > 1e-12 {
            f64::from(unsafe { a.sample::<f32>(row, 0) } / denominator)
        } else { 0.0 };
    }
    let denominator = unsafe { b.scalar_f64(row) };
    if unsafe { valid_divisor(b, row, denominator) } {
        (unsafe { a.scalar_f64(row) }) / denominator
    } else {
        0.0
    }
}

unsafe fn valid_divisor(b: &GraphSamples, row: usize, denominator: f64) -> bool {
    match b.kind {
        0 => (denominator as f32).abs() > 1e-12,
        1 => denominator.abs() > 1e-12,
        _ => unsafe { b.sample::<i64>(row, 0) }.wrapping_abs() > 0,
    }
}

unsafe fn evaluate<const OP: u8, const CHECK_ZERO: bool>(a: &GraphSamples, b: &GraphSamples, result: *mut c_void, count: usize, kind: u8) -> bool {
    macro_rules! write {
        ($ty:ty, $sample:expr) => {{
            let output = unsafe { from_raw_parts_mut(result.cast::<MaybeUninit<$ty>>(), count) };
            for (row, destination) in output.iter_mut().enumerate() {
                let Some(value) = $sample(row) else { return false };
                destination.write(value);
            }
            true
        }};
    }
    if OP == DIVIDE {
        if count == 0 {
            return true;
        }
        if b.row_stride == 0 {
            let denominator = unsafe { b.scalar_f64(0) };
            if !unsafe { valid_divisor(b, 0, denominator) } {
                return write!(f64, |_| Some(0.0));
            }
            return match (a.kind, b.kind) {
                (0, 0) => write!(f64, |row| Some(f64::from(unsafe { a.sample::<f32>(row, 0) } / denominator as f32))),
                (0, _) => write!(f64, |row| Some(f64::from(unsafe { a.sample::<f32>(row, 0) }) / denominator)),
                (1, _) => write!(f64, |row| Some(unsafe { a.sample::<f64>(row, 0) } / denominator)),
                _ => write!(f64, |row| Some((unsafe { a.sample::<i64>(row, 0) } as f64) / denominator)),
            };
        }
        return write!(f64, |row| unsafe { Some(divide(a, b, row)) });
    }
    match kind {
        0 => write!(f32, |row| unsafe { math32::<OP, CHECK_ZERO>(a.sample(row, 0), b.sample(row, 0)) }),
        1 => write!(f64, |row| unsafe { math64::<OP, CHECK_ZERO>(a.scalar_f64(row), b.scalar_f64(row)) }),
        _ => write!(i64, |row| unsafe { Some(integer_math::<OP>(a.sample(row, 0), b.sample(row, 0))) }),
    }
}

/// Apply a material math node to broadcast scalar inputs. False indicates
/// that the caller should handle layout-dependent signed-zero ties.
/// # Safety
/// Input descriptors address count initialized scalars or use a zero stride.
/// Result holds count scalars of the requested precision, disjoint from
/// both inputs. Division always writes f64.
#[no_mangle]
pub unsafe extern "C" fn arachne_material_math_v1(
    inputs: *const [GraphSamples; 2], count: usize, operation: u8, kind: u8, result: *mut c_void,
) -> bool {
    unsafe { run::<true>(&*inputs, count, operation, kind, result) }
}

/// The graph executor can retain the right-hand signed zero on a tie. The
/// stored material channels quantize both signs to the same byte.
pub(crate) unsafe fn evaluate_graph_math(
    inputs: &[GraphSamples; 2], count: usize, operation: u8, kind: u8, output: *mut c_void,
) {
    unsafe { run::<false>(inputs, count, operation, kind, output) };
}

unsafe fn run<const CHECK_ZERO: bool>(
    [a,b]: &[GraphSamples; 2], count: usize, operation: u8, kind: u8, result: *mut c_void,
) -> bool {
    unsafe {
        match operation {
            ADD => evaluate::<ADD, CHECK_ZERO>(a, b, result, count, kind),
            SUBTRACT => evaluate::<SUBTRACT, CHECK_ZERO>(a, b, result, count, kind),
            MULTIPLY => evaluate::<MULTIPLY, CHECK_ZERO>(a, b, result, count, kind),
            DIVIDE => evaluate::<DIVIDE, CHECK_ZERO>(a, b, result, count, kind),
            MINIMUM => evaluate::<MINIMUM, CHECK_ZERO>(a, b, result, count, kind),
            MAXIMUM => evaluate::<MAXIMUM, CHECK_ZERO>(a, b, result, count, kind),
            _ => unreachable!(),
        }
    }
}
