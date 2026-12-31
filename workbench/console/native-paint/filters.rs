//! Extended box passes shared by Gaussian adjustments and feathered masks.

use crate::composite::{select_blend, straight, NORMAL};
use crate::drawing_scratch::DrawingScratch;
use crate::feather_mask::DrawingMask;
use crate::registration_cache::write_error;
use crate::transfer::WorkingTransfer;
use std::slice::{from_raw_parts, from_raw_parts_mut};

pub(crate) use crate::box_pass::blur;
use crate::box_pass::blur_occupied;

pub(crate) use crate::filter_footprint::gaussian_box;

#[no_mangle]
pub extern "C" fn arachne_gaussian_box_v1(radius: f64, edge: &mut f64) -> usize {
    let (half, weight) = gaussian_box(radius);
    *edge = weight;
    half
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
    pub(crate) opacity: f32,
    pub(crate) amount: f32,
    pub(crate) threshold: f32,
    pub(crate) mode: u8,
    pub(crate) clipped: bool,
    pub(crate) sharpen: bool,
}

fn mix(back: &mut [f32; 4], filtered: [f32; 4], opacity: f32) {
    for (target, sample) in back.iter_mut().zip(filtered) {
        *target += (sample - *target) * opacity;
    }
}

fn process_rows<'a>(
    rows: impl Iterator<Item = (&'a mut [[f32; 4]], &'a [[f32; 4]])>,
    width: usize,
    mask: Option<&[f32]>,
    options: &SpatialOptions,
    mut filter: impl FnMut(&[f32; 4], &[f32; 4]) -> [f32; 4],
) {
    if let Some(weights) = mask {
        for ((original, blurred), weights) in rows.zip(weights.chunks_exact(width)) {
            for ((back, low), &weight) in original.iter_mut().zip(blurred).zip(weights) {
                if weight != 0.0 {
                    let value = filter(back, low);
                    mix(back, value, options.opacity * weight);
                }
            }
        }
    } else {
        for (original, blurred) in rows {
            for (back, low) in original.iter_mut().zip(blurred) {
                let value = filter(back, low);
                mix(back, value, options.opacity);
            }
        }
    }
}

fn composite_spatial_rows(
    target: &mut [[f32; 4]], row_width: usize, left: usize, width: usize,
    blurred: &[[f32; 4]], mask: Option<&[f32]>, options: &SpatialOptions,
    transfer: Option<&WorkingTransfer>,
) {
    // Finish the blur before starting pointwise work. Rows can be cropped,
    // so pair whole strips of the canvas and the low-pass buffer by height.
    const MIN_PIXELS: usize = crate::mask::DOCUMENT_TILE_PIXELS;
    if (transfer.is_some() || options.mode != NORMAL || options.clipped)
        && blurred.len() >= 2 * MIN_PIXELS
    {
        let rows = MIN_PIXELS.div_ceil(width);
        let mut strips: Vec<_> = target.chunks_mut(row_width * rows)
            .zip(blurred.chunks(width * rows)).collect();
        crate::pixel_bands::for_each_band(&mut strips, 1, |first, band| {
            for (index, (target, low)) in band.iter_mut().enumerate() {
                let start = (first + index) * rows * width;
                let coverage = mask.map(|values| &values[start..start + low.len()]);
                composite_spatial_strip(target, row_width, left, width, low, coverage, options, transfer);
            }
        });
    } else {
        composite_spatial_strip(target, row_width, left, width, blurred, mask, options, transfer);
    }
}

