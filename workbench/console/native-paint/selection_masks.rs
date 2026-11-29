//! Selection byte arithmetic and the marching-ants display contour.

use crate::byte_mask::smooth_selection;
use std::io::{Cursor, Write};
use std::slice::{from_raw_parts, from_raw_parts_mut};

const PROXY: usize = 512;
const WEIGHT_BITS: u32 = 22;

fn box_axis(size: usize) -> Vec<(std::ops::Range<usize>, u32)> {
    let scale = size as f64 / PROXY as f64;
    let inverse_width = 1.0 / scale.max(1.0);
    let radius = 0.5 * scale.max(1.0);
    (0..PROXY)
        .map(|i| {
            let center = (i as f64 + 0.5) * scale;
            let mut start = (center - radius + 0.5) as usize;
            let mut end = ((center + radius + 0.5) as usize).min(size);
            let inside = |index: usize| {
                let distance = (index as f64 - center + 0.5) * inverse_width;
                distance > -0.5 && distance <= 0.5
            };
            // BOX is uniform over an interval, including the right endpoint.
            while start < end && !inside(start) {
                start += 1;
            }
            while start < end && !inside(end - 1) {
                end -= 1;
            }
            let weight = if start == end {
                0
            } else {
                ((1 << WEIGHT_BITS) as f64 / (end - start) as f64 + 0.5) as u32
            };
            (start..end, weight)
        })
        .collect()
}

fn byte_average(sum: u32, weight: u32) -> u8 {
    ((sum * weight + (1 << (WEIGHT_BITS - 1))) >> WEIGHT_BITS).min(255) as u8
}

fn display_proxy(pixels: &[u8], size: usize) -> Vec<u8> {
    if size == PROXY {
        return pixels.to_vec();
    }
    // Round between the horizontal and vertical passes to preserve the
    // display contour produced by the original 8-bit BOX resampler.
    let axis = box_axis(size);
    let mut horizontal = vec![0; size * PROXY];
    for (source, row) in pixels.chunks_exact(size).zip(horizontal.chunks_exact_mut(PROXY)) {
        for (value, (range, weight)) in row.iter_mut().zip(&axis) {
            let sum = source[range.clone()].iter().map(|&v| u32::from(v)).sum();
            *value = byte_average(sum, *weight);
        }
    }
    let mut proxy = vec![0; PROXY * PROXY];
    for (row, (range, weight)) in proxy.chunks_exact_mut(PROXY).zip(axis) {
        let mut sums = [0_u32; PROXY];
        for source in horizontal[range.start * PROXY..range.end * PROXY].chunks_exact(PROXY) {
            for (sum, &value) in sums.iter_mut().zip(source) {
                *sum += u32::from(value);
            }
        }
        for (value, sum) in row.iter_mut().zip(sums) {
            *value = byte_average(sum, weight);
        }
    }
    proxy
}

fn write_runs<const HORIZONTAL: bool>(mask: &[u8], output: &mut impl Write) -> std::io::Result<()> {
    let inside = |line: usize, sample: usize| {
        let index = if HORIZONTAL { line * PROXY + sample } else { sample * PROXY + line };
        mask[index] != 0
    };
    for line in 0..=PROXY {
        let mut start = None;
        for sample in 0..=PROXY {
            let border = sample < PROXY
                && ((line > 0 && inside(line - 1, sample)) != (line < PROXY && inside(line, sample)));
            if border {
                if start.is_none() {
                    start = Some(sample);
                }
            } else if let Some(first) = start.take() {
                if HORIZONTAL {
                    write!(output, "M{first} {line}H{sample}")?;
                } else {
                    write!(output, "M{line} {first}V{sample}")?;
                }
            }
        }
    }
    Ok(())
}

/// Encode marching ants for a non-empty square selection. The first
/// occupied row and column come from the full-resolution mask.
///
/// # Safety
/// Pixels has size * size bytes for positive size. Output has capacity
/// initialized bytes, disjoint from pixels. Returns zero on a short output.
#[no_mangle]
pub unsafe extern "C" fn arachne_selection_outline_v1(
    pixels: *const u8, size: usize, top: usize, left: usize, output: *mut u8, capacity: usize,
) -> usize {
    let pixels = unsafe { from_raw_parts(pixels, size * size) };
    let mut proxy = display_proxy(pixels, size);
    let maximum = proxy.iter().copied().max().unwrap_or(0);
    if maximum == 0 {
        let row = (top * PROXY / size).min(PROXY - 1);
        let col = (left * PROXY / size).min(PROXY - 1);
        proxy[row * PROXY + col] = 1;
    } else {
        let threshold = (maximum / 2).clamp(1, 128);
        for value in &mut proxy {
            *value = u8::from(*value >= threshold);
        }
    }
    let mut path = Cursor::new(unsafe { from_raw_parts_mut(output, capacity) });
    if write_runs::<true>(&proxy, &mut path).is_err() || write_runs::<false>(&proxy, &mut path).is_err() {
        return 0;
    }
    path.position() as usize
}

/// Combine selection coverage without creating intermediate masks.
///
/// # Safety
/// Base and the disjoint writable output have count bytes. For operations
/// other than inversion, sampled must also hold count bytes.
#[no_mangle]
pub unsafe extern "C" fn arachne_combine_selection_v1(
    base: *const u8, sampled: *const u8, count: usize, operation: u8, output: *mut u8,
) {
    let (base, output) = unsafe { (from_raw_parts(base, count), from_raw_parts_mut(output, count)) };
    if operation == 4 {
        for (value, &a) in output.iter_mut().zip(base) {
            *value = 255 - a;
        }
        return;
    }
    let sampled = unsafe { from_raw_parts(sampled, count) };
    let pairs = output.iter_mut().zip(base.iter().copied().zip(sampled.iter().copied()));
    match operation {
        0 => pairs.for_each(|(value, (a, b))| *value = a.max(b)),
        1 => pairs.for_each(|(value, (a, b))| *value = a.min(255 - b)),
        3 => pairs.for_each(|(value, (a, b))| *value = a.saturating_sub(b)),
        _ => pairs.for_each(|(value, (a, b))| *value = a.min(b)),
    }
}

/// Smooth a packed selection in place, keeping its coverage ramp.
///
/// # Safety
/// Pixels has size * size initialized bytes. Dimensions are positive and
/// the radius is a finite nonnegative selection smoothing parameter.
#[no_mangle]
pub unsafe extern "C" fn arachne_smooth_selection_v1(pixels: *mut u8, size: usize, radius: f32) {
    let pixels = unsafe { from_raw_parts_mut(pixels, size * size) };
    smooth_selection(pixels, size, radius);
}
