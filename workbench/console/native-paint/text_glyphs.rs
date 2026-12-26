//! Hint, measure and rasterize horizontal glyph runs in the workbench's pixel coordinates.

use freetype::bitmap::PixelMode;
use freetype::face::{KerningMode, LoadFlag};
use freetype::ffi::{FT_Set_Var_Design_Coordinates, FT_GLYPH_BBOX_PIXELS};
use freetype::{Bitmap, Face, Library, RenderMode, StrokerLineCap, StrokerLineJoin};

pub(crate) type GlyphResult<T> = Result<T, Box<dyn std::error::Error>>;

pub(crate) struct GlyphFont(Face);

#[derive(Clone, Copy)]
struct PositionedGlyph {
    index: u32,
    position: i64,
}

pub(crate) struct GlyphRun {
    glyphs: Vec<PositionedGlyph>,
    advance: i64,
}

#[derive(Clone, Copy)]
struct Bounds {
    left: i64,
    right: i64,
    bottom: i64,
    top: i64,
}

pub(crate) struct GlyphBitmap {
    pub(crate) pixels: Vec<u8>,
    pub(crate) size: [usize; 2],
    pub(crate) offset: [i64; 2],
}

fn pixel(fixed: i64) -> i64 {
    (fixed + 32) >> 6
}

fn blend(coverage: u8, old: u8) -> u8 {
    let scaled = u32::from(old) * (255 - u32::from(coverage)) + 128;
    coverage + ((scaled + (scaled >> 8)) >> 8) as u8
}

impl GlyphFont {
    pub(crate) fn new(lib: &Library, bytes: Vec<u8>, size: u32, axes: &[f64]) -> GlyphResult<Self> {
        let mut face = lib.new_memory_face(bytes, 0)?;
        let size = size as isize * 64;
        face.set_char_size(size, size, 0, 0)?;
        if !axes.is_empty() {
            let mut coords: Vec<_> = axes
                .iter()
                .map(|&axis| (axis as i64 * 65_536) as _)
                .collect();
            // FreeType reads the coordinates synchronously and stores its own copy.
            let result = unsafe {
                FT_Set_Var_Design_Coordinates(
                    face.raw_mut(),
                    coords.len() as u32,
                    coords.as_mut_ptr(),
                )
            };
            if result != 0 {
                return Err(freetype::Error::from(result).into());
            }
        }
        Ok(Self(face))
    }

    pub(crate) fn contains(&self, ch: char) -> bool {
        self.0.get_char_index(ch as usize).is_some_and(|id| id != 0)
    }

    pub(crate) fn metrics(&self) -> [i64; 2] {
        let metrics = self.0.size_metrics().expect("font size was set");
        [
            pixel(metrics.ascender as i64),
            -pixel(metrics.descender as i64),
        ]
    }

    pub(crate) fn layout(&self, text: &str) -> GlyphResult<GlyphRun> {
        let mut glyphs = Vec::new();
        let (mut previous, mut position) = (0, 0);
        let has_kerning = self.0.has_kerning();
        for char in text.chars() {
            let index = self.0.get_char_index(char as usize).unwrap_or_default();
            self.0.load_glyph(index, LoadFlag::DEFAULT)?;
            if has_kerning && previous != 0 && index != 0 {
                if let Ok(delta) = self
                    .0
                    .get_kerning(previous, index, KerningMode::KerningDefault)
                {
                    // The existing basic-layout renderer adds rounded kerning to a 26.6 advance.
                    position += pixel(delta.x as i64);
                }
            }
            glyphs.push(PositionedGlyph { index, position });
            previous = index;
            position += self.0.glyph().metrics().horiAdvance as i64;
        }
        Ok(GlyphRun {
            glyphs,
            advance: position,
        })
    }

    fn bounds(&self, run: &GlyphRun, flags: LoadFlag) -> GlyphResult<Bounds> {
        let mut result = Bounds {
            left: 0,
            right: pixel(run.advance),
            bottom: 0,
            top: 0,
        };
        for entry in &run.glyphs {
            let x = pixel(entry.position);
            self.0.load_glyph(entry.index, flags)?;
            let box_ = self.0.glyph().get_glyph()?.get_cbox(FT_GLYPH_BBOX_PIXELS);
            result.left = result.left.min(x + box_.xMin as i64);
            result.right = result.right.max(x).max(x + box_.xMax as i64);
            result.bottom = result.bottom.min(box_.yMin as i64);
            result.top = result.top.max(box_.yMax as i64);
        }
        Ok(result)
    }

    pub(crate) fn bbox(
        &self,
        run: &GlyphRun,
        ascender: bool,
        stroke: i64,
    ) -> GlyphResult<[i64; 4]> {
        let bounds = self.bounds(run, LoadFlag::DEFAULT)?;
        let y = if ascender && !run.glyphs.is_empty() {
            self.metrics()[0]
        } else {
            0
        };
        Ok([
            bounds.left - stroke,
            y - bounds.top - stroke,
            bounds.right + stroke,
            y - bounds.bottom + stroke,
        ])
    }

