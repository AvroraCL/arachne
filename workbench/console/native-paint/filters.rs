//! Extended box passes shared by Gaussian adjustments and feathered masks.

use crate::composite::{select_blend, straight, NORMAL};
use crate::transfer::select_transfer;
use std::slice::{from_raw_parts, from_raw_parts_mut};

struct BoxPass {
    padding: usize,
    width: usize,
    edge: f32,
    divisor: f64,
    samples: Vec<f32>,
    totals: Vec<f64>,
}

impl BoxPass {
    fn lines(
        &mut self,
        pixels: &mut [f32],
        start: usize,
        stride: usize,
        length: usize,
        lanes: usize,
    ) {
        let rows = length + 2 * self.padding;
        let samples = &mut self.samples[..rows * lanes];
        let totals = &mut self.totals[..(rows + 1) * lanes];
        if stride == lanes {
            let live_start = self.padding * lanes;
            let live_end = live_start + length * lanes;
            samples[live_start..live_end].copy_from_slice(&pixels[start..start + length * lanes]);
            for row in samples[..live_start].chunks_exact_mut(lanes) {
                row.copy_from_slice(&pixels[start..start + lanes]);
            }
            let last = start + (length - 1) * lanes;
            for row in samples[live_end..].chunks_exact_mut(lanes) {
                row.copy_from_slice(&pixels[last..last + lanes]);
            }
        } else {
            for (index, row) in samples.chunks_exact_mut(lanes).enumerate() {
                let source = start + index.saturating_sub(self.padding).min(length - 1) * stride;
                row.copy_from_slice(&pixels[source..source + lanes]);
            }
        }

        // Preserve the reference's prefix order, including repeated edge
        // samples. The outer taps round to f32 before joining the f64 sum.
        totals[..lanes].fill(0.0);
        if lanes == 1 {
            let mut total = 0.0;
            for (&value, out) in samples.iter().zip(&mut totals[1..]) {
                total += f64::from(value);
                *out = total;
            }
        } else {
            for (index, row) in samples.chunks_exact(lanes).enumerate() {
                let (previous, next) = totals.split_at_mut((index + 1) * lanes);
                let previous = &previous[index * lanes..];
                for ((out, &total), &value) in next[..lanes].iter_mut().zip(previous).zip(row) {
                    *out = total + f64::from(value);
                }
            }
        }

        for row in 0..length {
            let out = start + row * stride;
            let near = row * lanes;
            let far = (row + self.width + 1) * lanes;
            let after_near = &totals[near + lanes..near + 2 * lanes];
            let after_core = &totals[far..far + lanes];
            let outer_near = &samples[near..near + lanes];
            let outer_far = &samples[far..far + lanes];
            for lane in 0..lanes {
                let core = after_core[lane] - after_near[lane];
                let edge = (outer_near[lane] + outer_far[lane]) * self.edge;
                pixels[out + lane] = ((core + f64::from(edge)) / self.divisor) as f32;
            }
        }
    }
}

pub(crate) fn gaussian_box(radius: f64) -> (usize, f64) {
    let variance = radius * radius / 3.0;
    let half = (((1.0 + 12.0 * variance).sqrt() - 1.0) / 2.0).floor();
    let inner_variance = half * (half + 1.0) / 3.0;
    let edge = (2.0 * half + 1.0) * (variance - inner_variance)
        / (2.0 * ((half + 1.0) * (half + 1.0) - variance));
    (half as usize, edge.clamp(0.0, 1.0))
}

#[no_mangle]
pub extern "C" fn arachne_gaussian_box_v1(radius: f64, edge: &mut f64) -> usize {
    let (half, weight) = gaussian_box(radius);
    *edge = weight;
    half
}

