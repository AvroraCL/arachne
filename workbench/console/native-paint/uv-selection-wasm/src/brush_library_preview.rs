//! Pixel and stamp preparation for the brush resource swatch.

use super::brush_luminance::{luminance, round_half_up};

pub(super) const MAX_STAMPS: usize = 76;

pub(super) fn stamps(radius: f64, spacing: f64, scatter: f64, out: &mut [[f64; 2]; MAX_STAMPS]) -> usize {
    let spacing = (2.0 * radius * spacing).max(2.0);
    let scatter = radius * scatter / 100.0;
    let mut x = 26.0;
    let mut count = 0;
    while x <= 176.0 {
        let hash = (count as u32 + 1).wrapping_mul(2654435761);
        let offset = f64::from(hash) / 4294967296.0 * 2.0 - 1.0;
        let y = 52.0 - ((x - 26.0) / 150.0 * std::f64::consts::PI).sin() * 12.0 + offset * scatter;
        out[count] = [x, y];
        x += spacing;
        count += 1;
    }
    count
}

fn black(pixel: [u8; 4]) -> f64 {
    255.0 - luminance(pixel)
}

pub(super) fn selection_tip(pixels: &mut [[u8; 4]]) -> bool {
    let mut visible = false;
    for pixel in pixels {
        let alpha = round_half_up(f64::from(pixel[3]) * (1.0 - luminance(*pixel) / 255.0)) as u8;
        *pixel = [0, 0, 0, alpha];
        visible |= alpha != 0;
    }
    visible
}

pub(super) fn tint_tip(pixels: &mut [[u8; 4]]) {
    let transparent = pixels.iter().any(|pixel| pixel[3] < 255);
    for pixel in pixels {
        let alpha = if transparent {
            pixel[3]
        } else {
            (black(*pixel) * 255.0 / 255.0).round_ties_even() as u8
        };
        *pixel = [220, 220, 220, alpha];
    }
}

pub(super) fn texture_coverage(pixels: &[[u8; 4]], output: &mut [u8]) {
    for (&pixel, value) in pixels.iter().zip(output) {
        *value = (black(pixel) * f64::from(pixel[3]) / 255.0).round_ties_even() as u8;
    }
}

pub(super) fn apply_grain(
    pixels: &mut [[u8; 4]], width: usize, depth: f64, texture: &[u8], texture_width: usize,
) {
    for (y, row) in pixels.chunks_exact_mut(width).enumerate() {
        if texture.is_empty() {
            let row_hash = (y as u32).wrapping_mul(3266489917);
            for (x, pixel) in row.iter_mut().enumerate() {
                let hash = (x as u32).wrapping_mul(2246822519) ^ row_hash;
                let value = ((hash.wrapping_mul(668265263) >> 12) & 255) as u8;
                grain_pixel(pixel, depth, value);
            }
        } else {
            let start = y % (texture.len() / texture_width) * texture_width;
            let values = texture[start..start + texture_width].iter().cycle();
            for (pixel, &value) in row.iter_mut().zip(values) {
                grain_pixel(pixel, depth, value);
            }
        }
    }
}

fn grain_pixel(pixel: &mut [u8; 4], depth: f64, value: u8) {
    pixel[3] = (f64::from(pixel[3]) * (1.0 - depth * f64::from(value) / 255.0)).round_ties_even() as u8;
}
