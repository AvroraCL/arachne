//! Color selection and scanline flood fill for the drawing workspace.

use crate::color_pixels::{unit_byte, ColorEncoding};
use std::mem::MaybeUninit;
use std::ops::Range;
use std::slice::{from_raw_parts, from_raw_parts_mut};

fn visit_row(
    matches: &impl Fn(usize, usize, u8) -> bool,
    reached: &mut [u8],
    width: usize,
    row: usize,
    span: Range<usize>,
    value: u8,
    pending: &mut Vec<(usize, Range<usize>)>,
) -> usize {
    let offset = row * width;
    let reached = &mut reached[offset..offset + width];
    let mut column = span.start;
    let mut count = 0;
    while column < span.end {
        if reached[column] == value || !matches(row, column, reached[column]) {
            column += 1;
            continue;
        }

        // A visited run was marked from end to end, so an unvisited
        // matching pixel cannot be part of a previously reached run.
        let mut left = column;
        while left > 0 && matches(row, left - 1, reached[left - 1]) {
            left -= 1;
        }
        let mut right = column + 1;
        while right < width && matches(row, right, reached[right]) {
            right += 1;
        }
        reached[left..right].fill(value);
        count += right - left;
        pending.push((row, left..right));
        column = right;
    }
    count
}

fn connected_area(
    matches: impl Fn(usize, usize, u8) -> bool,
    [width, height]: [usize; 2],
    [row, column]: [usize; 2],
    value: u8,
    reached: &mut [u8],
) -> (usize, [usize; 4]) {
    let mut pending = Vec::new();
    let mut count = visit_row(&matches, reached, width, row, column..column + 1, value, &mut pending);
    let [mut left, mut top, mut right, mut bottom] = [width, height, 0, 0];

    // Only overlapping columns connect adjacent rows. Diagonal contact does
    // not extend a contiguous selection.
    while let Some((row, span)) = pending.pop() {
        left = left.min(span.start);
        right = right.max(span.end);
        top = top.min(row);
        bottom = bottom.max(row + 1);
        if row > 0 {
            count += visit_row(&matches, reached, width, row - 1, span.clone(), value, &mut pending);
        }
        if row + 1 < height {
            count += visit_row(&matches, reached, width, row + 1, span, value, &mut pending);
        }
    }
    (count, [left, top, right, bottom])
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
    connected_area(|y, x, _| matching[y * width + x] != 0, [width, height], [row, column], 1, reached);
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
    let row = |row| unsafe { from_raw_parts(rgba.offset(row as isize * row_stride), width) };
    sample_colors(row, [width, height], [x, y], [left, top, right, bottom], tolerance, mode, output);
}

