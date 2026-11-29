//! Assemble PNG Sub-filtered rows from the path tracer's byte planes.

use core::slice::{from_raw_parts, from_raw_parts_mut};

fn subtract<const N: usize>(pixel: [u8; N], previous: [u8; N]) -> [u8; N] {
    core::array::from_fn(|channel| pixel[channel].wrapping_sub(previous[channel]))
}

fn solid<const N: usize>(dst: &mut [u8], blank: [u8; N], previous: &mut [u8; N]) {
    if let Some((first, rest)) = dst.split_at_mut_checked(N) {
        first.copy_from_slice(&subtract(blank, *previous));
        rest.fill(0);
        *previous = blank;
    }
}

fn filter<const N: usize>(
    row: &mut [u8],
    left: usize,
    count: usize,
    pixels: impl Iterator<Item = [u8; N]>,
    blank: [u8; N],
) {
    row[0] = 1; // PNG Sub
    let (prefix, rest) = row[1..].split_at_mut(left * N);
    let (inside, suffix) = rest.split_at_mut(count * N);
    let mut previous = [0; N];
    solid(prefix, blank, &mut previous);
    for (dst, pixel) in inside.chunks_exact_mut(N).zip(pixels) {
        dst.copy_from_slice(&subtract(pixel, previous));
        previous = pixel;
    }
    solid(suffix, blank, &mut previous);
}

/// # Safety
/// High and non-null low each hold width * rows initialized RGBA pixels in
/// bottom-up order. Bounds describe the visible rectangle in strip pixels.
/// Output is disjoint and holds rows * (1 + width * bpp) bytes. The sample
/// size is eight bytes per pixel when low is present and four otherwise.
#[no_mangle]
pub unsafe extern "C" fn pack_render_png_rows(
    high: *const [u8; 4],
    low: *const [u8; 4],
    width: usize,
    rows: usize,
    bounds: &[i32; 4],
    opaque: bool,
    output: *mut u8,
) {
    let high = unsafe { from_raw_parts(high, width * rows) };
    let low = (!low.is_null()).then(|| unsafe { from_raw_parts(low, width * rows) });
    let stride = 1 + width * if low.is_some() { 8 } else { 4 };
    let output = unsafe { from_raw_parts_mut(output, stride * rows) };
    let [left, top, right, bottom] = *bounds;
    let left = (left.max(0) as usize).min(width);
    let right = (right.max(0) as usize).clamp(left, width);
    let alpha = if opaque { 255 } else { 0 };
    for (y, dst) in output.chunks_exact_mut(stride).enumerate() {
        let start = (rows - 1 - y) * width;
        let (left, right) = if (top..bottom).contains(&(y as i32)) { (left, right) } else { (0, 0) };
        let source = start + left..start + right;
        let pixels = &high[source.clone()];
        if let Some(low) = low {
            let pixels = pixels.iter().zip(&low[source]).map(|(&[r, g, b, a], &[rr, gg, bb, aa])| {
                [r, rr, g, gg, b, bb, a, aa]
            });
            filter(dst, left, right - left, pixels, [0, 0, 0, 0, 0, 0, alpha, alpha]);
        } else {
            filter(dst, left, right - left, pixels.iter().copied(), [0, 0, 0, alpha]);
        }
    }
}
