//! Exact placed-image samples for scanline-ordered drawing exports.
//! Keep packed source rows until the compositor actually needs their floats.
//! PNG cannot seek backwards, so non-monotone transforms use an anonymous
//! seekable file. No cache survives this export.
mod color;
use super::{
    open_png_with_alpha, raster_color, rgba8, BitDepth, DecodeRgba, RasterReader, LINEAR_BYTES,
};
use crate::color_pixels::working_decode_table;
use crate::drawing_scratch::{temporary_file, Pixel};
use crate::transfer::WorkingTransfer;
pub(crate) use color::Color;
use std::fs::File;
use std::io::{Read, Seek, SeekFrom, Write};
use std::path::Path;

type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;

#[inline]
pub(super) fn wide_pixel(p: &[u8], decode: &WorkingTransfer) -> Pixel {
    let channels = p.len() / 2;
    let read = |i: usize| f32::from(u16::from_be_bytes([p[i * 2], p[i * 2 + 1]])) / 65535.;
    let a = if channels % 2 == 0 {
        read(channels - 1)
    } else {
        1.
    };
    if a == 0. {
        return [0.; 4];
    }
    let rgb = if channels < 3 {
        [read(0); 3]
    } else {
        [read(0), read(1), read(2)]
    };
    let [r, g, b] = decode.decode(rgb);
    [r * a, g * a, b * a, a]
}

struct Band {
    png: RasterReader,
    convert: Color,
    top: usize,
    data: Vec<u8>,
}
impl Band {
    fn ensure(&mut self, y: usize, end: usize, stride: usize) -> Result<()> {
        if y < self.top {
            return Err("图层读取顺序无效".into());
        }
        let next = self.top + self.data.len() / stride;
        if end <= next {
            return Ok(());
        }
        if y > self.top {
            let skip = (y.min(next) - self.top) * stride;
            self.data.drain(..skip);
            self.top = y;
        }
        self.data
            .try_reserve_exact(end.saturating_sub(next.max(y)) * stride)?;
        for line in next..end {
            let row = self.png.next_row()?.ok_or("PNG 行不完整")?;
            if line >= y {
                self.data.extend_from_slice(self.convert.apply(row.data()));
            }
        }
        Ok(())
    }
    fn finish(&mut self) -> Result<()> {
        while self.png.next_row()?.is_some() {}
        self.png.finish()?;
        Ok(())
    }
}

enum Storage {
    Forward(Box<Band>),
    Random {
        file: File,
        offsets: Vec<Option<u64>>,
    },
    Packed(Vec<u8>),
}

/// Small random-access stamp sources stay packed. Only the taps touched by
/// the brush become floating point RGBA. Rows on disk are top-down.
pub(crate) struct Stamp(Source);

impl Stamp {
    pub(crate) fn open(path: &Path, space: &str, side: usize) -> Result<Option<Self>> {
        let png = open_png_with_alpha(std::io::BufReader::new(File::open(path)?), true)?;
        if [png.info().width as usize, png.info().height as usize] != [side; 2] {
            return Ok(None);
        }
        // No forward span and sufficient space for the entire source force
        // Packed. Interlaced PNGs retain the existing whole-image fallback.
        Ok(Source::from_reader(png, space, false, None, side * side * 8)?.map(Self))
    }

    pub(crate) fn pixel(&self, row: usize, col: usize) -> Pixel {
        let s = &self.0;
        let Storage::Packed(data) = &s.storage else {
            unreachable!()
        };
        let bpp = s.channels * if s.wide { 2 } else { 1 };
        let index = ((s.size[1] - 1 - row) * s.size[0] + col) * bpp;
        let p = &data[index..index + bpp];
        if s.wide {
            wide_pixel(p, &s.transfer)
        } else {
            narrow_pixel(
                p,
                &DecodeRgba {
                    color: &s.table,
                    alpha: &LINEAR_BYTES,
                },
                s.gray,
            )
        }
    }
}

pub(crate) struct Source {
    pub size: [usize; 2],
    storage: Storage,
    channels: usize,
    wide: bool,
    transfer: WorkingTransfer,
    table: [f32; 256],
    wide_table: Vec<f32>,
    gray: bool,
}
impl Source {
    pub fn open(
        path: &Path,
        space: &str,
        authored: bool,
        span: Option<f64>,
        budget: usize,
    ) -> Result<Option<Self>> {
        let png = open_png_with_alpha(std::io::BufReader::new(File::open(path)?), true)?;
        Self::from_reader(png, space, authored, span, budget)
    }

    // The preview reader already has the legacy project's expansion
    // policy. Preserve it and the open handle instead of reopening the path.
    pub(crate) fn preview(png: RasterReader, space: &str, authored: bool) -> Result<Self> {
        // A zero span plans three rows at most, including endpoint padding.
        let budget = 3 * png.info().width as usize * 8;
        Self::from_reader(png, space, authored, Some(0.), budget)?
            .ok_or_else(|| "交错 PNG 不支持顺序取样".into())
    }