pub(crate) fn sample_colors<'rows>(
    rgba_row: impl Fn(usize) -> &'rows [[u8; 4]], [width,height]: [usize; 2],
    [x,y]: [usize; 2], [left,top,right,bottom]: [usize; 4], tolerance: u8, mode: u8,
    output: &mut [u8],
) {
    if left >= right || top >= bottom {
        return;
    }
    let seed = rgba_row(y)[x];
    let rgb_distance = |pixel: [u8; 4]| {
        pixel[0].abs_diff(seed[0]).max(pixel[1].abs_diff(seed[1])).max(pixel[2].abs_diff(seed[2]))
    };
    let wand_matches = |pixel: [u8; 4]| rgb_distance(pixel).max(pixel[3].abs_diff(seed[3])) <= tolerance;
    if mode == 1 {
        let matches = |row, col, _| {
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

fn sparse_flood_matches(
    ids: &[i32], alpha: &[f32], premult: &[[f32; 3]], bucket: &Bucket,
    encode: impl Fn([f32; 3]) -> [u8; 3], matches: &mut [u8],
) {
    let [top, bottom, left, right] = bucket.bounds;
    let [row, column] = bucket.seed;
    let width = bucket.atlas_width;
    let seed = (row * width + column) as i32;
    let tolerance = bucket.tolerance;
    let straight = |opacity: f32, premult: [f32; 3]| {
        if opacity > 0.0 { encode(premult.map(|c| c / opacity)) } else { [0; 3] }
    };
    let (seed_a, seed_rgb) = ids.binary_search(&seed).map_or((0, [0; 3]), |index| {
        (unit_byte(alpha[index]), straight(alpha[index], premult[index]))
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
            let hits = unit_byte(opacity).abs_diff(seed_a) <= tolerance &&
                straight(opacity, premult[i]).iter().zip(seed_rgb).all(|(&a, b)| a.abs_diff(b) <= tolerance);
            matches[(id / width - top) * tile_width + col - left] = hits as u8;
        }
    }
}

#[repr(C)]
pub struct Bucket {
    pub(crate) bounds: [usize; 4],
    pub(crate) atlas_width: usize,
    pub(crate) seed: [usize; 2],
    pub(crate) opacity: f32,
    pub(crate) tolerance: u8,
    pub(crate) weighted: bool,
    pub(crate) contiguous: bool,
}

fn bucket_count(bitmap: Option<&[u8]>, selection: Option<&[u8]>, area: usize) -> usize {
    match (bitmap, selection) {
        (Some(bitmap), Some(mask)) => bitmap.iter().zip(mask).filter(|(&v, &s)| v != 0 && s != 0).count(),
        (Some(bitmap), None) | (None, Some(bitmap)) => bitmap.iter().filter(|&&v| v != 0).count(),
        (None, None) => area,
    }
}

type BucketOutput = unsafe extern "C" fn(usize, &mut *mut MaybeUninit<i32>, &mut *mut MaybeUninit<f32>) -> bool;

/// Resolve and emit scan-ordered fill samples on one native call.
///
/// # Safety
/// Sorted unique layer IDs, alpha and RGB contain count matching entries and
/// may be null for an empty layer. Bounds are [top, bottom, left, right] and
/// seed is [row, column] inside the bounds. Atlas IDs fit in i32. The optional
/// selection has one byte per tile pixel. Space is a readable UTF-8 name.
/// The callback lends disjoint writable ID and weight slices of the requested
/// length for the rest of the call.
#[no_mangle]
pub unsafe extern "C" fn arachne_fill_sparse_bucket_v2(
    bucket: &Bucket, ids: *const i32, alpha: *const f32, premult: *const [f32; 3],
    count: usize, selection: *const u8, space: *const u8, space_length: usize, output: BucketOutput,
) {
    let Ok(space) = std::str::from_utf8(unsafe { from_raw_parts(space, space_length) }) else { return };
    let [top, bottom, left, right] = bucket.bounds;
    let area = (right - left) * (bottom - top);
    let selection = (!selection.is_null()).then(|| unsafe { from_raw_parts(selection, area) });
    let (ids, alpha, premult) = if count == 0 {
        (&[][..], &[][..], &[][..])
    } else {
        unsafe { (from_raw_parts(ids, count), from_raw_parts(alpha, count), from_raw_parts(premult, count)) }
    };
    unsafe {
        write_sparse_bucket(bucket, ids, alpha, premult, selection, space, |length| {
            let mut ids = std::ptr::null_mut();
            let mut weights = std::ptr::null_mut();
            output(length, &mut ids, &mut weights).then_some((ids, weights))
        });
    }
}

pub(crate) fn sparse_bucket_samples(
    bucket: &Bucket, ids: &[i32], alpha: &[f32], premult: &[[f32; 3]],
    selection: Option<&[u8]>, space: &str,
) -> (Vec<i32>, Vec<f32>) {
    let (mut texels, mut weights) = (Vec::new(), Vec::new());
    let mut written = 0;
    // The vectors remain exclusively borrowed until the fill completes.
    unsafe {
        write_sparse_bucket(bucket, ids, alpha, premult, selection, space, |length| {
            texels.reserve_exact(length);
            weights.reserve_exact(length);
            written = length;
            Some((texels.spare_capacity_mut().as_mut_ptr(), weights.spare_capacity_mut().as_mut_ptr()))
        });
        texels.set_len(written);
        weights.set_len(written);
    }
    (texels, weights)
}

/// Allocation supplies two disjoint writable buffers for the requested count.
unsafe fn write_sparse_bucket(
    bucket: &Bucket, ids: &[i32], alpha: &[f32], premult: &[[f32; 3]],
    selection: Option<&[u8]>, space: &str,
    allocate: impl FnOnce(usize) -> Option<(*mut MaybeUninit<i32>, *mut MaybeUninit<f32>)>,
) {
    let [top, bottom, left, right] = bucket.bounds;
    let [row, column] = bucket.seed;
    let [width, height] = [right - left, bottom - top];
    let area = width * height;
    let point = (row - top) * width + column - left;
    let selected = |index| selection.is_none_or(|mask| mask[index] != 0);
    if bucket.contiguous && !selected(point) {
        return;
    }

    let mut bitmap = (!ids.is_empty()).then(|| {
        let mut pixels = vec![0; area];
        match ColorEncoding::working(space) {
            ColorEncoding::Table(table) => sparse_flood_matches(ids, alpha, premult, bucket,
                |rgb| rgb.map(|value| table.byte(value)), &mut pixels),
            ColorEncoding::Linear => sparse_flood_matches(ids, alpha, premult, bucket,
                |rgb| rgb.map(unit_byte), &mut pixels),
            ColorEncoding::Working { transfer, params, gray } => sparse_flood_matches(ids, alpha, premult, bucket,
                |rgb| transfer(rgb, params, gray).map(unit_byte), &mut pixels),
        }
        pixels
    });
    let mut accepted = 1;
    let full = [0, 0, width, height];
    let (filled, [x0, y0, x1, y1]) = if !bucket.contiguous {
        (bucket_count(bitmap.as_deref(), selection, area), full)
    } else if bitmap.as_ref().is_none_or(|marks| !marks.contains(&0))
           && selection.is_none_or(|mask| !mask.contains(&0)) {
        (area, full)
    } else {
        let bitmap = bitmap.get_or_insert_with(|| vec![1; area]);
        // Use bit 0 for color matching and bit 1 for visits in the same buffer.
        accepted = 3;
        let seed = [row - top, column - left];
        match selection {
            Some(mask) => connected_area(|r, c, value| value != 0 && mask[r * width + c] != 0,
                [width, height], seed, accepted, bitmap),
            None => connected_area(|_, _, value| value != 0, [width, height], seed, accepted, bitmap),
        }
    };
    if filled == 0 {
        return;
    }

    let Some((out_ids, weights)) = allocate(filled) else {
        return;
    };
    let (out_ids, weights) = unsafe {
        (from_raw_parts_mut(out_ids, filled), from_raw_parts_mut(weights, filled))
    };
    let weighted = bucket.weighted && selection.is_some();
    if filled == area && !weighted {
        for (row, ids) in out_ids.chunks_exact_mut(width).enumerate() {
            let first = (row + top) * bucket.atlas_width + left;
            for (col, id) in ids.iter_mut().enumerate() {
                id.write((first + col) as i32);
            }
        }
        weights.fill(MaybeUninit::new(bucket.opacity));
        return;
    }
    let coverage: [f32; 256] = std::array::from_fn(|value| {
        if weighted { (f64::from(bucket.opacity) * (value as f64 / 255.0)) as f32 }
        else { bucket.opacity }
    });
    let mut next = 0;
    let mut emit = |id, amount: u8| {
        out_ids[next].write(id as i32);
        weights[next].write(coverage[amount as usize]);
        next += 1;
    };
    for row in y0..y1 {
        let first = (row + top) * bucket.atlas_width + left + x0;
        let span = row * width + x0..row * width + x1;
        match (&bitmap, selection) {
            (Some(marks), Some(mask)) => {
                for (col, (&mark, &amount)) in marks[span.clone()].iter().zip(&mask[span]).enumerate() {
                    if mark == accepted && amount != 0 { emit(first + col, amount); }
                }
            }
            (Some(marks), None) => {
                for (col, &mark) in marks[span].iter().enumerate() {
                    if mark == accepted { emit(first + col, 255); }
                }
            }
            (None, Some(mask)) => {
                for (col, &amount) in mask[span].iter().enumerate() {
                    if amount != 0 { emit(first + col, amount); }
                }
            }
            (None, None) => unreachable!("the unmasked full tile is handled above"),
        }
    }
    assert_eq!(next, filled);
}
