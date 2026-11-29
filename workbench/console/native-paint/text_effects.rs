//! Composite styled glyph coverage for an editable text asset.

use crate::byte_mask::shifted_blur;
use crate::color_pixels::straight_rgba8_over;
use std::slice::{from_raw_parts, from_raw_parts_mut};

#[repr(C)]
pub struct Shadow {
    color: [u8; 3],
    opacity: u8,
    offset: [isize; 2],
    blur: f32,
}

#[repr(C)]
pub struct Gradient {
    start: [u8; 3],
    end: [u8; 3],
    angle: i32,
}

struct GradientPaint {
    start: [f32; 3],
    delta: [f32; 3],
    center: [f32; 2],
    direction: [f32; 2],
    span: f32,
}

impl GradientPaint {
    fn new(style: &Gradient, [left, top, right, bottom]: [usize; 4]) -> Self {
        let radians = f64::from(style.angle).to_radians();
        let (x, y) = (radians.cos(), radians.sin());
        let span = (x.abs() * (right - left) as f64 + y.abs() * (bottom - top) as f64).max(1.0);
        let start = style.start.map(f32::from);
        Self {
            start,
            delta: std::array::from_fn(|i| f32::from(style.end[i]) - start[i]),
            center: [
                (left + right - 1) as f32 * 0.5,
                (top + bottom - 1) as f32 * 0.5,
            ],
            direction: [x as f32, y as f32],
            span: span as f32,
        }
    }

    fn rgb(&self, x: usize, y: f32) -> [u8; 3] {
        // Keep the f32 arithmetic and round-to-even used by the text renderer.
        let x = (x as f32 - self.center[0]) * self.direction[0];
        let mix = (0.5 + (y + x) / self.span).clamp(0.0, 1.0);
        std::array::from_fn(|i| (self.start[i] + mix * self.delta[i]).round_ties_even() as u8)
    }

    fn row_offset(&self, y: usize) -> f32 {
        (y as f32 - self.center[1]) * self.direction[1]
    }
}

/// Color one packed glyph raster, applying its shadow, outline and fill in that order.
///
/// # Safety
/// Each plane has width * height elements and output is disjoint from
/// the inputs. Dimensions are positive. Bounds are the nonempty ink rectangle
/// inside that raster. Outline mask and color are both present or both null.
/// A non-null shadow or gradient points to initialized style data.
#[no_mangle]
pub unsafe extern "C" fn arachne_text_effects_v1(
    ink: *const u8,
    outline: *const u8,
    width: usize,
    height: usize,
    bounds: &[usize; 4],
    fill: &[u8; 3],
    outline_color: *const [u8; 3],
    shadow: *const Shadow,
    gradient: *const Gradient,
    pixels: *mut [u8; 4],
) {
    let count = width * height;
    let ink = unsafe { from_raw_parts(ink, count) };
    let pixels = unsafe { from_raw_parts_mut(pixels, count) };
    let outline = unsafe { outline_color.as_ref() }
        .map(|color| (unsafe { from_raw_parts(outline, count) }, *color));
    let shade = unsafe { shadow.as_ref() }
        .filter(|s| s.opacity != 0)
        .map(|s| {
            let mask = outline.map_or(ink, |(mask, _)| mask);
            let mut shifted = vec![0; count];
            shifted_blur(mask, &mut shifted, [width, height], s.offset, s.blur);
            let opacity: [u8; 256] = std::array::from_fn(|i| {
                (i as f64 * f64::from(s.opacity) / 100.0).round_ties_even() as u8
            });
            (shifted, s.color, opacity)
        });
    let gradient = unsafe { gradient.as_ref() }.map(|style| GradientPaint::new(style, *bounds));

    for (y, row) in pixels.chunks_exact_mut(width).enumerate() {
        let offset = y * width;
        let gradient_y = gradient.as_ref().map_or(0.0, |style| style.row_offset(y));
        for (x, pixel) in row.iter_mut().enumerate() {
            let i = offset + x;
            let cover = ink[i];
            let mut color = [0; 4];
            if let Some((mask, [r, g, b], opacity)) = &shade {
                let alpha = opacity[usize::from(mask[i])];
                if alpha != 0 {
                    color = [*r, *g, *b, alpha];
                }
            }
            if let Some((mask, outline)) = outline {
                color = straight_rgba8_over(color, outline, mask[i].saturating_sub(cover));
            }
            if cover != 0 {
                let rgb = gradient
                    .as_ref()
                    .map_or(*fill, |style| style.rgb(x, gradient_y));
                color = straight_rgba8_over(color, rgb, cover);
            }
            *pixel = color;
        }
    }
}
