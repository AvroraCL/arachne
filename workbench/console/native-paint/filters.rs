//! Extended box passes shared by Gaussian adjustments and feathered masks.

use crate::composite::{select_blend, straight, NORMAL};
use crate::drawing_scratch::DrawingScratch;
use crate::feather_mask::DrawingMask;
use crate::registration_cache::write_error;
use crate::transfer::WorkingTransfer;
use std::slice::{from_raw_parts, from_raw_parts_mut};

struct BoxPass {
    padding: usize,
    width: usize,
    edge: f32,
    divisor: f64,
    write: std::ops::Range<usize>,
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

        self.finish(length, lanes, pixels[start..].chunks_mut(stride).take(length));
    }

    // Each vertical worker owns only its strip of each row.
    fn columns(&mut self, rows: &mut [&mut [f32]], strip: usize) {
        let height = rows.len();
        for start in (0..rows[0].len()).step_by(strip) {
            let end = (start + strip).min(rows[0].len());
            let lanes = end - start;
            let samples = &mut self.samples[..(height + 2 * self.padding) * lanes];
            for (index, sample) in samples.chunks_exact_mut(lanes).enumerate() {
                let y = index.saturating_sub(self.padding).min(height - 1);
                sample.copy_from_slice(&rows[y][start..end]);
            }
            self.finish(height, lanes, rows.iter_mut().map(|r| &mut r[start..end]));
        }
    }

    fn finish<'a>(&mut self, length: usize, lanes: usize, output: impl Iterator<Item = &'a mut [f32]>) {
        let end = length.min(self.write.end);
        let rows = end + 2 * self.padding;
        let samples = &self.samples[..rows * lanes];
        let totals = &mut self.totals[..(rows + 1) * lanes];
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

        for (row, out) in output.enumerate().take(end).skip(self.write.start) {
            let near = row * lanes;
            let far = (row + self.width + 1) * lanes;
            let after_near = &totals[near + lanes..near + 2 * lanes];
            let after_core = &totals[far..far + lanes];
            let outer_near = &samples[near..near + lanes];
            let outer_far = &samples[far..far + lanes];
            for lane in 0..lanes {
                let core = after_core[lane] - after_near[lane];
                let edge = (outer_near[lane] + outer_far[lane]) * self.edge;
                out[lane] = ((core + f64::from(edge)) / self.divisor) as f32;
            }
        }
    }
}

pub(crate) use crate::filter_footprint::gaussian_box;

#[no_mangle]
pub extern "C" fn arachne_gaussian_box_v1(radius: f64, edge: &mut f64) -> usize {
    let (half, weight) = gaussian_box(radius);
    *edge = weight;
    half
}

impl BoxPass {
    fn new(padding: usize, width: usize, edge: f64, scratch_size: usize, strip: usize) -> Self {
        Self {
            padding,
            width,
            edge: edge as f32,
            write: 0..usize::MAX,
            divisor: width as f64 + 2.0 * edge,
            samples: vec![0.0; scratch_size],
            totals: vec![0.0; scratch_size + strip],
        }
    }
}

pub(crate) fn blur(pixels: &mut [f32], height: usize, width: usize, channels: usize, half: usize, edge: f64) {
    blur_occupied(pixels, height, width, channels, half, edge, [0, height, 0, width], None);
}

