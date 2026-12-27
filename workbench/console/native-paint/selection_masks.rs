//! Selection byte arithmetic and the marching-ants display contour.

use crate::byte_box::BoxFilter;
use crate::byte_mask::smooth_selection;
use std::io::{Cursor, Write};
use std::slice::{from_raw_parts, from_raw_parts_mut};

pub(crate) const PROXY: usize = 512;

fn display_proxy(pixels: &[u8], size: usize) -> Vec<u8> {
    if size == PROXY {
        return pixels.to_vec();
    }
    let mut proxy = vec![0; PROXY * PROXY];
    BoxFilter::new(size, PROXY).resize_pixels(pixels, size, &mut proxy);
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
    let mut path = Cursor::new(unsafe { from_raw_parts_mut(output, capacity) });
    if write_outline(pixels, size, top, left, false, &mut path).is_err() {
        return 0;
    }
    path.position() as usize
}

pub(crate) fn write_outline(pixels: &[u8], size: usize, top: usize, left: usize, fine: bool, path: &mut impl Write) -> std::io::Result<()> {
    let mut proxy = display_proxy(pixels, size);
    let maximum = proxy.iter().copied().max().unwrap_or(0);
    if maximum == 0 {
        let row = (top * PROXY / size).min(PROXY - 1);
        let col = (left * PROXY / size).min(PROXY - 1);
        proxy[row * PROXY + col] = 1;
    } else {
        let threshold = (maximum / 2).clamp(1, 128);
        if fine && size > PROXY && size % PROXY == 0 {
            preserve_hairlines(&mut proxy, pixels, size, threshold);
        }
        for value in &mut proxy {
            *value = u8::from(*value >= threshold);
        }
    }
    write_runs::<true>(&proxy, path)?;
    write_runs::<false>(&proxy, path)
}

// A box average hides a detached thin line next to a broad selection.
// Inspect only mixed proxy cells away from existing borders. The coverage
// PNG and the original alpha used to make the mask stay untouched.
fn preserve_hairlines(proxy: &mut [u8], pixels: &[u8], size: usize, threshold: u8) {
    let stride = size / PROXY;
    let mut missing = Vec::new();
    for (i, &value) in proxy.iter().enumerate() {
        if value == 0 || value >= threshold {
            continue;
        }
        let (x, y) = (i % PROXY, i / PROXY);
        let adjacent = (x > 0 && proxy[i - 1] >= threshold)
            || (x + 1 < PROXY && proxy[i + 1] >= threshold)
            || (y > 0 && proxy[i - PROXY] >= threshold)
            || (y + 1 < PROXY && proxy[i + PROXY] >= threshold);
        if adjacent {
            continue;
        }
        let offset = y * stride * size + x * stride;
        if (0..stride).any(|j| pixels[offset + j * size..][..stride].iter().any(|&v| v >= threshold)) {
            missing.push(i);
        }
    }
    for i in missing {
        proxy[i] = threshold;
    }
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
    let sampled = if operation == 4 { &[] } else { unsafe { from_raw_parts(sampled, count) } };
    combine(base, sampled, operation, output);
}

pub(crate) fn combine(base: &[u8], sampled: &[u8], operation: u8, output: &mut [u8]) {
    if operation == 4 {
        for (value, &a) in output.iter_mut().zip(base) {
            *value = 255 - a;
        }
        return;
    }
    let pairs = output.iter_mut().zip(base.iter().copied().zip(sampled.iter().copied()));
    pairs.for_each(|(value, (a, b))| *value = combined_coverage(a, b, operation));
}

pub(crate) fn combined_coverage(a: u8, b: u8, operation: u8) -> u8 {
    match operation {
        0 => a.max(b),
        1 => a.min(255 - b),
        3 => a.saturating_sub(b),
        _ => a.min(b),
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
