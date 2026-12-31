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

    fn rows(&self, pixels: &mut [u8], width: usize, passes: usize) {
        let window = 2 * self.radius + 1;
        let padding = self.radius + 1;
        let mut line = vec![0; width + 2 * padding];
        for row in pixels.chunks_exact_mut(width) {
            // Work inward from constant borders. Each pass can change no
            // more than padding bytes beyond the first different sample.
            const N: usize = 32;
            let (blocks, _) = row.as_chunks::<N>();
            let first = blocks.iter().take_while(|block| **block == [row[0]; N]).count() * N;
            if first == width { continue; }
            let (_, blocks) = row.as_rchunks::<N>();
            let last = blocks.iter().rev().take_while(|block| **block == [row[width - 1]; N]).count() * N;
            if first + last > width { continue; }
            let left = first.saturating_sub(passes * padding);
            let width = width - last.saturating_sub(passes * padding) - left;
            let row = &mut row[left..left + width];
            let line = &mut line[..width + 2 * padding];
            for _ in 0..passes {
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

    // Keep one running sum per column. Delay each output until the input
    // row it replaces has left the upper fringe of the vertical window.
    fn columns(&self, pixels: &mut [u8], width: usize, height: usize, passes: usize) {
        let r = self.radius;
        let delay = (r + 2).min(height);
        let mut pending = vec![0; delay * width];
        let mut sums = vec![0u32; width];
        for _ in 0..passes {
            for (sum, &v) in sums.iter_mut().zip(&pixels[..width]) {
                *sum = (r as u32 + 1) * u32::from(v);
            }
            for y in 1..=r {
                let start = y.min(height - 1) * width;
                for (sum, &v) in sums.iter_mut().zip(&pixels[start..start + width]) {
                    *sum += u32::from(v);
                }
            }
            for y in 0..height {
                let start = |row: usize| row * width;
                let saved = &mut pending[start(y % delay)..][..width];
                if y >= delay {
                    pixels[start(y - delay)..start(y - delay) + width].copy_from_slice(saved);
                }
                let row = |j| &pixels[start(j)..start(j) + width];
                let fringe = row(y.saturating_sub(r + 1));
                let leave = row(y.saturating_sub(r));
                let next = row((y + r + 1).min(height - 1));
                for x in 0..width {
                    let pair = u32::from(fringe[x]) + u32::from(next[x]);
                    let total = sums[x] * self.center + pair * self.fringe;
                    sums[x] = sums[x] + u32::from(next[x]) - u32::from(leave[x]);
                    saved[x] = ((total + (1 << 23)) >> 24) as u8;
                }
            }
            for y in height - delay..height {
                let src = y % delay * width;
                pixels[y * width..][..width].copy_from_slice(&pending[src..src + width]);
            }
        }
    }
}

fn separable(pixels: &mut [u8], [width, height]: [usize; 2], [x, y]: [BoxWeights; 2], passes: usize) {
    if width == 0 || height == 0 || passes == 0 { return; }
    let pixels = &mut pixels[..width * height];
    if width > 1 && x.center != 1 << 24 {
        x.rows(pixels, width, passes);
    }
    if height > 1 && y.center != 1 << 24 {
        // Identical rows outside the vertical reach stay unchanged.
        let reach = (y.radius + 1) * passes;
        let top = pixels.chunks_exact(width).take_while(|row| **row == pixels[..width]).count();
        if top == height { return; }
        let last = &pixels[pixels.len() - width..];
        let bottom = pixels.rchunks_exact(width).take_while(|row| *row == last).count();
        let start = top.saturating_sub(reach);
        let end = height - bottom.saturating_sub(reach);
        y.columns(&mut pixels[start * width..end * width], width, end - start, passes);
    }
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

#[cfg(test)]
mod tests {
    use super::*;

    // Evaluate one axis without moving windows or skipping constant regions.
    fn reference(src: &[u8], length: usize, stride: usize, weights: BoxWeights) -> Vec<u8> {
        let BoxWeights { radius, center, fringe } = weights;
        (0..src.len()).map(|i| {
            let pos = i / stride % length;
            let sample = |k: usize| {
                let at = (pos + k).saturating_sub(radius + 1).min(length - 1);
                u32::from(src[i - pos * stride + at * stride])
            };
            let sum: u32 = (1..=2 * radius + 1).map(sample).sum();
            let total = sum * center + (sample(0) + sample(2 * radius + 2)) * fringe;
            ((total + (1 << 23)) >> 24) as u8
        }).collect()
    }

    #[test]
    fn clipped_passes_preserve_every_rounding_step() {
        for [w, h] in [[1, 15], [31, 1], [65, 5], [256, 71], [193, 37]] {
            let input = (0..w*h).map(|i| {
                let (x, y) = (i % w, i / w);
                if x < w/3 || y < h/4 { 17 } else if x > w*2/3 || y > h*3/4 { 211 }
                else { (i * 31) as u8 }
            }).collect::<Vec<_>>();
            for (passes, rx, ry) in [(1, 0., 3.5), (1, 2.25, 0.), (3, 0.25, 1.25), (3, 9.5, 11.)] {
                let [x, y] = [rx, ry].map(BoxWeights::for_radius);
                let mut expected = input.clone();
                for _ in 0..passes { expected = reference(&expected, w, 1, x); }
                for _ in 0..passes { expected = reference(&expected, h, w, y); }
                let mut actual = input.clone();
                separable(&mut actual, [w, h], [x, y], passes);
                assert_eq!(actual, expected);
            }
        }
    }
}
