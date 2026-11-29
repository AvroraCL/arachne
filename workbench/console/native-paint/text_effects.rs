//! Composite styled glyph coverage for an editable text asset.

use crate::byte_mask::shifted_blur;
use crate::color_pixels::straight_rgba8_over;
use crate::document_png::encode_filtered_scanlines;
use std::borrow::Cow;

pub struct Shadow {
    pub(crate) color: [u8; 3],
    pub(crate) opacity: u8,
    pub(crate) offset: [isize; 2],
    pub(crate) blur: f32,
}

pub struct Gradient {
    pub(crate) start: [u8; 3],
    pub(crate) end: [u8; 3],
    pub(crate) angle: i32,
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

pub(crate) struct Mask<'a> {
    pub(crate) bytes: &'a [u8],
    pub(crate) width: usize,
    pub(crate) left: usize,
    pub(crate) top: usize,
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

pub(crate) fn encode_text(
    ink: Mask<'_>,
    outline: Option<(Mask<'_>, [u8; 3])>,
    [width, height]: [usize; 2],
    fill: [u8; 3],
    shadow: Option<&Shadow>,
    gradient: Option<&Gradient>,
) -> Option<Result<Vec<u8>, png::EncodingError>> {
    let bounds = ink.bounds()?;
    let shade = shadow.filter(|s| s.opacity != 0).map(|s| {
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
    let gradient = gradient.map(|style| GradientPaint::new(style, bounds));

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
                        .map_or(fill, |style| style.rgb(x, gradient_y));
                    row[x] = straight_rgba8_over(row[x], rgb, cover);
                }
            }
            stream.write_all(row.as_flattened())?;
        }
        Ok(())
    });
    Some(result.map(|()| output))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::file_hash::digest_hex;
    use sha2::{Digest, Sha256};
    use std::io::Cursor;

    #[test]
    fn styled_rgba_matches_previous_text_renderer() {
        let [width, height] = [61, 47];
        let mut ink = vec![0; width * height];
        for y in 4..31 {
            for x in 11..55 {
                ink[y * width + x] = ((37 * x + 29 * y + x * y) % 255 + 1) as u8;
            }
        }
        let mut edge = vec![0; ink.len()];
        for y in 0..height {
            for x in 0..width {
                for ry in y.saturating_sub(2)..(y + 3).min(height) {
                    for rx in x.saturating_sub(2)..(x + 3).min(width) {
                        edge[y * width + x] = edge[y * width + x].max(ink[ry * width + rx]);
                    }
                }
            }
        }
        let tile = |bytes| Mask {
            bytes,
            width,
            left: 0,
            top: 0,
        };
        let mut hash = Sha256::new();
        for angle in [0, 45, 90, 137, -41, 180] {
            let gradient = Gradient {
                start: [241, 130, 59],
                end: [37, 108, 232],
                angle,
            };
            for opacity in [0, 25, 50, 65, 100] {
                let shadow = Shadow {
                    color: [68, 54, 120],
                    opacity,
                    offset: [-5, 7],
                    blur: 3.0,
                };
                let png = encode_text(
                    tile(&ink),
                    Some((tile(&edge), [27, 51, 73])),
                    [width, height],
                    [230, 227, 215],
                    Some(&shadow),
                    Some(&gradient),
                )
                .unwrap()
                .unwrap();
                let mut reader = png::Decoder::new(Cursor::new(png)).read_info().unwrap();
                let mut rgba = vec![0; width * height * 4];
                reader.next_frame(&mut rgba).unwrap();
                hash.update(rgba);
            }
        }
        assert_eq!(
            digest_hex(hash.finalize()),
            "5fb82881cbeb5e9eee92a4228d0b6a63a146af6dba0a0d645976ad60a1122fa5"
        );
    }
}
