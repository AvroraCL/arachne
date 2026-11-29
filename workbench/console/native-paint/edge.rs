//! Selection inspection, color-guided refinement and edge decontamination.

use crate::color_pixels::{shift_div_255, straight_rgba8_over};
use crate::{
    bicubic_resize::{bicubic_rgba_rows, PreviewFrame},
    document_png::{document_png_info, encode_scanlines},
    filters::{blur, gaussian_box},
    local_edge, morphology,
};
use std::ptr::null_mut;
use std::slice::{from_raw_parts, from_raw_parts_mut};

const RED: [u8; 3] = [209, 42, 49];
const OPACITY: [u8; 256] = {
    let mut values = [0; 256];
    let mut index = 0;
    while index < values.len() {
        values[index] = (index as f64 * 0.58).round_ties_even() as u8;
        index += 1;
    }
    values
};

pub(crate) fn coverage_tint(mask: u8) -> [u8; 4] {
    let [r, g, b] = RED;
    [r, g, b, OPACITY[usize::from(mask)]]
}

/// Compose and encode a framed inspection view. The input and mask are
/// borrowed, including reversed rows. Resampling generates source rows on
/// demand so only the resized output needs an image-sized buffer.
///
/// # Safety
/// The image has size readable rows of size RGBA pixels at image_stride,
/// except in coverage mode (3), where it is unused. The mask, if present,
/// has height readable rows of width bytes at mask_stride for the window
/// [left, top, width, height]. A null mask means full coverage.
/// A positive profile length means profile contains readable ICC data.
/// Length is writable. Release the result with arachne_free_document_png_v1.
#[no_mangle]
pub unsafe extern "C" fn arachne_encode_edge_preview_v1(
    image: *const [u8; 4], image_stride: isize, size: usize,
    mask: *const u8, mask_stride: isize, mask_window: &[usize; 4],
    dimensions: &[usize; 2], frame: &[f64; 4], mode: u8, gray: bool, tag: u8,
    profile: *const u8, profile_length: usize, length: &mut usize,
) -> *mut u8 {
    *length = 0;
    let Some(PreviewFrame { origin: [left, top], shape, target, region, resize }) =
        PreviewFrame::new(size, *dimensions, *frame, size) else { return null_mut() };
    let [mask_x, mask_y, mask_width, mask_height] = *mask_window;
    let read = |y: usize, row: &mut [[u8; 4]]| {
        let y = y + top;
        let mask_row = (!mask.is_null() && (mask_y..mask_y + mask_height).contains(&y))
            .then(|| unsafe { from_raw_parts(mask.offset((y - mask_y) as isize * mask_stride), mask_width) });
        let mask_at = |x: usize| if mask.is_null() {
            255
        } else {
            mask_row.and_then(|values| values.get((x + left).wrapping_sub(mask_x))).copied().unwrap_or(0)
        };
        if mode == 3 {
            for (x, pixel) in row.iter_mut().enumerate() {
                *pixel = coverage_tint(mask_at(x));
            }
            return;
        }
        let start = unsafe { image.offset(y as isize * image_stride + left as isize) };
        let source = unsafe { from_raw_parts(start, row.len()) };
        match mode {
            4 => row.copy_from_slice(source),
            2 => {
                for (x, (pixel, &color)) in row.iter_mut().zip(source).enumerate() {
                    *pixel = straight_rgba8_over(color, RED, OPACITY[usize::from(255 - mask_at(x))]);
                }
            }
            _ => {
                let background = u32::from(mode == 1) * 255;
                for (x, (pixel, &color)) in row.iter_mut().zip(source).enumerate() {
                    let alpha = u32::from(color[3]) * u32::from(mask_at(x)) / 255;
                    let matte = background * (255 - alpha);
                    let channel = |c| shift_div_255(u32::from(c) * alpha + matte + 128) as u8;
                    *pixel = [channel(color[0]), channel(color[1]), channel(color[2]), 255];
                }
            }
        }
    };
    let scaled = resize.then(|| bicubic_rgba_rows(read, shape, target, region));
    let [width, height] = target;
    let profile = if profile_length == 0 { &[] } else { unsafe { from_raw_parts(profile, profile_length) } };
    let color = if gray { png::ColorType::GrayscaleAlpha } else { png::ColorType::Rgba };
    let info = document_png_info(width as u32, height as u32, color, tag, profile);
    let mut bytes = Vec::new();
    let encoded = encode_scanlines(info, &mut bytes, |stream| {
        let mut row = vec![[0; 4]; width];
        let mut gray_row = if gray { vec![[0; 2]; width] } else { Vec::new() };
        for y in 0..height {
            let pixels = if let Some(scaled) = &scaled {
                &scaled[y * width..(y + 1) * width]
            } else {
                read(y, &mut row);
                &row
            };
            if gray {
                for (output, &[sample, _, _, alpha]) in gray_row.iter_mut().zip(pixels) {
                    *output = [sample, alpha];
                }
                stream.write_all(gray_row.as_flattened())?;
            } else {
                stream.write_all(pixels.as_flattened())?;
            }
        }
        Ok(())
    });
    if encoded.is_err() {
        return null_mut();
    }
    *length = bytes.len();
    Box::into_raw(bytes.into_boxed_slice()).cast::<u8>()
}

