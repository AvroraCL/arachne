//! Color selection and scanline flood fill for the drawing workspace.

use crate::color_pixels::{srgb_byte, BUCKETS};
use crate::transfer::select_transfer;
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

fn byte(value: f32) -> u8 {
    (value.clamp(0.0, 1.0) * 255.0).round_ties_even() as u8
}

fn sparse_flood_matches(
    ids: &[i32], alpha: &[f32], premult: &[[f32; 3]], width: usize,
    [top, bottom, left, right]: [usize; 4], seed: i32, tolerance: u8,
    encode: impl Fn([f32; 3]) -> [u8; 3], matches: &mut [u8],
) {
    let straight = |opacity: f32, premult: [f32; 3]| {
        if opacity > 0.0 { encode(premult.map(|c| c / opacity)) } else { [0; 3] }
    };
    let (seed_a, seed_rgb) = ids.binary_search(&seed).map_or((0, [0; 3]), |index| {
        (byte(alpha[index]), straight(alpha[index], premult[index]))
    });
    let transparent_matches = seed_a <= tolerance && seed_rgb.iter().all(|&value| value <= tolerance);
    matches.fill(transparent_matches as u8);

    let start = ids.partition_point(|&id| id < (top * width) as i32);
    let end = ids.partition_point(|&id| id < (bottom * width) as i32);
    let tile_width = right - left;
    for i in start..end {
        let id = ids[i] as usize;
        let col = id % width;
        if (left..right).contains(&col) {
            let opacity = alpha[i];
            let hits = byte(opacity).abs_diff(seed_a) <= tolerance &&
                straight(opacity, premult[i]).iter().zip(seed_rgb).all(|(&a, b)| a.abs_diff(b) <= tolerance);
            matches[(id / width - top) * tile_width + col - left] = hits as u8;
        }
    }
}

/// Compare the seed with the encoded colors of a sparse pixel layer.
///
/// # Safety
/// Sorted unique IDs, alpha and RGB contain count matching entries.
/// Bounds are [top, bottom, left, right] within the layer. The output
/// covers their rectangle and is disjoint from the sources. If non-null,
/// the two sRGB buffers hold quantization codes and their next boundaries.
#[no_mangle]
pub unsafe extern "C" fn arachne_sparse_flood_matches_v1(
    ids: *const i32, alpha: *const f32, premult: *const [f32; 3], count: usize,
    width: usize, bounds: &[usize; 4], seed: i32, tolerance: u8,
    kind: u8, params: &[f32; 3], gray: bool, codes: *const [u8; BUCKETS + 1],
    boundaries: *const [f32; 256], output: *mut u8,
) {
    let [top, bottom, left, right] = *bounds;
    let (ids, alpha, premult, output) = unsafe {
        (from_raw_parts(ids, count), from_raw_parts(alpha, count), from_raw_parts(premult, count),
         from_raw_parts_mut(output, (bottom - top) * (right - left)))
    };
    if let (Some(codes), Some(boundaries)) = unsafe { (codes.as_ref(), boundaries.as_ref()) } {
        sparse_flood_matches(ids, alpha, premult, width, *bounds, seed, tolerance,
            |rgb| rgb.map(|value| srgb_byte(value, codes, boundaries)), output);
    } else {
        let transfer = select_transfer::<true>(kind);
        sparse_flood_matches(ids, alpha, premult, width, *bounds, seed, tolerance,
            |rgb| transfer(rgb, *params, gray).map(byte), output);
    }
}
