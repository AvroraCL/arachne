//! Rasterize the brush resource swatch using the same alpha rules for each host.

use super::brush_luminance::{luminance, round_half_up};

const MAX_STAMPS: usize = 76;
const WIDTH: usize = 200;
const HEIGHT: usize = 100;
pub(super) const PIXELS: usize = WIDTH * HEIGHT;

fn stamps(radius: f64, spacing: f64, scatter: f64, out: &mut [[f64; 2]; MAX_STAMPS]) -> usize {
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

pub(super) fn tip_coverage(pixels: &[[u8; 4]], output: &mut [u8]) {
    let transparent = pixels.iter().any(|pixel| pixel[3] < 255);
    for (&pixel, value) in pixels.iter().zip(output) {
        *value = if transparent {
            pixel[3]
        } else {
            black(pixel).round_ties_even() as u8
        };
    }
}

pub(super) fn texture_coverage(pixels: &[[u8; 4]], output: &mut [u8]) {
    for (&pixel, value) in pixels.iter().zip(output) {
        *value = (black(pixel) * f64::from(pixel[3]) / 255.0).round_ties_even() as u8;
    }
}

fn apply_grain(
    pixels: &mut [[u8; 4]],
    width: usize,
    depth: f64,
    texture: &[u8],
    texture_width: usize,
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
    pixel[3] =
        (f64::from(pixel[3]) * (1.0 - depth * f64::from(value) / 255.0)).round_ties_even() as u8;
}

pub(super) struct Coverage<'a> {
    pub pixels: &'a [u8],
    pub width: usize,
}

impl Coverage<'_> {
    fn height(&self) -> usize {
        self.pixels.len() / self.width
    }

    fn sample(&self, u: f64, v: f64) -> f64 {
        let width = self.width;
        let height = self.height();
        let x = (u * width as f64 - 0.5).clamp(0., (width - 1) as f64);
        let y = (v * height as f64 - 0.5).clamp(0., (height - 1) as f64);
        let (left, top) = (x as usize, y as usize);
        let (right, bottom) = ((left + 1).min(width - 1), (top + 1).min(height - 1));
        let mix = |a: f64, b: f64, t| a + (b - a) * t;
        let pixel = |row, column| f64::from(self.pixels[row * width + column]);
        let above = mix(pixel(top, left), pixel(top, right), x.fract());
        let below = mix(pixel(bottom, left), pixel(bottom, right), x.fract());
        mix(above, below, y.fract()) / 255.
    }
}

pub(super) fn raster(
    [radius, hardness, opacity, flow, spacing, scatter, angle, roundness, grain]: [f64; 9],
    tip: Option<Coverage<'_>>,
    texture: Option<Coverage<'_>>,
    output: &mut [[u8; 4]; PIXELS],
) {
    let radius = (radius / 5.).clamp(5., 22.);
    let aspect = roundness / 100.;
    let opacity = opacity * flow;
    let inner = hardness.min(0.999) * radius;
    let radius_squared = radius * radius;
    let inner_squared = inner * inner;
    let (sin, cos) = angle.to_radians().sin_cos();
    let (half_width, half_height) = tip.as_ref().map_or((radius, radius), |mask| {
        let scale = radius / mask.width.max(mask.height()) as f64;
        (mask.width as f64 * scale, mask.height() as f64 * scale)
    });
    let (extent_x, extent_y) = if tip.is_some() {
        (
            cos.abs() * half_width + sin.abs() * aspect * half_height,
            sin.abs() * half_width + cos.abs() * aspect * half_height,
        )
    } else {
        (
            radius * cos.hypot(sin * aspect),
            radius * sin.hypot(cos * aspect),
        )
    };
    let mut positions = [[0.; 2]; MAX_STAMPS];
    let count = stamps(radius, spacing, scatter, &mut positions);
    let mut coverage = vec![0.; PIXELS];
    if opacity > 0. {
        for &[x, y] in &positions[..count] {
            let left = (x - extent_x).floor().max(0.) as usize;
            let right = (x + extent_x).ceil().min(WIDTH as f64) as usize;
            let top = (y - extent_y).floor().max(0.) as usize;
            let bottom = (y + extent_y).ceil().min(HEIGHT as f64) as usize;
            for row in top..bottom {
                let dy = row as f64 + 0.5 - y;
                for col in left..right {
                    let dx = col as f64 + 0.5 - x;
                    let u = cos * dx + sin * dy;
                    let v = (-sin * dx + cos * dy) / aspect;
                    let stamp = if let Some(tip) = tip.as_ref() {
                        if u.abs() > half_width || v.abs() > half_height {
                            continue;
                        }
                        tip.sample(0.5 + u / (2. * half_width), 0.5 + v / (2. * half_height))
                    } else {
                        let squared = u * u + v * v;
                        if squared >= radius_squared {
                            continue;
                        }
                        if squared <= inner_squared {
                            1.
                        } else {
                            (radius - squared.sqrt()) / (radius - inner)
                        }
                    };
                    let current = &mut coverage[row * WIDTH + col];
                    *current += stamp * opacity * (1. - *current);
                }
            }
        }
    }
    for (pixel, coverage) in output.iter_mut().zip(coverage) {
        let alpha = (coverage * 255.).round_ties_even() as u8;
        *pixel = if alpha > 0 {
            [220, 220, 220, alpha]
        } else {
            [0; 4]
        };
    }
    if grain > 0. {
        let (pixels, width) = texture
            .as_ref()
            .map_or((&[][..], 0), |map| (map.pixels, map.width));
        apply_grain(output, WIDTH, grain / 100., pixels, width);
    }
}