    pub(crate) fn bitmap(
        &self,
        library: &Library,
        run: &GlyphRun,
        ascender: bool,
        stroke: i64,
        position: [f64; 2],
    ) -> GlyphResult<GlyphBitmap> {
        let flags = if stroke != 0 {
            LoadFlag::NO_BITMAP
        } else {
            LoadFlag::DEFAULT
        };
        let bounds = self.bounds(run, flags)?;
        let [x, y] = position.map(|value| value.floor() as i64);
        let [fx, fy] = [position[0] - x as f64, position[1] - y as f64].map(|f| f as f32);
        let asc = if ascender && !run.glyphs.is_empty() {
            self.metrics()[0]
        } else {
            0
        };
        let size = [
            (bounds.right - bounds.left + (2.0 * stroke as f32 + fx).ceil() as i64) as usize,
            (bounds.top - bounds.bottom + (2.0 * stroke as f32 + fy).ceil() as i64) as usize,
        ];
        let area = size[0]
            .checked_mul(size[1])
            .filter(|&n| n <= 16_777_216)
            .ok_or("文字超出贴图尺寸，请缩小字号或减少字符")?;
        let mut output = GlyphBitmap {
            pixels: vec![0; area],
            size,
            offset: [x + bounds.left - stroke, y + asc - bounds.top - stroke],
        };
        if output.pixels.is_empty() || run.glyphs.is_empty() {
            return Ok(output);
        }

        let (mut left, mut top) = (0, 0);
        for entry in &run.glyphs {
            self.0.load_glyph(entry.index, flags | LoadFlag::RENDER)?;
            let glyph = self.0.glyph();
            left = left.min(pixel(entry.position) + i64::from(glyph.bitmap_left()));
            top = top.max(i64::from(glyph.bitmap_top()));
        }
        let x_origin = ((-left + stroke) as f32 + fx) * 64.0;
        let y_origin = ((-top - stroke) as f32 - fy) * 64.0;
        let (x_origin, y_origin) = (x_origin.round() as i64, y_origin.round() as i64);
        let stroker = if stroke != 0 {
            let stroker = library.new_stroker()?;
            stroker.set(
                (stroke * 64) as _,
                StrokerLineCap::Round,
                StrokerLineJoin::Round,
                0,
            );
            Some(stroker)
        } else {
            None
        };
        for entry in &run.glyphs {
            let px = pixel(x_origin + entry.position);
            let py = pixel(y_origin);
            if let Some(stroker) = &stroker {
                self.0.load_glyph(entry.index, flags)?;
                let glyph = self.0.glyph().get_glyph()?.stroke_border(stroker, false)?;
                let bitmap = glyph.to_bitmap(RenderMode::Normal, None)?;
                output.draw(
                    &bitmap.bitmap(),
                    px + i64::from(bitmap.left()),
                    -py - i64::from(bitmap.top()),
                )?;
            } else {
                self.0.load_glyph(entry.index, flags | LoadFlag::RENDER)?;
                let glyph = self.0.glyph();
                output.draw(
                    &glyph.bitmap(),
                    px + i64::from(glyph.bitmap_left()),
                    -py - i64::from(glyph.bitmap_top()),
                )?;
            }
        }
        Ok(output)
    }
}

impl GlyphRun {
    pub(crate) fn width(&self) -> f64 {
        self.advance as f64 / 64.0
    }
}

impl GlyphBitmap {
    fn draw(&mut self, bitmap: &Bitmap, x: i64, y: i64) -> GlyphResult<()> {
        let width = bitmap.width() as i64;
        let rows = i64::from(bitmap.rows());
        let Some((src_x, dst_x, cols)) = clip_axis(x, width, self.size[0]) else {
            return Ok(());
        };
        let Some((src_y, dst_y, count)) = clip_axis(y, rows, self.size[1]) else {
            return Ok(());
        };
        let mode = bitmap.pixel_mode()?;
        let pitch = bitmap.pitch();
        let data = bitmap.buffer();
        for line in 0..count {
            let at = (dst_y + line) * self.size[0] + dst_x;
            let row = src_y + line;
            let stride = pitch.unsigned_abs() as usize;
            let start = if pitch >= 0 {
                row * stride
            } else {
                (rows as usize - row - 1) * stride
            };
            let source = &data[start..start + stride];
            let target = &mut self.pixels[at..at + cols];
            let sample = |index: usize| match mode {
                PixelMode::Gray => source[index],
                PixelMode::Mono => ((source[index / 8] >> (7 - index % 8)) & 1) * 255,
                PixelMode::Gray2 => ((source[index / 4] >> (6 - 2 * (index % 4))) & 3) * 85,
                PixelMode::Gray4 => ((source[index / 2] >> (4 - 4 * (index % 2))) & 15) * 17,
                _ => unreachable!(),
            };
            if !matches!(
                mode,
                PixelMode::Gray | PixelMode::Mono | PixelMode::Gray2 | PixelMode::Gray4
            ) {
                return Err("不支持该字体的字形位图格式".into());
            }
            for (i, target) in target.iter_mut().enumerate() {
                *target = blend(sample(src_x + i), *target);
            }
        }
        Ok(())
    }

    pub(crate) fn composite_gray(&self, target: &mut [u8], size: [usize; 2]) {
        let Some((src_x, dst_x, cols)) = clip_axis(self.offset[0], self.size[0] as i64, size[0])
        else {
            return;
        };
        let Some((src_y, dst_y, rows)) = clip_axis(self.offset[1], self.size[1] as i64, size[1])
        else {
            return;
        };
        for y in 0..rows {
            let start = (src_y + y) * self.size[0] + src_x;
            let output = (dst_y + y) * size[0] + dst_x;
            for (old, &value) in target[output..output + cols]
                .iter_mut()
                .zip(&self.pixels[start..start + cols])
            {
                *old = blend(value, *old);
            }
        }
    }
}

fn clip_axis(start: i64, extent: i64, limit: usize) -> Option<(usize, usize, usize)> {
    let low = start.max(0);
    let high = (start + extent).min(limit as i64);
    (low < high).then(|| ((low - start) as usize, low as usize, (high - low) as usize))
}