// Pixels outside the occupied rectangle are zero. Expand by exactly one
// pass at a time. Each shortened line starts and ends on a zero sample
// unless it reaches a canvas edge, preserving edge replication and sums.
fn blur_occupied(
    pixels: &mut [f32], height: usize, width: usize, channels: usize,
    half: usize, edge: f64, [mut top, mut bottom, mut left, mut right]: [usize; 4],
    output: Option<[usize; 4]>,
) {
    let padding = half + 1;
    let box_width = 2 * half + 1;
    let row_length = width * channels;
    let strip = (32 * channels).min(row_length);
    let scratch_size = ((height + 2 * padding) * strip).max((width + 2 * padding) * channels);
    let area = height.saturating_mul(width);
    let bands = (area / (64 * 1024)).min(8);
    let workers = if bands > 1 {
        std::thread::available_parallelism().map_or(1, |n| n.get().min(bands))
    } else {
        1
    };
    if workers <= 1 {
        let mut pass = BoxPass::new(padding, box_width, edge, scratch_size, strip);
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
        return;
    }
    for iteration in 0..3 {
        // Only the final pass may discard the halo. Preserve prefix sums
        // from the original row/column origin for bit-exact edge pixels.
        let [out_y, out_end, out_x, out_right] = output.filter(|_| iteration == 2)
            .unwrap_or([0, height, 0, width]);
        top = top.saturating_sub(padding);
        bottom = (bottom + padding).min(height);
        let rows = bottom - top;
        let y0 = out_y.max(top);
        let y1 = out_end.min(bottom);
        if y0 >= y1 { return; }
        let band = &mut pixels[top * row_length..bottom * row_length];
        let first = left * channels;
        let end = right * channels;
        let strip_count = (end - first).div_ceil(strip);
        let v_workers = workers.min(strip_count);
        if rows > 1 {
            if v_workers <= 1 {
                let mut pass = BoxPass::new(padding, box_width, edge, scratch_size, strip);
                pass.write = y0 - top..y1 - top;
                for start in (first..end).step_by(strip) {
                    pass.lines(band, start, row_length, rows, strip.min(end - start));
                }
            } else {
                let strips_per = strip_count.div_ceil(v_workers);
                let chunk = strips_per * strip;
                let mut groups: Vec<_> = (0..strip_count.div_ceil(strips_per))
                    .map(|_| Vec::with_capacity(rows)).collect();
                for row in band.chunks_exact_mut(row_length) {
                    for (group, slice) in groups.iter_mut().zip(row[first..end].chunks_mut(chunk)) {
                        group.push(slice);
                    }
                }
                std::thread::scope(|scope| {
                    for mut group in groups {
                        scope.spawn(move || {
                            let mut pass = BoxPass::new(padding, box_width, edge, (rows + 2 * padding) * strip, strip);
                            pass.write = y0 - top..y1 - top;
                            pass.columns(&mut group, strip);
                        });
                    }
                });
            }
        }
        left = left.saturating_sub(padding);
        right = (right + padding).min(width);
        let columns = right - left;
        let rows = y1 - y0;
        let band = &mut pixels[y0 * row_length..y1 * row_length];
        let x0 = out_x.saturating_sub(left);
        let x1 = out_right.saturating_sub(left);
        let h_workers = workers.min(rows);
        if columns > 1 {
            if h_workers <= 1 {
                let mut pass = BoxPass::new(padding, box_width, edge, (columns + 2 * padding) * channels, channels);
                pass.write = x0..x1;
                for row in 0..rows {
                    pass.lines(band, row * row_length + left * channels, channels, columns, channels);
                }
            } else {
                let rows_per = rows.div_ceil(h_workers);
                std::thread::scope(|scope| {
                    for band in band.chunks_mut(rows_per * row_length) {
                        let band_rows = band.len() / row_length;
                        scope.spawn(move || {
                            let mut pass = BoxPass::new(padding, box_width, edge, (columns + 2 * padding) * channels, channels);
                            pass.write = x0..x1;
                            for row in 0..band_rows {
                                pass.lines(band, row * row_length + left * channels, channels, columns, channels);
                            }
                        });
                    }
                });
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
    let mut weights = Vec::new();
    let strip = 32;
    let mut ids = Vec::with_capacity(crop_width * strip.min(height));
    for (tile, (target, blurred)) in canvas.chunks_mut(width * strip)
        .zip(scratch.chunks(crop_width * strip)).enumerate()
    {
        ids.clear();
        let start = top + tile * strip;
        for y in start..start + target.len() / width {
            let first = (y * width + left) as isize;
            ids.extend(first..first + crop_width as isize);
        }
        let coverage = unsafe { mask.weights(&ids, &mut weights) };
        composite_spatial_rows(target, width, left, crop_width, blurred, Some(coverage), options, transfer.as_ref());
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
