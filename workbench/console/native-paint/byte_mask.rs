//! Extended box blur for byte coverage masks.

use std::slice::{from_raw_parts, from_raw_parts_mut};

#[derive(Clone, Copy)]
struct BoxWeights {
    radius: usize,
    center: u32,
    fringe: u32,
}

impl BoxWeights {
    fn for_gaussian(sigma: f32) -> Self {
        // Match the 8-bit Pillow GaussianBlur documented by the existing
        // project pixels. The three extended boxes use f32 radius parameters
        // and round each pass back to bytes with a 24-bit weight scale.
        let variance = sigma * sigma / 3.0;
        let length = (12.0 * f64::from(variance) + 1.0).sqrt() as f32;
        let half = ((f64::from(length) - 1.0) * 0.5).floor() as f32;
        let next = half + 1.0;
        let extra = (2.0 * half + 1.0) * (half * next - 3.0 * variance)
            / (6.0 * (variance - next * next));
        Self::for_radius(half + extra)
    }

    fn for_radius(extended: f32) -> Self {
        let radius = extended as usize;
        let center = ((1 << 24) as f32 / (2.0 * extended + 1.0)) as u32;
        let fringe = ((1 << 24) - (2 * radius as u32 + 1) * center) / 2;
        Self { radius, center, fringe }
    }

    fn passes(&self, pixels: &mut [u8], width: usize, passes: usize) {
        let window = 2 * self.radius + 1;
        let padding = self.radius + 1;
        let mut line = vec![0; width + 2 * padding];
        for _ in 0..passes {
            for row in pixels.chunks_exact_mut(width) {
                line[..padding].fill(row[0]);
                line[padding..padding + width].copy_from_slice(row);
                line[padding + width..].fill(row[width - 1]);
                let mut sum: u32 = line[1..=window].iter().map(|&byte| u32::from(byte)).sum();
                for ((pixel, pair), &next) in row.iter_mut()
                    .zip(line.windows(2)).zip(&line[window + 1..])
                {
                    let fringe = u32::from(pair[0]) + u32::from(next);
                    let total = sum * self.center + fringe * self.fringe;
                    *pixel = ((total + (1 << 23)) >> 24) as u8;
                    sum += u32::from(next);
                    sum -= u32::from(pair[1]);
                }
            }
        }
    }
}

fn separable(pixels: &mut [u8], [width, height]: [usize; 2], [x, y]: [BoxWeights; 2], passes: usize) {
    x.passes(pixels, width, passes);
    let mut transposed = vec![0; pixels.len()];
    transpose(pixels, &mut transposed, width, height);
    y.passes(&mut transposed, height, passes);
    transpose(&transposed, pixels, height, width);
}

pub(crate) fn smooth_selection(pixels: &mut [u8], size: usize, radius: f32) {
    smooth_selection_axes(pixels, size, [radius; 2]);
}

pub(crate) fn smooth_selection_axes(pixels: &mut [u8], size: usize, radius: [f32; 2]) {
    if radius != [0.0; 2] {
        separable(pixels, [size, size], radius.map(BoxWeights::for_radius), 1);
    }
    for value in pixels {
        *value = ((i16::from(*value) - 96) * 4).clamp(0, 255) as u8;
    }
}

pub(crate) fn gaussian(pixels: &mut [u8], shape: [usize; 2], sigma: f32) {
    if sigma != 0.0 {
        separable(pixels, shape, [BoxWeights::for_gaussian(sigma); 2], 3);
    }
}

fn transpose(input: &[u8], output: &mut [u8], width: usize, height: usize) {
    const TILE: usize = 32;
    for start_y in (0..height).step_by(TILE) {
        for start_x in (0..width).step_by(TILE) {
            for y in start_y..(start_y + TILE).min(height) {
                for x in start_x..(start_x + TILE).min(width) {
                    output[x * height + y] = input[y * width + x];
                }
            }
        }
    }
}

pub(crate) fn shifted_blur(
    source: &[u8], result: &mut [u8], [width, height]: [usize; 2],
    [x, y]: [isize; 2], sigma: f32,
) {
    result.fill(0);
    let (shift_x, shift_y) = (x.unsigned_abs(), y.unsigned_abs());
    if shift_x >= width || shift_y >= height {
        return;
    }
    let start = |offset: isize| offset.max(0) as usize;
    let source_origin = start(-y) * width + start(-x);
    let target_origin = start(y) * width + start(x);
    let columns = width - shift_x;
    for row in 0..height - shift_y {
        let (src, dst) = (source_origin + row * width, target_origin + row * width);
        result[dst..dst + columns].copy_from_slice(&source[src..src + columns]);
    }
    gaussian(result, [width, height], sigma);
}

/// Translate and blur one packed mask, clipping the shift to its raster.
///
/// # Safety
/// Both disjoint buffers contain width * height bytes, for positive
/// dimensions. The offsets and nonnegative blur are bounded style values.
#[no_mangle]
pub unsafe extern "C" fn arachne_blur_byte_mask_v1(
    source: *const u8, width: usize, height: usize, x: isize, y: isize,
    sigma: f32, result: *mut u8,
) {
    let length = width * height;
    let (source, result) = unsafe {
        (from_raw_parts(source, length), from_raw_parts_mut(result, length))
    };
    shifted_blur(source, result, [width, height], [x, y], sigma);
}
