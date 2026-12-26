//! Rectangular dilation and erosion of 8-bit selection and layer masks.

use std::slice::{from_raw_parts, from_raw_parts_mut};

fn extremum<const EXPAND: bool>(a: u8, b: u8) -> u8 {
    if EXPAND { a.max(b) } else { a.min(b) }
}

fn merge<const EXPAND: bool>(to: &mut [u8], a: &[u8], b: &[u8]) {
    for ((dst, &a), &b) in to.iter_mut().zip(a).zip(b) {
        *dst = extremum::<EXPAND>(a, b);
    }
}

// Combine overlapping intervals of length 1, 2, 4, ... . The last two
// intervals span the requested window even when its size is not a power of
// two. A stride larger than 1 processes adjacent columns simultaneously.
fn intervals<'a, const EXPAND: bool>(
    mut base: &'a mut [u8], mut scratch: &'a mut [u8], window: usize, stride: usize,
) -> (&'a [u8], usize) {
    let mut span = 1;
    let mut length = base.len();
    while span * 2 <= window {
        let step = span * stride;
        merge::<EXPAND>(&mut scratch[..length - step], &base[..length - step], &base[step..length]);
        length -= step;
        span *= 2;
        std::mem::swap(&mut base, &mut scratch);
    }
    (&base[..length], (window - span) * stride)
}

fn vertical<const EXPAND: bool>(pixels: &mut [u8], stride: usize, [left, right]: [usize; 2], radius: usize) {
    let height = pixels.len() / stride;
    let rows = height + 2 * radius;
    let strip = (right - left).min(256);
    let mut base = vec![0; rows * strip];
    let mut scratch = vec![0; rows * strip];
    for x in (left..right).step_by(strip) {
        let lanes = strip.min(right - x);
        let base = &mut base[..rows * lanes];
        for (i, stripe_row) in base.chunks_exact_mut(lanes).enumerate() {
            let row = i.saturating_sub(radius).min(height - 1);
            stripe_row.copy_from_slice(&pixels[row * stride + x..row * stride + x + lanes]);
        }
        let (base, shift) = intervals::<EXPAND>(base, &mut scratch, 2 * radius + 1, lanes);
        for (row, (a, b)) in pixels.chunks_exact_mut(stride)
            .zip(base.chunks_exact(lanes).zip(base[shift..].chunks_exact(lanes)))
        {
            merge::<EXPAND>(&mut row[x..x + lanes], a, b);
        }
    }
}

fn support<'a>(row: &impl Fn(usize) -> &'a [u8], width: usize, height: usize) -> Option<[usize; 4]> {
    let zero = vec![0; width];
    let mut bounds = [width, height, 0, 0];
    for y in 0..height {
        let samples = row(y);
        if samples == zero {
            continue;
        }
        let left = samples.iter().position(|&v| v != 0).unwrap();
        let right = samples.iter().rposition(|&v| v != 0).unwrap() + 1;
        bounds = [bounds[0].min(left), bounds[1].min(y), bounds[2].max(right), y + 1];
    }
    (bounds[2] != 0).then_some(bounds)
}

pub(crate) fn morph<'a, const EXPAND: bool>(
    row: impl Fn(usize) -> &'a [u8], output: &mut [u8], [width, height]: [usize; 2], radius: usize,
) {
    morph_axes::<EXPAND>(row, output, [width, height], [radius; 2]);
}

pub(crate) fn morph_axes<'a, const EXPAND: bool>(
    row: impl Fn(usize) -> &'a [u8], output: &mut [u8], [width, height]: [usize; 2], [rx, ry]: [usize; 2],
) {
    if rx == 0 && ry == 0 {
        for (y, out) in output.chunks_exact_mut(width).enumerate() {
            out.copy_from_slice(row(y));
        }
        return;
    }
    let Some([left, top, right, bottom]) = support(&row, width, height) else { return; };
    // Every pixel outside the padded support stays zero. The same zero
    // padding also keeps an eroded selection from growing at its own bounds.
    let left = left.saturating_sub(rx);
    let top = top.saturating_sub(ry);
    let right = right.saturating_add(rx).min(width);
    let bottom = bottom.saturating_add(ry).min(height);
    let output = &mut output[top * width..bottom * width];
    let columns = right - left;
    let horizontal = rx.min(columns - 1);
    let mut base = vec![0; columns + 2 * horizontal];
    let mut scratch = vec![0; base.len()];
    for (y, out) in output.chunks_exact_mut(width).enumerate() {
        let pixels = &row(top + y)[left..right];
        if horizontal == 0 {
            out[left..right].copy_from_slice(pixels);
        } else {
            base[..horizontal].fill(pixels[0]);
            base[horizontal..horizontal + columns].copy_from_slice(pixels);
            base[horizontal + columns..].fill(pixels[columns - 1]);
            let (base, shift) = intervals::<EXPAND>(&mut base, &mut scratch, 2 * horizontal + 1, 1);
            merge::<EXPAND>(&mut out[left..right], base, &base[shift..]);
        }
    }
    if ry != 0 && bottom - top > 1 {
        vertical::<EXPAND>(output, width, [left, right], ry.min(bottom - top - 1));
    }
}

/// # Safety
/// Width and height are positive. For each y, source + y * row_stride
/// points to width readable bytes. The independent output holds width *
/// height zero-initialized bytes, and padded line sizes are representable.
#[no_mangle]
pub unsafe extern "C" fn arachne_selection_morphology_v1(
    source: *const u8,
    width: usize,
    height: usize,
    row_stride: isize,
    radius: usize,
    expand: bool,
    output: *mut u8,
) {
    let row = |y| unsafe { from_raw_parts(source.offset(y as isize * row_stride), width) };
    let output = unsafe { from_raw_parts_mut(output, width * height) };
    if expand {
        morph::<true>(row, output, [width, height], radius);
    } else {
        morph::<false>(row, output, [width, height], radius);
    }
}
