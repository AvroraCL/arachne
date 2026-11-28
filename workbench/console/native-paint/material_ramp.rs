//! Evaluate linear-light color ramps for material graph tiles.

use std::ffi::c_void;
use std::mem::MaybeUninit;
use std::slice::{from_raw_parts, from_raw_parts_mut};

fn multi_stop<F: Copy + Into<f64>, const FUSED: bool>(
    factors: &[F], output: &mut [MaybeUninit<[f64; 3]>],
    stops: &[f64], colors: &[[f32; 3]],
) {
    let last = stops.len() - 1;
    let slopes = stops.windows(2).zip(colors.windows(2)).map(|(positions, rgb)| {
        std::array::from_fn::<_, 3, _>(|c| {
            (f64::from(rgb[1][c]) - f64::from(rgb[0][c])) / (positions[1] - positions[0])
        })
    }).collect::<Vec<_>>();
    let mut segment = 0;
    for (&factor, pixel) in factors.iter().zip(output) {
        let value = factor.into();
        let rgb = if value.is_nan() {
            [value; 3]
        } else if value <= stops[0] {
            colors[0].map(f64::from)
        } else if value >= stops[last] {
            colors[last].map(f64::from)
        } else {
            if !(stops[segment] <= value && value < stops[segment + 1]) {
                segment = stops.partition_point(|&stop| stop <= value) - 1;
            }
            if value == stops[segment] {
                colors[segment].map(f64::from)
            } else {
                let offset = value - stops[segment];
                std::array::from_fn(|c| {
                    let base = f64::from(colors[segment][c]);
                    let slope = slopes[segment][c];
                    if FUSED { slope.mul_add(offset, base) } else { slope * offset + base }
                })
            }
        };
        pixel.write(rgb);
    }
}

/// Interpolate a batch of ramp factors into linear RGB.
/// # Safety
/// Factors contain count f32 or f64 values, as specified. With null stops,
/// colors has two entries and the output uses the factor precision. Otherwise,
/// stops are strictly increasing, stop_count is at least two, colors has
/// stop_count entries, and output is f64. The buffers are disjoint and aligned.
#[no_mangle]
pub unsafe extern "C" fn arachne_material_ramp_v1(
    factors: *const c_void, count: usize, factors_f64: bool,
    stops: *const f64, stop_count: usize, colors: *const [f32; 3], output: *mut c_void,
    fused: bool,
) {
    macro_rules! blend {
        ($kind:ty) => {{
            let factors = unsafe { from_raw_parts(factors.cast::<$kind>(), count) };
            if stops.is_null() {
                let [low, high] = unsafe { *colors.cast::<[[f32; 3]; 2]>() };
                let output = unsafe { from_raw_parts_mut(output.cast::<MaybeUninit<[$kind; 3]>>(), count) };
                for (&factor, destination) in factors.iter().zip(output) {
                    let factor = factor.clamp(0.0, 1.0);
                    destination.write(std::array::from_fn(|c| {
                        <$kind>::from(low[c]) * (1.0 - factor) + <$kind>::from(high[c]) * factor
                    }));
                }
            } else {
                let (stops, colors, output) = unsafe {
                    (from_raw_parts(stops, stop_count), from_raw_parts(colors, stop_count),
                     from_raw_parts_mut(output.cast::<MaybeUninit<[f64; 3]>>(), count))
                };
                if fused {
                    multi_stop::<$kind, true>(factors, output, stops, colors);
                } else {
                    multi_stop::<$kind, false>(factors, output, stops, colors);
                }
            }
        }};
    }
    if factors_f64 {
        blend!(f64);
    } else {
        blend!(f32);
    }
}