    fn from_reader(
        mut png: RasterReader,
        space: &str,
        authored: bool,
        span: Option<f64>,
        budget: usize,
    ) -> Result<Option<Self>> {
        let info = png.info();
        let size = crate::glb_image::checked_size(info.width, info.height)?;
        let color = raster_color(info, space, authored)?;
        let (_, bits) = png.output_color_type();
        let wide = bits == BitDepth::Sixteen;
        // Adam7 interleaves rows across several passes.
        if info.interlaced {
            return Ok(None);
        }
        let transfer = color.transfer;
        let (mut convert, channels) = Color::prepare(&png, &color, space, authored)?;
        let stride = size[0] * channels * if wide { 2 } else { 1 };
        // The placement scale is relative to the longest source side.
        // Allow both bilinear taps and clamping at a fractional endpoint.
        let max_rows =
            span.map(|v| ((v * size[0].max(size[1]) as f64).ceil() as usize).saturating_add(3));
        let storage = if max_rows.is_some_and(|n| n.min(size[1]) * stride <= budget) {
            Storage::Forward(Box::new(Band {
                png,
                convert,
                top: 0,
                data: Vec::new(),
            }))
        } else {
            let bytes = stride * size[1];
            let storage = if bytes <= budget {
                let mut packed = Vec::new();
                packed.try_reserve_exact(bytes)?;
                for _ in 0..size[1] {
                    let row = png.next_row()?.ok_or("PNG 行不完整")?;
                    packed.extend_from_slice(convert.apply(row.data()));
                }
                Storage::Packed(packed)
            } else {
                // Transparent gutters are common on placed artwork. Omit
                // all-zero rows entirely, including their later disk seeks.
                let mut file = temporary_file(&std::env::temp_dir())?;
                let zero = vec![0; stride];
                let mut offsets = Vec::with_capacity(size[1]);
                let mut offset = 0;
                for _ in 0..size[1] {
                    let row = png.next_row()?.ok_or("PNG 行不完整")?;
                    let bytes = convert.apply(row.data());
                    if channels % 2 == 0 && bytes == zero {
                        offsets.push(None);
                    } else {
                        file.write_all(bytes)?;
                        offsets.push(Some(offset));
                        offset += stride as u64;
                    }
                }
                Storage::Random { file, offsets }
            };
            png.finish()?;
            storage
        };
        // Evaluate exactly the original curve for every 16-bit code. Only
        // independent channels can use this, never a grayscale conversion.
        let gray = crate::transfer::gray_space(transfer);
        let decode = WorkingTransfer::new(transfer);
        let wide_table = if wide && channels == 4 && !gray && size[0] * size[1] >= 1024 * 1024 {
            (0..=u16::MAX)
                .map(|i| decode.decode([f32::from(i) / 65535.; 3])[0])
                .collect()
        } else {
            Vec::new()
        };
        Ok(Some(Self {
            size,
            storage,
            channels,
            wide,
            transfer: decode,
            wide_table,
            table: working_decode_table(transfer),
            gray,
        }))
    }
    pub fn finish(&mut self) -> Result<()> {
        if let Storage::Forward(band) = &mut self.storage {
            band.finish()?;
        }
        Ok(())
    }

    pub fn prepare(&mut self, [x, y, w, h]: [usize; 4]) -> Result<()> {
        if w == 0
            || h == 0
            || w > self.size[0].saturating_sub(x)
            || h > self.size[1].saturating_sub(y)
        {
            return Err("置入图像取样范围无效".into());
        }
        if let Storage::Forward(band) = &mut self.storage {
            let bpp = self.channels * if self.wide { 2 } else { 1 };
            band.ensure(y, y + h, self.size[0] * bpp)?;
        }
        Ok(())
    }
    /// One forward-only row of alpha, at the same source precision as crop().
    /// The caller retains at most two of these for bilinear filtering.
    pub(crate) fn alpha_row(&mut self, y: usize, target: &mut [f32]) -> Result<()> {
        let width = self.size[0];
        self.prepare([0, y, width, 1])?;
        let Storage::Forward(band) = &self.storage else {
            return Err("透明度取样需要顺序读取".into());
        };
        let bpp = self.channels * if self.wide { 2 } else { 1 };
        let offset = (y - band.top) * width * bpp;
        let row = band.data[offset..offset + width * bpp].chunks_exact(bpp);
        if self.channels % 2 != 0 {
            target.fill(1.);
        } else if self.wide {
            for (out, p) in target.iter_mut().zip(row) {
                *out = f32::from(u16::from_be_bytes([p[bpp - 2], p[bpp - 1]])) / 65535.;
            }
        } else {
            for (out, p) in target.iter_mut().zip(row) {
                *out = LINEAR_BYTES[p[bpp - 1] as usize];
            }
        }
        Ok(())
    }