pub(crate) fn blur(pixels: &mut [f32], height: usize, width: usize, channels: usize, half: usize, edge: f64) {
    let padding = half + 1;
    let box_width = 2 * half + 1;
    let row_length = width * channels;
    let strip = (32 * channels).min(row_length);
    let scratch_size = ((height + 2 * padding) * strip).max((width + 2 * padding) * channels);
    let mut pass = BoxPass {
        padding,
        width: box_width,
        edge: edge as f32,
        divisor: box_width as f64 + 2.0 * edge,
        samples: vec![0.0; scratch_size],
        totals: vec![0.0; scratch_size + strip],
    };
    for _ in 0..3 {
        if height > 1 {
            for start in (0..row_length).step_by(strip) {
                pass.lines(pixels, start, row_length, height, strip.min(row_length - start));
            }
        }
        if width > 1 {
            for row in 0..height {
                pass.lines(pixels, row * row_length, channels, width, channels);
            }
        }
    }
}

/// Blur in place using three vertical/horizontal extended box passes.
///
/// # Safety
/// The pointer is aligned and writable for height * width * channels floats.
/// Dimensions are positive and all padded scratch sizes fit in memory.
#[no_mangle]
pub unsafe extern "C" fn arachne_gaussian_blur_v1(
    pixels: *mut f32,
    height: usize,
    width: usize,
    channels: usize,
    half: usize,
    edge: f64,
) {
    let pixels = unsafe { std::slice::from_raw_parts_mut(pixels, height * width * channels) };
    blur(pixels, height, width, channels, half, edge);
}

#[repr(C)]
pub struct SpatialOptions {
    encode_params: [f32; 3],
    decode_params: [f32; 3],
    opacity: f32,
    amount: f32,
    threshold: f32,
    kind: u8,
    gray: bool,
    mode: u8,
    clipped: bool,
    sharpen: bool,
}

fn mix(back: &mut [f32; 4], filtered: [f32; 4], opacity: f32) {
    for (target, sample) in back.iter_mut().zip(filtered) {
        *target += (sample - *target) * opacity;
    }
}

fn process_rows<'a>(
    mut original: impl FnMut(usize) -> &'a mut [[f32; 4]],
    blurred: impl Fn(usize) -> &'a [[f32; 4]],
    [width, height]: [usize; 2],
    mask: Option<&[f32]>,
    options: &SpatialOptions,
    mut filter: impl FnMut(&[f32; 4], &[f32; 4]) -> [f32; 4],
) {
    for y in 0..height {
        if let Some(weights) = mask {
            let weights = &weights[y * width..(y + 1) * width];
            for ((back, low), &weight) in original(y).iter_mut().zip(blurred(y)).zip(weights) {
                if weight != 0.0 {
                    let value = filter(back, low);
                    mix(back, value, options.opacity * weight);
                }
            }
        } else {
            for (back, low) in original(y).iter_mut().zip(blurred(y)) {
                let value = filter(back, low);
                mix(back, value, options.opacity);
            }
        }
    }
}

