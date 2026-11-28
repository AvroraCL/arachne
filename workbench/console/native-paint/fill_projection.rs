//! Accumulate sampled triplanar fields in atlas coordinates.

use std::ffi::c_void;
use std::slice::{from_raw_parts, from_raw_parts_mut};

#[derive(Clone, Copy)]
enum Samples<'a> {
    Single(&'a [f32]),
    Double(&'a [f64]),
}

impl<'a> Samples<'a> {
    unsafe fn borrow(input: *const c_void, count: usize, double: bool) -> Self {
        if double {
            Self::Double(unsafe { from_raw_parts(input.cast(), count) })
        } else {
            Self::Single(unsafe { from_raw_parts(input.cast(), count) })
        }
    }

    fn at(self, i: usize) -> f64 {
        match self {
            Self::Single(row) => f64::from(row[i]),
            Self::Double(row) => row[i],
        }
    }

    fn double(self) -> bool {
        matches!(self, Self::Double(_))
    }

    fn multiply(self, i: usize, component: f32) -> f64 {
        match self {
            Self::Single(row) => f64::from(row[i] * component),
            Self::Double(row) => row[i] * f64::from(component),
        }
    }
}

struct PlaneBasis<'a> {
    first: usize,
    second: usize,
    sign: &'a [f64],
    tangent: Samples<'a>,
    bitangent: Samples<'a>,
}

fn accumulate<const CHANNELS: usize>(
    values: &mut [[f32; CHANNELS]], ids: &[isize], weight: Samples, field: Samples,
    mut alpha: Option<(&mut [f32], Samples)>, basis: Option<PlaneBasis>,
) {
    let wide = weight.double() || alpha.as_ref().is_some_and(|(_, a)| a.double());
    for (i, &row) in ids.iter().enumerate() {
        let row = row as usize;
        let mut strength = weight.at(i);
        if let Some((coverage, alpha)) = &mut alpha {
            strength *= alpha.at(i);
            coverage[row] = if wide {
                (f64::from(coverage[row]) + strength) as f32
            } else {
                strength = f64::from(strength as f32);
                coverage[row] + strength as f32
            };
        }
        if let Some(plane) = &basis {
            let [x, y, z] = std::array::from_fn(|c| field.at(i * 3 + c) as f32 * 2.0 - 1.0);
            let x = f64::from(x) * plane.sign[i];
            let rotate = |axis: Samples| x * axis.at(row * 3 + plane.first)
                + axis.multiply(row * 3 + plane.second, y);
            for (acc, sample) in values[row].iter_mut().zip([
                rotate(plane.tangent), rotate(plane.bitangent), f64::from(z),
            ]) {
                *acc = (f64::from(*acc) + sample * strength) as f32;
            }
        } else {
            for (c, acc) in values[row].iter_mut().enumerate() {
                let sample = field.at(i * CHANNELS + c) as f32;
                *acc = if wide {
                    (f64::from(*acc) + f64::from(sample) * strength) as f32
                } else {
                    *acc + sample * strength as f32
                };
            }
        }
    }
}

/// Add the next contributing axis to a channel's values and coverage.
/// # Safety
/// Values have rows entries with 1 or 3 components. IDs index those rows.
/// Samples cover count entries, with 1 or 3 components for field and one
/// otherwise. Set precision bits in weight, field, alpha, tangent, bitangent
/// order to indicate f64 rather than f32. Coverage is optional and disjoint;
/// with coverage present, alpha is also present. Normal slopes require a
/// sign per ID and two 3-component basis vectors per row. Axis is 0 to 2.
#[no_mangle]
pub unsafe extern "C" fn arachne_accumulate_fill_plane_v1(
    values: *mut f32, rows: usize, channels: usize, ids: *const isize, count: usize,
    weight: *const c_void, field: *const c_void, alpha: *const c_void, coverage: *mut f32,
    sign: *const f64, tangent: *const c_void, bitangent: *const c_void, axis: usize, precision: u8,
) {
    let double = |field: u8| precision & (1_u8 << field) != 0;
    let (ids, weight, field, alpha, basis) = unsafe {
        (
            from_raw_parts(ids, count),
            Samples::borrow(weight, count, double(0)),
            Samples::borrow(field, count * channels, double(1)),
            (!coverage.is_null()).then(|| (from_raw_parts_mut(coverage, rows), Samples::borrow(alpha, count, double(2)))),
            (!sign.is_null()).then(|| PlaneBasis {
                first: (axis + 1) % 3,
                second: (axis + 2) % 3,
                sign: from_raw_parts(sign, count),
                tangent: Samples::borrow(tangent, rows * 3, double(3)),
                bitangent: Samples::borrow(bitangent, rows * 3, double(4)),
            }),
        )
    };
    if channels == 1 {
        let values = unsafe { from_raw_parts_mut(values.cast::<[f32; 1]>(), rows) };
        accumulate(values, ids, weight, field, alpha, None);
    } else {
        let values = unsafe { from_raw_parts_mut(values.cast::<[f32; 3]>(), rows) };
        accumulate(values, ids, weight, field, alpha, basis);
    }
}

/// Finalize sampled color or tangent normals in place.
/// # Safety
/// Values have rows entries with 1 or 3 components. Coverage, if present,
/// has rows entries. Both buffers are initialized and disjoint. Normal
/// finalization requires 3 components.
#[no_mangle]
pub unsafe extern "C" fn arachne_finish_fill_plane_v1(
    values: *mut f32, coverage: *const f32, rows: usize, channels: usize, normal: bool,
) {
    let values = unsafe { from_raw_parts_mut(values, rows * channels) };
    if !coverage.is_null() {
        let coverage = unsafe { from_raw_parts(coverage, rows) };
        for (pixel, &alpha) in values.chunks_exact_mut(channels).zip(coverage) {
            if alpha > 0.0 {
                pixel.iter_mut().for_each(|c| *c /= alpha);
            }
        }
    }
    if normal {
        for pixel in values.chunks_exact_mut(3) {
            let [x, y, z] = [pixel[0], pixel[1], pixel[2]];
            let length = (x * x + y * y + z * z).sqrt().max(1e-20);
            pixel.iter_mut().for_each(|c| *c = *c / length * 0.5 + 0.5);
        }
    }
}
