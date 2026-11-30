//! Selection inspection, color-guided refinement and edge decontamination.

use crate::color_pixels::{shift_div_255, straight_rgba8_over};
use crate::{
    bicubic_resize::{bicubic_rgba_rows, PreviewFrame},
    document_png::{document_png_info, encode_scanlines},
    filters::{blur, gaussian_box},
    local_edge, morphology,
};
use serde::Deserialize;
use std::ptr::null_mut;
use std::slice::from_raw_parts;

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

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum View {
    Black = 0,
    White = 1,
    Overlay = 2,
    Coverage = 3,
    Original = 4,
}

impl View {
    fn from_code(mode: u8) -> Self {
        match mode {
            1 => Self::White,
            2 => Self::Overlay,
            3 => Self::Coverage,
            4 => Self::Original,
            _ => Self::Black,
        }
    }
}

pub(crate) fn encode_preview<'a, 'b>(
    image_row: impl Fn(usize) -> &'a [[u8; 4]],
    mask_row: impl Fn(usize) -> Option<(usize, &'b [u8])>,
    preview: PreviewFrame,
    mode: View,
    gray: bool,
    tag: u8,
    profile: &[u8],
) -> Result<Vec<u8>, png::EncodingError> {
    let PreviewFrame { origin: [left, top], shape, target, region, resize } = preview;
    let read = |y: usize, row: &mut [[u8; 4]]| {
        let y = y + top;
        let mask = mask_row(y);
        let mask_at = |x: usize| {
            mask.map_or(255, |(start, values)| {
                values.get((x + left).wrapping_sub(start)).copied().unwrap_or(0)
            })
        };
        if matches!(mode, View::Coverage) {
            for (x, pixel) in row.iter_mut().enumerate() {
                *pixel = coverage_tint(mask_at(x));
            }
            return;
        }
        let source = &image_row(y)[left..][..row.len()];
        match mode {
            View::Original => row.copy_from_slice(source),
            View::Overlay => {
                for (x, (pixel, &color)) in row.iter_mut().zip(source).enumerate() {
                    *pixel = straight_rgba8_over(color, RED, OPACITY[usize::from(255 - mask_at(x))]);
                }
            }
            _ => {
                let background = u32::from(matches!(mode, View::White)) * 255;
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
    let color = if gray { png::ColorType::GrayscaleAlpha } else { png::ColorType::Rgba };
    let info = document_png_info(width as u32, height as u32, color, tag, profile);
    let mut bytes = Vec::new();
    encode_scanlines(info, &mut bytes, |stream| {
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
    })?;
    Ok(bytes)
}

/// Compose and encode a framed inspection view using borrowed source rows.
///
/// # Safety
/// The image has size readable rows of size RGBA pixels at image_stride,
/// except in coverage mode (3), where it is unused. A non-null mask has
/// height readable rows at mask_stride for [left, top, width, height].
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
    let Some(preview) = PreviewFrame::new(size, *dimensions, *frame, size) else {
        return null_mut();
    };
    let [x, top, width, height] = *mask_window;
    let image_row = |y| unsafe { from_raw_parts(image.offset(y as isize * image_stride), size) };
    let mask_row = |y| {
        if mask.is_null() {
            None
        } else if (top..top + height).contains(&y) {
            Some((x, unsafe { from_raw_parts(mask.offset((y - top) as isize * mask_stride), width) }))
        } else {
            Some((x, &[][..]))
        }
    };
    let profile = if profile_length == 0 { &[] } else { unsafe { from_raw_parts(profile, profile_length) } };
    let Ok(bytes) = encode_preview(image_row, mask_row, preview, View::from_code(mode), gray, tag, profile) else {
        return null_mut();
    };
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

fn guides<'a, 'b>(
    rgba: &impl Fn(usize) -> &'a [[u8; 4]],
    coverage: &impl Fn(usize) -> &'b [u8],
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

/// Refine the swept part of a packed mask using the corresponding source crop.
pub(crate) fn refine_guided<'a>(
    rgba_row: impl Fn(usize) -> &'a [[u8; 4]], coverage: &mut [u8],
    window: [usize; 4], size: usize, points: &[[f64; 2]], radius: usize,
    amount: i32, anchors: [[u8; 4]; 2], anchored: u8,
) -> bool {
    let [left, top, right, bottom] = window;
    let (width, height) = (right - left, bottom - top);
    let shape = [width, height];
    let offset = |y| (top + y) * size + left;
    let coverage_row = |y| &coverage[offset(y)..offset(y) + width];
    let count = width * height;
    let points = local_edge::local_points(points, size, window);
    let mut stencil = vec![0; count];
    local_edge::stencil(&mut stencil, &points, shape, radius as f64);
    let table = std::array::from_fn(|value| normalized(value as u8));
    let Some(guides) = guides(&rgba_row, &coverage_row, &stencil, shape, anchors, anchored, &table)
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
        let dest = &mut coverage[offset(y)..offset(y) + width];
        for (x, (&pixel, value)) in rgba_row(y).iter().zip(dest).enumerate() {
            let i = y * width + x;
            *value = refined_coverage(*value, pixel, stencil[i], outside[i], inside[i], &local[i], &guides, &table);
        }
    }
    true
}

pub(crate) fn clean_edge_pixel(pixel: &mut [f32; 4], cover: f32, background: [f32; 3], amount: f32) {
    if cover > 0.02 && cover < 0.999 {
        let weight = ((cover - 0.02) / 0.12).clamp(0.0, 1.0) * amount;
        let alpha = pixel[3];
        for (channel, matte) in pixel[..3].iter_mut().zip(background) {
            let cleaned = ((*channel - alpha * matte * (1.0 - cover)) / cover).max(0.0).min(alpha);
            *channel += (cleaned - *channel) * weight;
        }
    }
}