struct Median {
    bins: [[u32; 256]; 3],
    eligible: u32,
}

impl Median {
    fn sample(&mut self, pixel: [u8; 4]) {
        // Match the scanline order and every fourth sample used by the guide.
        if self.eligible % 4 == 0 {
            for (bins, value) in self.bins.iter_mut().zip(pixel) {
                bins[value as usize] += 1;
            }
        }
        self.eligible += 1;
    }

    fn color(&self, table: &[f32; 256]) -> Option<[f32; 3]> {
        let count = self.eligible.div_ceil(4);
        if count == 0 {
            return None;
        }
        Some(self.bins.map(|bins| {
            let ranks = [(count - 1) / 2, count / 2];
            let mut total = 0;
            let mut below = 0;
            for (value, count) in bins.into_iter().enumerate() {
                total += count;
                if total > ranks[0] && total - count <= ranks[0] {
                    below = value;
                }
                if total > ranks[1] {
                    return (table[below] + table[value]) * 0.5;
                }
            }
            unreachable!("median ranks are within the sample count");
        }))
    }
}

struct Guide {
    color: [f32; 3],
    prior: f32,
}

fn guides<'a>(
    rgba: &impl Fn(usize) -> &'a [[u8; 4]],
    coverage: &impl Fn(usize) -> &'a [u8],
    stencil: &[u8],
    [width, height]: [usize; 2],
    anchors: [[u8; 4]; 2],
    anchored: u8,
    table: &[f32; 256],
) -> Option<[Guide; 2]> {
    let mut medians = [0, 1].map(|_| Median { bins: [[0; 256]; 3], eligible: 0 });
    let automatic = anchors.map(|sample| sample[3] == 0);
    if automatic.iter().any(|&needed| needed) {
        for y in 0..height {
            let weights = &stencil[y * width..(y + 1) * width];
            for ((&pixel, &mask), &weight) in rgba(y).iter().zip(coverage(y)).zip(weights) {
                if pixel[3] != 0 && weight >= 13 {
                    if automatic[0] && mask >= 230 {
                        medians[0].sample(pixel);
                    } else if automatic[1] && mask <= 25 {
                        medians[1].sample(pixel);
                    }
                }
            }
        }
    }
    let guide = |index: usize| -> Option<Guide> {
        let color = if automatic[index] {
            medians[index].color(table)?
        } else {
            std::array::from_fn(|channel| table[anchors[index][channel] as usize])
        };
        let prior = if anchored & (1 << index) != 0 { 0.045 } else { 0.015 };
        Some(Guide { color, prior })
    };
    Some([guide(0)?, guide(1)?])
}

fn dot(a: [f32; 3], b: [f32; 3]) -> f32 {
    (a[0] * b[0] + a[1] * b[1]) + a[2] * b[2]
}

fn normalized(b: u8) -> f32 {
    f32::from(b) / 255.0
}

fn refined_coverage(
    original: u8, pixel: [u8; 4], stencil: u8, outside: u8, inside: u8,
    local: &[f32; 8], guides: &[Guide; 2], table: &[f32; 256],
) -> u8 {
    if pixel[3] == 0 || stencil == 0 || outside == inside {
        return original;
    }
    let foreground: [f32; 3] = std::array::from_fn(|c| {
        (local[c] + guides[0].color[c] * guides[0].prior) / (local[3] + guides[0].prior)
    });
    let background: [f32; 3] = std::array::from_fn(|c| {
        (local[c + 4] + guides[1].color[c] * guides[1].prior) / (local[7] + guides[1].prior)
    });
    let axis = std::array::from_fn(|c| foreground[c] - background[c]);
    let delta = std::array::from_fn(|c| table[pixel[c] as usize] - background[c]);
    let norm = dot(axis, axis);
    let blend = (dot(delta, axis) / norm.max(1e-6)).clamp(0.0, 1.0);
    let error = std::array::from_fn(|c| delta[c] - blend * axis[c]);
    let residual = dot(error, error).sqrt();
    let limit = norm.sqrt();
    let supported = (local[3].min(local[7]) * 18.0).clamp(0.0, 1.0);
    let contrast = ((limit - 0.05) / 0.15).clamp(0.0, 1.0);
    let confidence = (1.0 - residual / (0.07 + limit * 0.2)).clamp(0.0, 1.0) * supported * contrast;
    let band = (f32::from(outside) - f32::from(inside)) / 255.0;
    let weight = normalized(stencil) * (band * confidence);
    let old = f32::from(original);
    (old + (blend * 255.0 - old) * weight).round_ties_even() as u8
}