/// Composite a Gaussian or unsharp mask pass onto its original pixels.
/// # Safety
/// At each signed row stride, both planes hold width initialized RGBA
/// pixels and are disjoint. Target rows are writable and do not overlap.
/// Mask is null or holds width * height initialized f32 coverage values.
/// Options is readable and its color and blend codes are valid.
#[no_mangle]
pub unsafe extern "C" fn arachne_spatial_composite_v1(
    target: *mut [f32; 4], target_stride: isize, blurred: *const [f32; 4], blurred_stride: isize,
    width: usize, height: usize, mask: *const f32, options: *const SpatialOptions,
) {
    let original = |y| unsafe { from_raw_parts_mut(target.offset(y as isize * target_stride), width) };
    let blurred = |y| unsafe { from_raw_parts(blurred.offset(y as isize * blurred_stride), width) };
    let mask = if mask.is_null() { None } else { Some(unsafe { from_raw_parts(mask, width * height) }) };
    let options = unsafe { &*options };
    let blend = select_blend(options.mode);
    if options.sharpen {
        let encode = select_transfer::<true>(options.kind);
        let decode = select_transfer::<false>(options.kind);
        let encoded = options.kind != 0 || options.gray;
        let mut prior = None;
        process_rows(original, blurred, [width, height], mask, options, |back, low| {
            let base = straight(back);
            let smooth = if low[3] > 0.0 { straight(low) } else { base };
            let key = [base, smooth].map(|color| color.map(f32::to_bits));
            let color = match prior {
                Some((last, color)) if last == key => color,
                _ => {
                    let [signal, smooth] = if encoded {
                        [base, smooth].map(|rgb| encode(rgb, options.encode_params, options.gray))
                    } else {
                        [base, smooth]
                    };
                    let detail: [f32; 3] = std::array::from_fn(|i| signal[i] - smooth[i]);
                    let active = options.threshold == 0.0 ||
                        detail.iter().any(|value| value.abs() >= options.threshold);
                    let sharpened = std::array::from_fn(|i| {
                        let delta = if active { detail[i] * options.amount } else { 0.0 };
                        (signal[i] + delta).clamp(0.0, 1.0)
                    });
                    let color = if encoded { decode(sharpened, options.decode_params, options.gray) } else { sharpened };
                    let color = if options.mode == NORMAL { color } else { blend(base, color) };
                    prior = Some((key, color));
                    color
                }
            };
            let a = back[3];
            [color[0] * a, color[1] * a, color[2] * a, a]
        });
    } else if options.clipped || options.mode != NORMAL {
        process_rows(original, blurred, [width, height], mask, options, |back, low| {
            let base = straight(back);
            let mut color = if low[3] > 0.0 { straight(low) } else { base };
            let a = back[3];
            if options.mode != NORMAL {
                let mixed = blend(base,color);
                for (channel, mixed) in color.iter_mut().zip(mixed) {
                    *channel += a * (mixed - *channel);
                }
            }
            let alpha = if options.clipped { a } else { low[3] };
            [color[0] * alpha, color[1] * alpha, color[2] * alpha, alpha]
        });
    } else {
        process_rows(original, blurred, [width, height], mask, options, |_, low| *low);
    }
}

fn include_row<T: PartialOrd + Default + Copy>(
    row: &[T],
    stride: usize,
    y: usize,
    bounds: &mut [usize; 4],
) {
    let mut samples = row.iter().step_by(stride);
    if let Some(left) = samples.clone().position(|&value| value > T::default()) {
        let right = samples.rposition(|&value| value > T::default()).unwrap() + 1;
        bounds[0] = bounds[0].min(y);
        bounds[1] = y + 1;
        bounds[2] = bounds[2].min(left);
        bounds[3] = bounds[3].max(right);
    }
}

pub(crate) fn alpha_bounds_from_rows<'a, T: PartialOrd + Default + Copy + 'a>(
    rows: impl Iterator<Item = &'a [T]>,
    width: usize,
    height: usize,
    pixel_stride: usize,
) -> [usize; 4] {
    let mut bounds = [height, 0, width, 0];
    for (y, row) in rows.enumerate() {
        include_row(row, pixel_stride, y, &mut bounds);
    }
    bounds
}

/// Find the occupied rectangle in a normalized document-alpha plane.
///
/// # Safety
/// Each of height input rows contains width alpha values separated by a
/// stride of 1 or 4 elements. The row and pixel strides are in elements.
/// The independent output is writable for four usize values.
#[no_mangle]
pub unsafe extern "C" fn arachne_alpha_bounds_v1(
    alpha: *const std::ffi::c_void,
    height: usize,
    width: usize,
    row_stride: usize,
    pixel_stride: usize,
    is_byte: bool,
    output: *mut [usize; 4],
) {
    use std::slice::from_raw_parts;
    let length = (width - 1) * pixel_stride + 1;
    let bounds = if is_byte {
        let alpha = alpha.cast::<u8>();
        let rows = (0..height).map(|y| unsafe { from_raw_parts(alpha.add(y * row_stride), length) });
        alpha_bounds_from_rows(rows, width, height, pixel_stride)
    } else {
        let alpha = alpha.cast::<f32>();
        let rows = (0..height).map(|y| unsafe { from_raw_parts(alpha.add(y * row_stride), length) });
        alpha_bounds_from_rows(rows, width, height, pixel_stride)
    };
    unsafe { *output = bounds; }
}
