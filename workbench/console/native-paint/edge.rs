//! Selection inspection, color-guided refinement and edge decontamination.

use crate::filters::blur;
use std::mem::MaybeUninit;
use std::slice::{from_raw_parts, from_raw_parts_mut};

const RED: [u8; 3] = [209, 42, 49];

#[inline]
fn shift_div_255(dividend: u32) -> u32 {
    ((dividend >> 8) + dividend) >> 8
}

#[inline]
fn inspect_red(pixel: [u8; 4], alpha: u8) -> [u8; 4] {
    if alpha == 0 {
        return pixel;
    }
    // Match Pillow's 7-bit fixed-point source-over on straight RGBA bytes.
    let source = u32::from(alpha);
    let destination = u32::from(pixel[3]) * (255 - source);
    let output = source * 255 + destination;
    let source_weight = source * 255 * 255 * 128 / output;
    let destination_weight = 255 * 128 - source_weight;
    let mut result = pixel;
    for (channel, &red) in result[..3].iter_mut().zip(&RED) {
        let weighted = u32::from(red) * source_weight + u32::from(*channel) * destination_weight;
        *channel = (shift_div_255(weighted + (128 << 7)) >> 7) as u8;
    }
    result[3] = shift_div_255(output + 128) as u8;
    result
}

/// Render black (0), white (1), red outside the mask (2), or the separate
/// coverage tint (3) without creating intermediate RGBA images.
///
/// # Safety
/// Each of height coverage rows contains width bytes. For modes other than
/// the stand-alone coverage tint, the image also has width RGBA pixels per
/// row. Strides are signed and measured in input elements. The independent
/// output has width * height writable RGBA slots.
#[no_mangle]
pub unsafe extern "C" fn arachne_inspect_edge_v1(
    mask: *const u8,
    mask_stride: isize,
    image: *const [u8; 4],
    image_stride: isize,
    width: usize,
    height: usize,
    mode: u8,
    output: *mut MaybeUninit<[u8; 4]>,
) {
    let output = unsafe { from_raw_parts_mut(output, width * height) };
    let opacity: [u8; 256] = std::array::from_fn(|value| (value as f64 * 0.58).round_ties_even() as u8);
    for (y, row) in output.chunks_exact_mut(width).enumerate() {
        let mask = unsafe { from_raw_parts(mask.offset(y as isize * mask_stride), width) };
        if mode == 3 {
            for (pixel, &mask) in row.iter_mut().zip(mask) {
                let [r, g, b] = RED;
                pixel.write([r, g, b, opacity[usize::from(mask)]]);
            }
            continue;
        }
        let pixels = unsafe { from_raw_parts(image.offset(y as isize * image_stride), width) };
        if mode == 2 {
            for ((pixel, &color), &mask) in row.iter_mut().zip(pixels).zip(mask) {
                pixel.write(inspect_red(color, opacity[usize::from(255 - mask)]));
            }
        } else {
            let background = u32::from(mode == 1) * 255;
            for ((pixel, &color), &mask) in row.iter_mut().zip(pixels).zip(mask) {
                let alpha = u32::from(color[3]) * u32::from(mask) / 255;
                let matte = background * (255 - alpha);
                let channel = |c| shift_div_255(u32::from(c) * alpha + matte + 128) as u8;
                pixel.write([channel(color[0]), channel(color[1]), channel(color[2]), 255]);
            }
        }
    }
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

/// Refine just the swept coverage and leave the original RGBA unchanged.
/// # Safety
/// RGBA and coverage have valid rows for width pixels, at their respective
/// signed strides in pixels. The five mask buffers each contain width *
/// height bytes in row-major order. Coverage is writable and does not
/// alias any input. The anchors pointer contains two RGBA swatches.
#[no_mangle]
pub unsafe extern "C" fn arachne_guided_edge_v1(
    rgba: *const [u8; 4], rgba_stride: isize, coverage: *mut u8, coverage_stride: isize,
    width: usize, height: usize, masks: *const [*const u8; 5], anchors: *const [[u8; 4]; 2],
    anchored: u8, half: usize, edge: f64,
) -> bool {
    let rgba_row = |y| unsafe { from_raw_parts(rgba.offset(y as isize * rgba_stride), width) };
    let coverage_row = |y| unsafe { from_raw_parts(coverage.offset(y as isize * coverage_stride), width) };
    let count = width * height;
    let [stencil, eroded, dilated, outer, inner] =
        unsafe { (*masks).map(|plane| from_raw_parts(plane, count)) };
    let table = std::array::from_fn(|value| normalized(value as u8));
    let Some(guides) = guides(&rgba_row, &coverage_row, stencil, [width, height], unsafe { *anchors }, anchored, &table)
    else {
        return false;
    };

    // Both reference colors and their support weights use the same Gaussian
    // passes. Store them interleaved and read those values once during output.
    let mut local = vec![[0.; 8]; count];
    for y in 0..height {
        let row = rgba_row(y);
        for (x, &[r, g, b, a]) in row.iter().enumerate() {
            let i = y * width + x;
            if a != 0 {
                let rgb = [table[r as usize], table[g as usize], table[b as usize], 1.0];
                if eroded[i] > 240 {
                    local[i][..4].copy_from_slice(&rgb);
                }
                if dilated[i] < 15 {
                    local[i][4..].copy_from_slice(&rgb);
                }
            }
        }
    }
    blur(local.as_flattened_mut(), height, width, 8, half, edge);
    for y in 0..height {
        let dest = unsafe { from_raw_parts_mut(coverage.offset(y as isize * coverage_stride), width) };
        for (x, (&pixel, value)) in rgba_row(y).iter().zip(dest).enumerate() {
            let i = y * width + x;
            *value = refined_coverage(*value, pixel, stencil[i], outer[i], inner[i], &local[i], &guides, &table);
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