    /// Rotation can revisit a previous scanline. Preserve only the source
    /// alpha codes inside the inverse footprint, at one or two bytes per pixel.
    /// Opaque PNGs need no pixel storage, but must still pass the full CRC.
    pub(crate) fn alpha_crop(
        &mut self,
        [left, top, w, h]: [usize; 4],
    ) -> Result<impl Fn(usize, usize) -> f32> {
        let mut data = Vec::new();
        let wide = self.wide;
        if self.channels % 2 == 0 {
            let bytes = if wide { 2 } else { 1 };
            let bpp = self.channels * bytes;
            let stride = self.size[0] * bpp;
            data.try_reserve_exact(w * h * bytes)?;
            for y in top..top + h {
                self.prepare([left, y, w, 1])?;
                let Storage::Forward(band) = &self.storage else {
                    return Err("透明度取样需要顺序读取".into());
                };
                let start = (y - band.top) * stride + left * bpp;
                for pixel in band.data[start..start + w * bpp].chunks_exact(bpp) {
                    data.extend_from_slice(&pixel[bpp - bytes..]);
                }
            }
        }
        self.finish()?;
        Ok(move |x, y| {
            if data.is_empty() {
                return 1.;
            }
            let index = (y - top) * w + x - left;
            if wide {
                f32::from(u16::from_be_bytes([data[index * 2], data[index * 2 + 1]])) / 65535.
            } else {
                LINEAR_BYTES[data[index] as usize]
            }
        })
    }

    /// Fetch the two packed rows needed by one bin of bilinear taps.
    /// Decode only the requested pixels, never a full floating-point row.
    pub(crate) fn preview_rows(&mut self, y: usize) -> Result<impl Fn(usize, usize) -> Pixel + '_> {
        let [width, height] = self.size;
        self.prepare([0, y, width, 2.min(height - y)])?;
        let source = &*self;
        let Storage::Forward(band) = &self.storage else {
            return Err("缩略图需要顺序取样".into());
        };
        let bpp = self.channels * if self.wide { 2 } else { 1 };
        let t = DecodeRgba {
            color: &self.table,
            alpha: &LINEAR_BYTES,
        };
        Ok(move |x, row| {
            let pos = ((row - band.top) * width + x) * bpp;
            let p = &band.data[pos..pos + bpp];
            if !source.wide_table.is_empty() {
                table_pixel(p, &source.wide_table)
            } else if source.wide {
                wide_pixel(p, &source.transfer)
            } else {
                narrow_pixel(p, &t, source.gray)
            }
        })
    }

    pub fn crop(&mut self, rect: [usize; 4]) -> Result<Vec<Pixel>> {
        let mut result = Vec::new();
        self.crop_into(rect, &mut result)?;
        Ok(result)
    }

    pub(crate) fn crop_into(
        &mut self,
        rect @ [x, y, w, h]: [usize; 4],
        result: &mut Vec<Pixel>,
    ) -> Result<()> {
        self.prepare(rect)?;
        let bpp = self.channels * if self.wide { 2 } else { 1 };
        let stride = self.size[0] * bpp;
        result.clear();
        result.try_reserve_exact(w * h)?;
        let mut scratch = Vec::new();
        let t = DecodeRgba {
            color: &self.table,
            alpha: &LINEAR_BYTES,
        };
        for j in y..y + h {
            let off = j * stride + x * bpp;
            let row = match &mut self.storage {
                Storage::Forward(band) => {
                    let off = off - band.top * stride;
                    &band.data[off..off + w * bpp]
                }
                Storage::Random { file, offsets } => {
                    let Some(offset) = offsets[j] else {
                        result.resize(result.len() + w, [0.; 4]);
                        continue;
                    };
                    scratch.resize(w * bpp, 0);
                    file.seek(SeekFrom::Start(offset + (x * bpp) as u64))?;
                    file.read_exact(&mut scratch)?;
                    &scratch[..]
                }
                Storage::Packed(data) => &data[off..off + w * bpp],
            };
            if !self.wide_table.is_empty() {
                result.extend(
                    row.as_chunks::<8>()
                        .0
                        .iter()
                        .map(|p| table_pixel(p, &self.wide_table)),
                );
            } else if self.wide {
                result.extend(row.chunks_exact(bpp).map(|p| wide_pixel(p, &self.transfer)));
            } else {
                result.extend(
                    row.chunks_exact(bpp)
                        .map(|p| narrow_pixel(p, &t, self.gray)),
                );
            }
        }
        Ok(())
    }
}

