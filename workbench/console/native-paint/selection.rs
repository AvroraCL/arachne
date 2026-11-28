//! Color selection and scanline flood fill for the drawing workspace.

use std::ops::Range;
use std::slice::{from_raw_parts, from_raw_parts_mut};

fn visit_row(
    matches: &impl Fn(usize, usize) -> bool,
    reached: &mut [u8],
    width: usize,
    row: usize,
    span: Range<usize>,
    value: u8,
    pending: &mut Vec<(usize, Range<usize>)>,
) {
    let offset = row * width;
    let reached = &mut reached[offset..offset + width];
    let mut column = span.start;
    while column < span.end {
        if reached[column] != 0 || !matches(row, column) {
            column += 1;
            continue;
        }

        // A visited run was marked from end to end, so an unvisited
        // matching pixel cannot be part of a previously reached run.
        let mut left = column;
        while left > 0 && matches(row, left - 1) {
            left -= 1;
        }
        let mut right = column + 1;
        while right < width && matches(row, right) {
            right += 1;
        }
        reached[left..right].fill(value);
        pending.push((row, left..right));
        column = right;
    }
}

fn connected_area(
    matches: impl Fn(usize, usize) -> bool,
    [width, height]: [usize; 2],
    [row, column]: [usize; 2],
    value: u8,
    reached: &mut [u8],
) {
    let mut pending = Vec::new();
    visit_row(&matches, reached, width, row, column..column + 1, value, &mut pending);

    // Only overlapping columns connect adjacent rows. Diagonal contact does
    // not extend a contiguous selection.
    while let Some((row, span)) = pending.pop() {
        if row > 0 {
            visit_row(&matches, reached, width, row - 1, span.clone(), value, &mut pending);
        }
        if row + 1 < height {
            visit_row(&matches, reached, width, row + 1, span, value, &mut pending);
        }
    }
}

/// # Safety
/// The caller supplies two non-overlapping buffers of width * height bytes.
/// The seed is inside the image and the output is initialized to zero.
#[no_mangle]
pub unsafe extern "C" fn arachne_connected_area_v1(
    matching: *const u8,
    width: usize,
    height: usize,
    row: usize,
    column: usize,
    reached: *mut u8,
) {
    let count = width * height;
    // The Python binding validates the seed and owns both contiguous buffers.
    let (matching, reached) = unsafe {
        (from_raw_parts(matching, count), from_raw_parts_mut(reached, count))
    };
    connected_area(|y, x| matching[y * width + x] != 0, [width, height], [row, column], 1, reached);
}

/// Sample the composited document in its encoded RGB space. Wand includes
/// alpha in the distance; Color Range uses alpha to weight RGB matches.
/// # Safety
/// RGBA rows each hold width consecutive pixels and are addressable from
/// the first row by the signed stride in pixels. The zero-initialized
/// output is independent and contiguous. The seed is within the image
/// and frame points to four edges ordered [left, top, right, bottom].
#[no_mangle]
pub unsafe extern "C" fn arachne_color_selection_v1(
    rgba: *const [u8; 4],
    width: usize,
    height: usize,
    row_stride: isize,
    x: usize,
    y: usize,
    frame: *const [usize; 4],
    tolerance: u8,
    mode: u8,
    output: *mut u8,
) {
    let (output, [left, top, right, bottom]) = unsafe {
        (from_raw_parts_mut(output, width * height), *frame)
    };
    if left >= right || top >= bottom {
        return;
    }
    let rgba_row = |row| unsafe { from_raw_parts(rgba.offset(row as isize * row_stride), width) };
    let seed = rgba_row(y)[x];
    let rgb_distance = |pixel: [u8; 4]| {
        pixel[0].abs_diff(seed[0]).max(pixel[1].abs_diff(seed[1])).max(pixel[2].abs_diff(seed[2]))
    };
    let wand_matches = |pixel: [u8; 4]| rgb_distance(pixel).max(pixel[3].abs_diff(seed[3])) <= tolerance;
    if mode == 1 {
        let matches = |row, col| {
            (top..bottom).contains(&row) && (left..right).contains(&col) && wand_matches(rgba_row(row)[col])
        };
        // Evaluate connectivity against the source pixels. Small islands
        // do not require a full raster scan or an intermediate match mask.
        connected_area(matches, [width, height], [y, x], 255, output);
        return;
    }
    let rows = output.chunks_exact_mut(width).enumerate().take(bottom).skip(top);
    if mode == 0 {
        for (row, coverage) in rows {
            for (coverage, &pixel) in coverage[left..right].iter_mut().zip(&rgba_row(row)[left..right]) {
                *coverage = if wand_matches(pixel) { 255 } else { 0 };
            }
        }
    } else if seed[3] != 0 {
        let weights: [f64; 256] = std::array::from_fn(|distance| {
            if tolerance == 0 {
                if distance == 0 { 1.0 } else { 0.0 }
            } else {
                (1.0 - distance as f64 / f64::from(tolerance)).max(0.0)
            }
        });
        for (row, coverage) in rows {
            for (coverage, &pixel) in coverage[left..right].iter_mut().zip(&rgba_row(row)[left..right]) {
                *coverage = (weights[usize::from(rgb_distance(pixel))] * f64::from(pixel[3])).round_ties_even() as u8;
            }
        }
    }
}
