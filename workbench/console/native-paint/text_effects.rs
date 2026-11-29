//! Composite styled glyph coverage for an editable text asset.

use crate::byte_mask::shifted_blur;
use crate::color_pixels::straight_rgba8_over;
use crate::document_png::encode_filtered_scanlines;
use std::borrow::Cow;
use std::ptr::null_mut;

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

#[repr(C)]
pub struct GlyphTile {
    pixels: *const u8,
    width: usize,
    height: usize,
    left: usize,
    top: usize,
}

struct Mask<'a> {
    bytes: &'a [u8],
    width: usize,
    left: usize,
    top: usize,
}

impl<'a> Mask<'a> {
    fn row(&self, y: usize) -> Option<&'a [u8]> {
        let start = y.checked_sub(self.top)? * self.width;
        self.bytes.get(start..start + self.width)
    }

    fn bounds(&self) -> Option<[usize; 4]> {
        let mut bounds = [self.width, self.bytes.len() / self.width, 0, 0];
        for (y, row) in self.bytes.chunks_exact(self.width).enumerate() {
            if let Some(left) = row.iter().position(|&value| value != 0) {
                bounds[0] = bounds[0].min(left);
                bounds[1] = bounds[1].min(y);
                bounds[2] = bounds[2].max(row.iter().rposition(|&value| value != 0).unwrap() + 1);
                bounds[3] = y + 1;
            }
        }
        (bounds[2] != 0).then(|| {
            let [l, t, r, b] = bounds;
            [l + self.left, t + self.top, r + self.left, b + self.top]
        })
    }

    fn padded(&self, [width, height]: [usize; 2]) -> Cow<'a, [u8]> {
        if self.width == width && self.bytes.len() == width * height {
            return Cow::Borrowed(self.bytes);
        }
        let mut padded = vec![0; width * height];
        for (y, row) in self.bytes.chunks_exact(self.width).enumerate() {
            let begin = (self.top + y) * width + self.left;
            padded[begin..begin + self.width].copy_from_slice(row);
        }
        Cow::Owned(padded)
    }
}

impl GlyphTile {
    unsafe fn mask(&self) -> Mask<'_> {
        Mask {
            bytes: unsafe { std::slice::from_raw_parts(self.pixels, self.width * self.height) },
            width: self.width,
            left: self.left,
            top: self.top,
        }
    }
}

/// Encode one text asset from the cropped glyph tiles, applying shadow, outline and fill.
/// Release the returned buffer with arachne_free_document_png_v1.
/// On failure, zero length means empty ink and usize::MAX means a PNG encoding error.
///
/// # Safety
/// All dimensions are positive. Each tile contains width * height readable
/// bytes and lies inside the output raster. Outline and outline color are
/// both present or both null. Non-null style pointers are initialized.
#[no_mangle]
pub unsafe extern "C" fn arachne_encode_text_png_v1(
    ink: &GlyphTile,
    outline: *const GlyphTile,
    width: usize,
    height: usize,
    fill: &[u8; 3],
    outline_color: *const [u8; 3],
    shadow: *const Shadow,
    gradient: *const Gradient,
    length: &mut usize,
) -> *mut u8 {
    *length = 0;
    let ink = unsafe { ink.mask() };
    let Some(bounds) = ink.bounds() else {
        return null_mut();
    };
    let outline = unsafe { outline.as_ref().zip(outline_color.as_ref()) }
        .map(|(tile, color)| (unsafe { tile.mask() }, *color));
    let shade = unsafe { shadow.as_ref() }
        .filter(|s| s.opacity != 0)
        .map(|s| {
            let extent = [width, height];
            let source = outline
                .as_ref()
                .map_or(&ink, |(mask, _)| mask)
                .padded(extent);
            let mut shifted = vec![0; width * height];
            shifted_blur(&source, &mut shifted, extent, s.offset, s.blur);
            let opacity: [u8; 256] = std::array::from_fn(|i| {
                (i as f64 * f64::from(s.opacity) / 100.0).round_ties_even() as u8
            });
            (shifted, s.color, opacity)
        });
    let gradient = unsafe { gradient.as_ref() }.map(|style| GradientPaint::new(style, bounds));

    let mut info = png::Info::with_size(width as u32, height as u32);
    info.color_type = png::ColorType::Rgba;
    let mut output = Vec::new();
    let mut row = vec![[0; 4]; width];
    let result = encode_filtered_scanlines(info, &mut output, png::Filter::Up, |stream| {
        for y in 0..height {
            row.fill([0; 4]);
            if let Some((mask, [r, g, b], opacity)) = &shade {
                for (pixel, &coverage) in row.iter_mut().zip(&mask[y * width..(y + 1) * width]) {
                    let alpha = opacity[usize::from(coverage)];
                    if alpha != 0 {
                        *pixel = [*r, *g, *b, alpha];
                    }
                }
            }
            let ink_row = ink.row(y).unwrap_or_default();
            if let Some((mask, color)) = &outline {
                if let Some(edge_row) = mask.row(y) {
                    for (i, &coverage) in edge_row.iter().enumerate() {
                        let x = mask.left + i;
                        let inside = x
                            .checked_sub(ink.left)
                            .and_then(|i| ink_row.get(i))
                            .copied()
                            .unwrap_or(0);
                        let cover = coverage.saturating_sub(inside);
                        if cover != 0 {
                            row[x] = straight_rgba8_over(row[x], *color, cover);
                        }
                    }
                }
            }
            let gradient_y = gradient.as_ref().map_or(0.0, |style| style.row_offset(y));
            for (offset, &cover) in ink_row.iter().enumerate() {
                if cover != 0 {
                    let x = ink.left + offset;
                    let rgb = gradient
                        .as_ref()
                        .map_or(*fill, |style| style.rgb(x, gradient_y));
                    row[x] = straight_rgba8_over(row[x], rgb, cover);
                }
            }
            stream.write_all(row.as_flattened())?;
        }
        Ok(())
    });
    if result.is_err() {
        *length = usize::MAX;
        return null_mut();
    }
    *length = output.len();
    Box::into_raw(output.into_boxed_slice()).cast::<u8>()
}
