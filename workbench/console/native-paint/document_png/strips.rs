//! Exact placed-image samples for scanline-ordered drawing exports.
//! Keep packed source rows until the compositor actually needs their floats.
//! PNG cannot seek backwards, so non-monotone transforms use an anonymous
//! seekable file. No cache survives this export.
use super::{open_raster, raster_color, rgba8, BitDepth, DecodeRgba, RasterReader, LINEAR_BYTES};
use crate::color_pixels::working_decode_table;
use crate::drawing_scratch::{temporary_file, Pixel};
use crate::transfer::WorkingTransfer;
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
    top: usize,
    data: Vec<u8>,
}
impl Band {
    fn ensure(&mut self, y: usize, end: usize, stride: usize) -> Result<()> {
        if y < self.top {
            return Err("图层读取顺序无效".into());
        }
        let next = self.top + self.data.len() / stride;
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
                self.data.extend_from_slice(row.data());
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
    Random(File),
    Packed(Vec<u8>),
}

pub(crate) struct Source {
    pub size: [usize; 2],
    storage: Storage,
    channels: usize,
    wide: bool,
    transfer: WorkingTransfer,
    table: [f32; 256],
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
        let mut png = open_raster(path)?;
        let info = png.info();
        let size = crate::glb_image::checked_size(info.width, info.height)?;
        let color = raster_color(info, space, authored)?;
        let (format, bits) = png.output_color_type();
        let wide = bits == BitDepth::Sixteen;
        // Preserve Adam7, ICC and legacy transparency handling in decode_plane.
        if info.interlaced || color.conversion.is_some() || wide && info.trns.is_some() {
            return Ok(None);
        }
        let transfer = color.transfer;
        let channels = format.samples();
        let stride = size[0] * channels * if wide { 2 } else { 1 };
        // The placement scale is relative to the longest source side.
        // Allow both bilinear taps and clamping at a fractional endpoint.
        let max_rows =
            span.map(|v| ((v * size[0].max(size[1]) as f64).ceil() as usize).saturating_add(3));
        let storage = if max_rows.is_some_and(|n| n.min(size[1]) * stride <= budget) {
            Storage::Forward(Box::new(Band {
                png,
                top: 0,
                data: Vec::new(),
            }))
        } else {
            let bytes = stride * size[1];
            let mut packed = Vec::new();
            let mut file = if bytes <= budget {
                packed.try_reserve_exact(bytes)?;
                None
            } else {
                Some(temporary_file(&std::env::temp_dir())?)
            };
            for _ in 0..size[1] {
                let row = png.next_row()?.ok_or("PNG 行不完整")?;
                if let Some(f) = &mut file {
                    f.write_all(row.data())?;
                } else {
                    packed.extend_from_slice(row.data());
                }
            }
            png.finish()?;
            file.map_or(Storage::Packed(packed), Storage::Random)
        };
        Ok(Some(Self {
            size,
            storage,
            channels,
            wide,
            transfer: WorkingTransfer::new(transfer),
            table: working_decode_table(transfer),
            gray: crate::transfer::gray_space(transfer),
        }))
    }
    pub fn finish(&mut self) -> Result<()> {
        if let Storage::Forward(band) = &mut self.storage {
            band.finish()?;
        }
        Ok(())
    }

    pub fn crop(&mut self, [x, y, w, h]: [usize; 4]) -> Result<Vec<Pixel>> {
        if w == 0
            || h == 0
            || w > self.size[0].saturating_sub(x)
            || h > self.size[1].saturating_sub(y)
        {
            return Err("置入图像取样范围无效".into());
        }
        let bpp = self.channels * if self.wide { 2 } else { 1 };
        let stride = self.size[0] * bpp;
        let mut result = Vec::new();
        result.try_reserve_exact(w * h)?;
        let mut scratch = Vec::new();
        if let Storage::Forward(band) = &mut self.storage {
            band.ensure(y, y + h, stride)?;
        }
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
                Storage::Random(file) => {
                    scratch.resize(w * bpp, 0);
                    file.seek(SeekFrom::Start(off as u64))?;
                    file.read_exact(&mut scratch)?;
                    &scratch[..]
                }
                Storage::Packed(data) => &data[off..off + w * bpp],
            };
            if self.wide {
                result.extend(row.chunks_exact(bpp).map(|p| wide_pixel(p, &self.transfer)));
            } else {
                let pixel = |p: &[u8]| {
                    let v = match bpp {
                        1 => rgba8::<1>(p, 0),
                        2 => rgba8::<2>(p, 0),
                        3 => rgba8::<3>(p, 0),
                        _ => rgba8::<4>(p, 0),
                    };
                    if self.gray {
                        t.pixel::<true>(v)
                    } else {
                        t.pixel::<false>(v)
                    }
                };
                result.extend(row.chunks_exact(bpp).map(pixel));
            }
        }
        Ok(result)
    }
}
