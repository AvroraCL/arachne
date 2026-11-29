//! Evaluate linear-light color nodes for material graph tiles.

use std::ffi::c_void;
use std::mem::MaybeUninit;
use std::slice::{from_raw_parts, from_raw_parts_mut};

macro_rules! mix_rgb {
    ($name:ident, $kind:ty) => {
        fn $name(a: [$kind; 3], b: [$kind; 3], factor: $kind) -> [$kind; 3] {
            let inverse = 1.0 - factor;
            std::array::from_fn(|c| a[c] * inverse + b[c] * factor)
        }
    };
}

mix_rgb!(mix_rgb32, f32);
mix_rgb!(mix_rgb64, f64);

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
        ($kind:ty, $mix:ident) => {{
            let factors = unsafe { from_raw_parts(factors.cast::<$kind>(), count) };
            if stops.is_null() {
                let [low, high] = unsafe { *colors.cast::<[[f32; 3]; 2]>() };
                let output = unsafe { from_raw_parts_mut(output.cast::<MaybeUninit<[$kind; 3]>>(), count) };
                for (&factor, destination) in factors.iter().zip(output) {
                    destination.write($mix(low.map(<$kind>::from), high.map(<$kind>::from), factor.clamp(0.0, 1.0)));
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
        blend!(f64, mix_rgb64);
    } else {
        blend!(f32, mix_rgb32);
    }
}

#[repr(C)]
#[derive(Clone, Copy)]
pub struct GraphSamples {
    pub(crate) samples: *const u8,
    pub(crate) row_stride: isize,
    pub(crate) channel_stride: isize,
    pub(crate) kind: u8,
}

impl GraphSamples {
    pub(crate) unsafe fn sample<T: Copy>(&self, row: usize, channel: usize) -> T {
        let offset = row as isize * self.row_stride + channel as isize * self.channel_stride;
        unsafe { *self.samples.offset(offset).cast::<T>() }
    }

    pub(crate) unsafe fn scalar_f64(&self, row: usize) -> f64 {
        unsafe {
            match self.kind {
                0 => f64::from(self.sample::<f32>(row, 0)),
                1 => self.sample::<f64>(row, 0),
                _ => self.sample::<i64>(row, 0) as f64,
            }
        }
    }

    unsafe fn rgb<T: Copy>(&self, row: usize) -> [T; 3] {
        std::array::from_fn(|c| unsafe { self.sample(row, c) })
    }

    unsafe fn weighted(&self, row: usize, weight: f64, factor_wide: bool) -> [f64; 3] {
        if self.kind == 1 {
            unsafe { self.rgb::<f64>(row) }.map(|c| c * weight)
        } else {
            let pixel = unsafe { self.rgb::<f32>(row) };
            if factor_wide {
                pixel.map(|c| f64::from(c) * weight)
            } else {
                // A f32 color and a f32 factor round before adding a
                // second color, even when the final output is f64.
                pixel.map(|c| f64::from(c * weight as f32))
            }
        }
    }
}

/// Combine separately authored or connected scalar channels into RGB.
///
/// # Safety
/// Each input has count readable aligned scalar samples at its declared stride,
/// or one broadcast sample at zero stride. Output is disjoint and writable
/// for count RGB values. An f32 or i64 output requires all inputs to match it.
#[no_mangle]
pub unsafe extern "C" fn arachne_combine_material_rgb_v1(
    inputs: &[GraphSamples; 3], count: usize, output_kind: u8, output: *mut c_void,
) {
    macro_rules! pack {
        ($kind:ty, $read:expr) => {{
            let output = unsafe { from_raw_parts_mut(output.cast::<MaybeUninit<[$kind; 3]>>(), count) };
            for (row, rgb) in output.iter_mut().enumerate() {
                rgb.write(std::array::from_fn(|c| $read(&inputs[c], row)));
            }
        }};
    }
    match output_kind {
        0 => pack!(f32, |input: &GraphSamples, row| unsafe { input.sample::<f32>(row, 0) }),
        1 => pack!(f64, |input: &GraphSamples, row| unsafe { input.scalar_f64(row) }),
        _ => pack!(i64, |input: &GraphSamples, row| unsafe { input.sample::<i64>(row, 0) }),
    }
}

/// Mix two RGB inputs, each constant or sampled, with clamped factors.
/// # Safety
/// Inputs are descriptors for colors A and B and the scalar factor. Each
/// sampled element is aligned and initialized at the given byte stride;
/// broadcast inputs use a zero row stride. Output has count RGB pixels,
/// using f64 when any input is f64. There is no input/output overlap.
#[no_mangle]
pub unsafe extern "C" fn arachne_mix_material_colors_v1(
    inputs: *const [GraphSamples; 3], count: usize, output: *mut c_void,
) {
    let [a, b, factor] = unsafe { &*inputs };
    if a.kind == 0 && b.kind == 0 && factor.kind == 0 {
        let output = unsafe { from_raw_parts_mut(output.cast::<MaybeUninit<[f32; 3]>>(), count) };
        for (row, destination) in output.iter_mut().enumerate() {
            let weight = unsafe { factor.sample::<f32>(row, 0) }.clamp(0.0, 1.0);
            destination.write(mix_rgb32(unsafe { a.rgb(row) }, unsafe { b.rgb(row) }, weight));
        }
    } else {
        let output = unsafe { from_raw_parts_mut(output.cast::<MaybeUninit<[f64; 3]>>(), count) };
        for (row, destination) in output.iter_mut().enumerate() {
            let factor_wide = factor.kind == 1;
            let (left, right) = if factor_wide {
                let weight = unsafe { factor.sample::<f64>(row, 0) }.clamp(0.0, 1.0);
                (1.0 - weight, weight)
            } else {
                let weight = unsafe { factor.sample::<f32>(row, 0) }.clamp(0.0, 1.0);
                (f64::from(1.0 - weight), f64::from(weight))
            };
            let (lo, hi) = unsafe { (a.weighted(row, left, factor_wide), b.weighted(row, right, factor_wide)) };
            destination.write(std::array::from_fn(|c| lo[c] + hi[c]));
        }
    }
}