/// Plan the crop and swatch reads before asking the document compositor for pixels.
/// # Safety
/// Points has count normalized xy pairs, count and size are positive, and
/// radius and amount are in the supported brush range. Swatches contains two
/// normalized positions (zero for absent swatches). Output slots are writable.
#[no_mangle]
pub unsafe extern "C" fn arachne_guided_edge_window_v1(
    points: *const [f64; 2], count: usize, size: usize, radius: usize, amount: i32,
    swatches: &[[f64; 2]; 2], window: &mut [usize; 4], samples: &mut [[usize; 2]; 2],
) {
    let points = unsafe { from_raw_parts(points, count) };
    *window = local_edge::window(points, size, radius, amount);
    *samples = swatches.map(|point| point.map(|axis| ((axis * size as f64) as usize).min(size - 1)));
}

/// Refine just the swept coverage and leave the original RGBA unchanged.
/// # Safety
/// RGBA and coverage have valid rows for width pixels, at their respective
/// signed strides in pixels. Coverage is writable and disjoint from inputs.
/// Window was computed for the given canvas size, normalized brush points,
/// radius and amount. Points contains count readable pairs, and anchors
/// contains two RGBA swatches (zero alpha for an unavailable sample).
#[no_mangle]
pub unsafe extern "C" fn arachne_guided_edge_v2(
    rgba: *const [u8; 4], rgba_stride: isize, coverage: *mut u8, coverage_stride: isize,
    window: &[usize; 4], size: usize, points: *const [f64; 2], point_count: usize, radius: usize,
    amount: i32, anchors: &[[u8; 4]; 2], anchored: u8,
) -> bool {
    let [left, top, right, bottom] = *window;
    let (width, height) = (right - left, bottom - top);
    let shape = [width, height];
    let rgba_row = |y| unsafe { from_raw_parts(rgba.offset(y as isize * rgba_stride), width) };
    let coverage_row = |y| unsafe { from_raw_parts(coverage.offset(y as isize * coverage_stride), width) };
    let count = width * height;
    let points = unsafe { from_raw_parts(points, point_count) };
    let points = local_edge::local_points(points, size, *window);
    let mut stencil = vec![0; count];
    local_edge::stencil(&mut stencil, &points, shape, radius as f64);
    let table = std::array::from_fn(|value| normalized(value as u8));
    let Some(guides) = guides(&rgba_row, &coverage_row, &stencil, shape, *anchors, anchored, &table)
    else {
        return false;
    };

    let reach = (amount.unsigned_abs() as usize).max(2);
    let interior = (reach / 3).max(1);
    let mut inside = vec![0; count];
    let mut outside = vec![0; count];
    morphology::morph::<false>(coverage_row, &mut inside, shape, interior);
    morphology::morph::<true>(coverage_row, &mut outside, shape, interior);

    // Both reference colors and their support weights use the same Gaussian
    // passes. Store them interleaved and read those values once during output.
    let mut local = vec![[0.; 8]; count];
    for y in 0..height {
        let row = rgba_row(y);
        for (x, &[r, g, b, a]) in row.iter().enumerate() {
            let i = y * width + x;
            if a != 0 {
                let rgb = [table[r as usize], table[g as usize], table[b as usize], 1.0];
                if inside[i] > 240 {
                    local[i][..4].copy_from_slice(&rgb);
                }
                if outside[i] < 15 {
                    local[i][4..].copy_from_slice(&rgb);
                }
            }
        }
    }
    inside.fill(0);
    outside.fill(0);
    morphology::morph::<false>(coverage_row, &mut inside, shape, reach);
    morphology::morph::<true>(coverage_row, &mut outside, shape, reach);
    let (half, edge) = gaussian_box((reach as f64 * 0.65).max(3.0));
    blur(local.as_flattened_mut(), height, width, 8, half, edge);
    for y in 0..height {
        let dest = unsafe { from_raw_parts_mut(coverage.offset(y as isize * coverage_stride), width) };
        for (x, (&pixel, value)) in rgba_row(y).iter().zip(dest).enumerate() {
            let i = y * width + x;
            *value = refined_coverage(*value, pixel, stencil[i], outside[i], inside[i], &local[i], &guides, &table);
        }
    }
    true
}

/// # Safety
/// Pixels and coverage contain count initialized entries and do not
/// overlap. Background points to three working-space f32 values.
#[no_mangle]
pub unsafe extern "C" fn arachne_clean_edge_colors_v1(
    pixels: *mut [f32; 4], coverage: *const f32, count: usize, background: *const [f32; 3], amount: f32,
) {
    let (pixels, coverage, background) =
        unsafe { (from_raw_parts_mut(pixels, count), from_raw_parts(coverage, count), *background) };
    for (pixel, &cover) in pixels.iter_mut().zip(coverage) {
        if cover > 0.02 && cover < 0.999 {
            let weight = ((cover - 0.02) / 0.12).clamp(0.0, 1.0) * amount;
            let alpha = pixel[3];
            for (channel, matte) in pixel[..3].iter_mut().zip(background) {
                let cleaned = ((*channel - alpha * matte * (1.0 - cover)) / cover).max(0.0).min(alpha);
                *channel += (cleaned - *channel) * weight;
            }
        }
    }
}