fn composite_spatial_strip(
    target: &mut [[f32; 4]], row_width: usize, left: usize, width: usize,
    blurred: &[[f32; 4]], mask: Option<&[f32]>, options: &SpatialOptions,
    transfer: Option<&WorkingTransfer>,
) {
    let rows = target.chunks_exact_mut(row_width)
        .map(|row| &mut row[left..left + width]).zip(blurred.chunks_exact(width));
    let blend = select_blend(options.mode);
    if let Some(transfer) = transfer {
        let mut prior = None;
        process_rows(rows, width, mask, options, |back, low| {
            let base = straight(back);
            let smooth = if low[3] > 0.0 { straight(low) } else { base };
            let key = [base, smooth].map(|color| color.map(f32::to_bits));
            let color = match prior {
                Some((last, color)) if last == key => color,
                _ => {
                    let [signal, smooth] = if transfer.active {
                        [base, smooth].map(|rgb| transfer.encode(rgb))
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
                    let color = if transfer.active { transfer.decode(sharpened) } else { sharpened };
                    let color = if options.mode == NORMAL { color } else { blend(base, color) };
                    prior = Some((key, color));
                    color
                }
            };
            let a = back[3];
            [color[0] * a, color[1] * a, color[2] * a, a]
        });
    } else if options.clipped || options.mode != NORMAL {
        process_rows(rows, width, mask, options, |back, low| {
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
        process_rows(rows, width, mask, options, |_, low| *low);
    }
}

#[repr(C)]
pub struct SpatialRegion {
    top: usize,
    left: usize,
    width: usize,
    height: usize,
    half: usize,
    edge: f64,
}

/// Determine the occupied rectangle and the blur's sampling margin.
/// # Safety
/// Canvas contains width * height readable RGBA pixels. Output is independent.
#[no_mangle]
pub unsafe extern "C" fn arachne_plan_spatial_filter_v2(
    canvas: *const [f32; 4], width: usize, height: usize,
    radius: f64, options: &SpatialOptions, region: &mut SpatialRegion,
) -> bool {
    let canvas = unsafe { from_raw_parts(canvas, width * height) };
    let Some((planned, _)) = plan_spatial_filter(canvas, width, width, radius, options, 0..height) else { return false };
    *region = planned;
    true
}

pub(crate) fn plan_spatial_filter(
    canvas: &[[f32; 4]], width: usize, grid: usize, radius: f64, options: &SpatialOptions,
    scan: std::ops::Range<usize>,
) -> Option<(SpatialRegion, [usize; 4])> {
    let height = canvas.len() / width;
    // A tile's stride is independent of the authored image's sample density.
    let radius = radius * grid as f64 / 4096.0;
    if radius <= 0.0 || options.sharpen && (options.amount == 0.0 || options.threshold == 1.0) {
        return None;
    }
    let rows = canvas[scan.start * width..scan.end * width]
        .chunks_exact(width).map(|row| &row.as_flattened()[3..]);
    let [top, bottom, left, right] = alpha_bounds_from_rows(rows, width, scan.len(), 4);
    if bottom == 0 {
        return None;
    }
    let (top, bottom) = (top + scan.start, bottom + scan.start);
    let (half, edge) = gaussian_box(radius);
    let padding = 3 * (half + 1);
    let y = top.saturating_sub(padding);
    let x = left.saturating_sub(padding);
    let region = SpatialRegion {
        top: y, left: x, width: (right + padding).min(width) - x,
        height: (bottom + padding).min(height) - y, half, edge,
    };
    Some((region, [top - y, bottom - y, left - x, right - x]))
}

/// Copy, blur and composite the region onto the original drawing.
/// # Safety
/// Region was obtained for this canvas, canvas rows are width RGBA pixels
/// each, and mask data is valid for and disjoint from the full canvas.
/// Options comes from the same validated adjustment. Space is readable for
/// space_length bytes. Error holds capacity bytes.
#[no_mangle]
pub unsafe extern "C" fn arachne_apply_spatial_filter_v4(
    canvas: *mut [f32; 4], width: usize, region: &SpatialRegion,
    options: &SpatialOptions, space: *const u8, space_length: usize,
    mask: Option<&DrawingMask>, error: *mut u8, capacity: usize,
) -> usize {
    let Ok(space) = std::str::from_utf8(unsafe { from_raw_parts(space, space_length) }) else {
        return write_error(Err("invalid working color space".into()), error, capacity);
    };
    let count = (region.top + region.height) * width;
    let canvas = unsafe { from_raw_parts_mut(canvas, count) };
    let occupied = [0, region.height, 0, region.width];
    let result = apply_spatial_filter(canvas, width, region, options, space, mask, occupied);
    write_error(result.map_err(Into::into), error, capacity)
}

/// The final ordinary Gaussian can reuse the compositor's disposable
/// canvas. Only original ink inside the requested rectangle is needed
/// to reproduce the rounded `back + (low - back)` blend at 100% opacity.
pub(crate) fn preview_blur(
    canvas: &mut [[f32; 4]], width: usize, region: &SpatialRegion,
    [y0, y1, x0, x1]: [usize; 4], [top, bottom, left, right]: [usize; 4],
) -> std::io::Result<()> {
    let base_y = region.top;
    let base_x = region.left;
    let canvas = &mut canvas[base_y * width..(base_y + region.height) * width];
    let top = top.saturating_sub(base_y);
    let bottom = bottom.saturating_sub(base_y).min(region.height);
    if top >= bottom || left >= base_x + region.width || right <= base_x {
        return Ok(());
    }
    let occupied = [y0, y1, x0 + base_x, x1 + base_x];
    let start = left.max(occupied[2]);
    let span = right.min(occupied[3]).saturating_sub(start);
    let first = top.max(y0);
    let rows = bottom.min(y1).saturating_sub(first);
    let mut original = DrawingScratch::anonymous((span * rows).max(1))?;
    let saved = original.pixels();
    for y in 0..rows {
        let offset = (first + y) * width + start;
        saved[y * span..(y + 1) * span].copy_from_slice(&canvas[offset..offset + span]);
    }
    blur_occupied(canvas.as_flattened_mut(), region.height, width, 4, region.half, region.edge,
        occupied, Some([top, bottom, left, right]));
    for y in 0..rows {
        let offset = (first + y) * width + start;
        let old = &saved[y * span..(y + 1) * span];
        for (low, &back) in canvas[offset..offset + span].iter_mut().zip(old) {
            let mut value = back;
            mix(&mut value, *low, 1.0);
            *low = value;
        }
    }
    Ok(())
}

pub(crate) fn apply_spatial_filter(
    canvas: &mut [[f32; 4]], width: usize, region: &SpatialRegion, options: &SpatialOptions,
    space: &str, mask: Option<&DrawingMask>, occupied: [usize; 4],
) -> std::io::Result<()> {
    let transfer = options.sharpen.then(|| WorkingTransfer::new(space));
    let SpatialRegion { top, left, width: crop_width, height, half, edge } = *region;
    let canvas = &mut canvas[top * width..(top + height) * width];
    let [y0, y1, x0, x1] = occupied;
    let count = crop_width * height;
    // Large sparse strokes need only touch the pages that contain ink.
    let mut backing = if (y1 - y0) * (x1 - x0) < count / 2 && count <= 4096 * 4096 {
        DrawingScratch::anonymous(count)?
    } else {
        DrawingScratch::new(count, true)?
    };
    let scratch = backing.pixels();
    for y in y0..y1 {
        let source = y * width + left;
        scratch[y * crop_width + x0..y * crop_width + x1]
            .copy_from_slice(&canvas[source + x0..source + x1]);
    }
    blur_occupied(scratch.as_flattened_mut(), height, crop_width, 4, half, edge, occupied, None);
    let Some(mask) = mask else {
        composite_spatial_rows(canvas, width, left, crop_width, scratch, None, options, transfer.as_ref());
        return Ok(());
    };
    // Replay the borrowed mask serially in its original 32-row order.
    // Only immutable coverage enters parallel compositing. Limit the extra
    // plane to 2 MiB and derive absolute pixel IDs from the cropped rows.
    const STRIP: usize = 32;
    let batch = if options.sharpen || options.mode != NORMAL || options.clipped {
        (4 * crate::mask::DOCUMENT_TILE_PIXELS / crop_width / STRIP).max(1) * STRIP
    } else {
        STRIP
    };
    let mut weights = Vec::with_capacity(crop_width * batch.min(height));
    for (tile, (target, blurred)) in canvas.chunks_mut(width * batch)
        .zip(scratch.chunks(crop_width * batch)).enumerate()
    {
        weights.resize(blurred.len(), 0.);
        for (strip, coverage) in weights.chunks_mut(crop_width * STRIP).enumerate() {
            let first = (top + tile * batch + strip * STRIP) * width + left;
            // The cropped region is contained in the mask's canvas.
            if width == crop_width {
                unsafe { mask.read(|i| (first + i) as isize, coverage) };
            } else {
                let id = |i: usize| first + i + (i / crop_width) * (width - crop_width);
                unsafe { mask.read(|i| id(i) as isize, coverage) };
            }
        }
        composite_spatial_rows(target, width, left, crop_width, blurred, Some(&weights), options, transfer.as_ref());
    }
    Ok(())
}

fn include_row<T: PartialOrd + Default + Copy>(
    row: &[T],
    stride: usize,
    y: usize,
    bounds: &mut [usize; 4],
    threshold: T,
) {
    let mut samples = row.iter().step_by(stride);
    if let Some(left) = samples.clone().position(|&value| value > threshold) {
        let right = samples.rposition(|&value| value > threshold).unwrap() + 1;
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
    alpha_bounds_over(rows, width, height, pixel_stride, T::default())
}

pub(crate) fn alpha_bounds_over<'a, T: PartialOrd + Default + Copy + 'a>(
    rows: impl Iterator<Item = &'a [T]>, width: usize, height: usize, pixel_stride: usize,
    threshold: T,
) -> [usize; 4] {
    let mut bounds = [height, 0, width, 0];
    for (y, row) in rows.enumerate() {
        include_row(row, pixel_stride, y, &mut bounds, threshold);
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

#[test]
fn sparse_passes_match_full_lines_at_edges_and_between_strips() {
    let (width, height) = (603, 497);
    let (half, edge) = gaussian_box(73.35);
    for area @ [top, bottom, left, right] in [
        [0, 12, 0, 91],
        [237, 265, 221, 300],
        [height - 5, height, width - 1, width],
    ] {
        let mut full = vec![0.0; width * height * 4];
        for y in top..bottom {
            for x in left..right {
                let i = (y * width + x) * 4;
                full[i..i + 4].copy_from_slice(&[(x % 31) as f32 / 31., 0.3, 0.8, 1.]);
            }
        }
        let mut local = full.clone();
        blur(&mut full, height, width, 4, half, edge);
        blur_occupied(&mut local, height, width, 4, half, edge, area, None);
        assert!(local == full, "sparse blur changed pixels at {area:?}");
    }
}

#[test]
fn terminal_blur_matches_full_mix_for_dense_sparse_and_halo_only_crops() {
    let width = 625;
    let height = 569;
    let options = SpatialOptions {
        opacity: 1.0, amount: 0.0, threshold: 0.0, mode: NORMAL, clipped: false, sharpen: false,
    };
    for [y0, y1, x0, x1] in [[0, height, 0, width], [313, 320, 213, 400], [0, 8, 582, width]] {
        let mut source = vec![[0.; 4]; width * height];
        for y in y0..y1 {
            for x in x0..x1 {
                source[y * width + x] = [(x % 31) as f32 / 31., 0.3, 0.8, 1.];
            }
        }
        let (region, occupied) = plan_spatial_filter(&source, width, 4096, 53.25, &options, 0..height).unwrap();
        let mut full = source.clone();
        apply_spatial_filter(&mut full, width, &region, &options, "srgb", None, occupied).unwrap();
        for area @ [top, bottom, left, right] in [
            [0, 133, 9, width],
            [280, 407, 211, 322],
            [265, 266, 426, 540],
            [height - 26, height, 0, 22],
        ] {
            let mut local = source.clone();
            preview_blur(&mut local, width, &region, occupied, area).unwrap();
            for y in top..bottom {
                let row = y * width + left..y * width + right;
                assert!(local[row.clone()] == full[row], "crop {area:?}, row {y}");
            }
        }
    }
}

#[test]
fn cropped_sharpen_keeps_row_offsets_and_tail_pixels_across_bands() {
    let (row_width, left, width, height) = (733, 23, 681, 401);
    let options = SpatialOptions {
        opacity: 0.85, amount: 1.35, threshold: 0.015, mode: NORMAL,
        sharpen: true, clipped: false,
    };
    let mut pixels: Vec<_> = (0..row_width * height)
        .map(|i| [0.07, 0.23, ((i / 11) % 53) as f32 / 110., 0.5])
        .collect();
    let mut expected = pixels.clone();
    let blurred: Vec<_> = (0..width * height)
        .map(|i| [((i / width) % 29) as f32 / 60., 0.17, 0.26, 0.5])
        .collect();
    let transfer = WorkingTransfer::new("srgb");
    let coverage: Vec<_> = (0..width * height).map(|i| (i % 37) as f32 / 36.).collect();
    for mask in [None, Some(coverage.as_slice())] {
        composite_spatial_strip(
            &mut expected, row_width, left, width, &blurred, mask, &options, Some(&transfer),
        );
        composite_spatial_rows(
            &mut pixels, row_width, left, width, &blurred, mask, &options, Some(&transfer),
        );
        for (actual, reference) in pixels.iter().zip(&expected) {
            assert_eq!(actual.map(f32::to_bits), reference.map(f32::to_bits));
        }
    }
}