#[inline]
fn table_pixel(p: &[u8], table: &[f32]) -> Pixel {
    let alpha = u16::from_be_bytes([p[6], p[7]]);
    if alpha == 0 {
        return [0.; 4];
    }
    let a = f32::from(alpha) / 65535.;
    let value = |k: usize| table[u16::from_be_bytes([p[k], p[k + 1]]) as usize] * a;
    [value(0), value(2), value(4), a]
}

#[inline]
fn narrow_pixel(p: &[u8], t: &DecodeRgba<'_>, gray: bool) -> Pixel {
    let v = match p.len() {
        1 => rgba8::<1>(p, 0),
        2 => rgba8::<2>(p, 0),
        3 => rgba8::<3>(p, 0),
        _ => rgba8::<4>(p, 0),
    };
    if gray {
        t.pixel::<true>(v)
    } else {
        t.pixel::<false>(v)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::document_png::document_raster_plane;
    use png::{ColorType, Encoder};
    use std::fs;

    #[test]
    fn adjacent_overlapping_and_backward_tiles_retain_exact_samples() -> Result<()> {
        let name =
            std::env::temp_dir().join(format!("arachne-strips-{}.png", uuid::Uuid::new_v4()));
        for channels in [
            ColorType::Rgba,
            ColorType::Rgb,
            ColorType::GrayscaleAlpha,
            ColorType::Grayscale,
        ] {
            for depth in [BitDepth::Eight, BitDepth::Sixteen] {
                let (width, height) = if depth == BitDepth::Sixteen && channels == ColorType::Rgba {
                    (1024, 1024)
                } else {
                    (49, 35)
                };
                let mut data = Vec::new();
                {
                    let mut png = Encoder::new(&mut data, width, height);
                    png.set_color(channels);
                    png.set_depth(depth);
                    let mut output = png.write_header()?;
                    let stride = width as usize
                        * channels.samples()
                        * if depth == BitDepth::Eight { 1 } else { 2 };
                    let mut bytes = vec![0; stride * height as usize];
                    for (i, b) in bytes[..stride * 19].iter_mut().enumerate() {
                        *b = (i * 67 + i / 37) as u8;
                    }
                    output.write_image_data(&bytes)?;
                }
                File::create_new(&name)?.write_all(&data)?;
                for space in ["srgb", "display-p3", "gray-g22"] {
                    let (_, pixels) = document_raster_plane(&name, space, false, None)?;
                    let stamp =
                        Stamp(Source::open(&name, space, false, None, usize::MAX)?.unwrap());
                    for y in 0..21 {
                        for x in 0..49 {
                            assert_eq!(
                                stamp.pixel(height as usize - 1 - y, x),
                                pixels[y * width as usize + x]
                            );
                        }
                    }
                    for (span, budget) in [(Some(0.5), usize::MAX), (None, usize::MAX), (None, 0)] {
                        let mut source = Source::open(&name, space, false, span, budget)?.unwrap();
                        let mut samples = vec![
                            [0, 2, 23, 14],
                            [22, 2, 27, 14],
                            [1, 14, 44, 10],
                            [7, 32, 40, 3],
                        ];
                        if span.is_none() {
                            samples.reverse();
                        }
                        for r @ [x, y, w, _] in samples {
                            let crop = source.crop(r)?;
                            for (j, row) in crop.chunks_exact(w).enumerate() {
                                let offset = (y + j) * width as usize + x;
                                assert_eq!(row, &pixels[offset..offset + w]);
                            }
                        }
                        source.finish()?;
                    }
                }
                fs::remove_file(&name)?;
            }
        }
        Ok(())
    }

    #[test]
    fn keyed_transparency_precedes_wide_profile_conversion() -> Result<()> {
        let name = std::env::temp_dir().join(format!("arachne-key-{}.png", uuid::Uuid::new_v4()));
        for kind in [ColorType::Rgb, ColorType::Grayscale] {
            let mut png = Encoder::new(File::create_new(&name)?, 3, 1);
            png.set_color(kind);
            png.set_depth(BitDepth::Sixteen);
            let key = [0x44, 0x23, 0x13, 0xf5, 0x73, 0xb4][..kind.samples() * 2].to_vec();
            png.set_trns(key.clone());
            let mut samples = key.repeat(3);
            samples[1] -= 1;
            samples[4 * kind.samples() + 1] += 1;
            png.write_header()?.write_image_data(&samples)?;
            let (_, pixels) = document_raster_plane(&name, "display-p3", false, None)?;
            assert_eq!(
                pixels.iter().map(|p| p[3]).collect::<Vec<_>>(),
                [1., 0., 1.]
            );
            let mut reader = Source::open(&name, "display-p3", false, Some(1.), 1024)?.unwrap();
            assert_eq!(reader.crop([0, 0, 3, 1])?, pixels);
            reader.finish()?;
            drop(reader);
            fs::remove_file(&name)?;
        }
        Ok(())
    }
}
