//! Decode PSD channels one row at a time, preserving straight alpha and
//! 16-bit samples through profile conversion. Masks are untagged coverage.
use super::{check_size, document_png, plane::Plane, Result, Source};
use crate::{icc, icc_pixels};
use ag_psd::psd::ChannelId;
use std::{
    fs::File,
    io::{self, BufWriter, Write},
    path::Path,
};

pub(super) struct Samples<'a> {
    size: [u32; 2],
    wide: bool,
    planes: [Plane<'a>; 4],
    matte: bool,
}

fn channel<'a>(
    source: &'a Source,
    id: ChannelId,
    [width, height]: [u32; 2],
    wide: bool,
) -> Result<Option<Plane<'a>>> {
    let Some(raw) = &source.raw_data else {
        return Ok(None);
    };
    let mut channels = raw.channels.iter().filter(|c| c.id == id);
    let Some(item) = channels.next() else {
        return Ok(None);
    };
    if channels.next().is_some() {
        return Err("PSD 中存在重复的图层通道".into());
    }
    let Some(data) = item.data.as_deref() else {
        return Ok(None);
    };
    Plane::channel(
        data,
        item.compression,
        width as usize,
        height as usize,
        wide,
    )
    .map(Some)
}

impl<'a> Samples<'a> {
    pub(super) fn layer(source: &'a Source, size: [u32; 2], wide: bool) -> Result<Option<Self>> {
        if size.contains(&0) {
            return Ok(None);
        }
        let read = |id| channel(source, id, size, wide);
        let rgb = [
            read(ChannelId::Color0)?,
            read(ChannelId::Color1)?,
            read(ChannelId::Color2)?,
        ];
        if rgb.iter().all(Option::is_none) {
            return Ok(None);
        }
        let [Some(r), Some(g), Some(b)] = rgb else {
            return Err("PSD 图层的 RGB 像素不全".into());
        };
        let alpha = read(ChannelId::Transparency)?.unwrap_or_else(|| Plane::constant(255));
        Ok(Some(Self {
            size,
            wide,
            planes: [r, g, b, alpha],
            matte: false,
        }))
    }

    pub(super) fn empty(wide: bool) -> Self {
        Self {
            size: [1, 1],
            wide,
            planes: std::array::from_fn(|_| Plane::constant(0)),
            matte: false,
        }
    }

    pub(super) fn merged(
        size: [u32; 2],
        wide: bool,
        mut planes: Vec<Plane<'a>>,
        matte: bool,
    ) -> Result<Self> {
        if !matte {
            planes.truncate(3);
            planes.push(Plane::constant(255));
        }
        let planes = planes
            .try_into()
            .map_err(|_| "PSD 合成图缺少色彩或透明通道")?;
        Ok(Self {
            size,
            wide,
            planes,
            matte,
        })
    }

    fn rows(&mut self, mut write: impl FnMut(&mut [u8]) -> io::Result<()>) -> io::Result<()> {
        let [w, h] = self.size;
        let mut channel = vec![0; w as usize * if self.wide { 2 } else { 1 }];
        let mut pixels = vec![0; channel.len() * 4];
        for _ in 0..h {
            for (index, plane) in self.planes.iter_mut().enumerate() {
                plane.read(&mut channel)?;
                if self.wide {
                    for (p, v) in pixels
                        .as_chunks_mut::<8>()
                        .0
                        .iter_mut()
                        .zip(channel.as_chunks::<2>().0)
                    {
                        p[2 * index..2 * index + 2].copy_from_slice(v);
                    }
                } else {
                    for (p, &v) in pixels.as_chunks_mut::<4>().0.iter_mut().zip(&channel) {
                        p[index] = v;
                    }
                }
            }
            if self.matte {
                unmatte(&mut pixels, self.wide);
            }
            write(&mut pixels)?;
        }
        for plane in &mut self.planes {
            plane.finish()?;
        }
        Ok(())
    }

    #[cfg(test)]
    pub(super) fn collect(mut self) -> Result<Vec<u8>> {
        let mut bytes = Vec::new();
        self.rows(|row| {
            bytes.extend_from_slice(row);
            Ok(())
        })?;
        Ok(bytes)
    }

    pub(super) fn save(mut self, path: &Path, profile: Option<&[u8]>, working: &str) -> Result<()> {
        let [w, h] = self.size;
        check_size(w, h)?;
        let mut file = BufWriter::new(File::create_new(path)?);
        let source = profile.unwrap_or(icc::profile_bytes("srgb")?);
        let target = icc::profile_bytes(working)?;
        if self.wide {
            let (color, transform) = if source == target {
                (png::ColorType::Rgba, None)
            } else {
                let (color, cms) =
                    icc_pixels::png16_transform(source, working, png::ColorType::Rgba)?;
                (color, Some(cms))
            };
            let (tag, icc) = document_png::working_png_tags(working);
            let mut info = document_png::document_png_info(w, h, color, tag, icc);
            info.bit_depth = png::BitDepth::Sixteen;
            document_png::encode_scanlines(info, &mut file, |stream| {
                let mut scratch = vec![0; w as usize * 2 * color.samples()];
                self.rows(|row| {
                    if let Some(cms) = &transform {
                        cms.transform_pixels(row, &mut scratch);
                        stream.write_all(&scratch)
                    } else {
                        stream.write_all(row)
                    }
                })
            })?;
        } else {
            icc_pixels::with_rgba_conversion(source, target, w as usize, |convert| {
                document_png::write_working_png([w, h], working, working, &mut file, |write| {
                    self.rows(|row| {
                        let rgba = row.as_chunks_mut::<4>().0;
                        convert(rgba);
                        write(rgba)
                    })
                })
            })?
            .map_err(|_| "PSD 图层数据不完整或无法转换到工程工作空间")?;
        }
        file.flush()?;
        Ok(())
    }
}

pub(super) fn mask(
    source: &Source,
    size: [u32; 2],
    wide: bool,
    base: u8,
    path: &Path,
) -> Result<()> {
    let (mut plane, [w, h]) = if size.contains(&0) {
        (Plane::constant(base), [1, 1])
    } else {
        (
            channel(source, ChannelId::UserMask, size, wide)?.ok_or("PSD 缺少蒙版像素")?,
            size,
        )
    };
    let mut info = document_png::document_png_info(w, h, png::ColorType::Grayscale, 0, &[]);
    if wide {
        info.bit_depth = png::BitDepth::Sixteen;
    }
    let mut file = BufWriter::new(File::create_new(path)?);
    let mut row = vec![0; w as usize * if wide { 2 } else { 1 }];
    document_png::encode_scanlines(info, &mut file, |stream| {
        for _ in 0..h {
            plane.read(&mut row)?;
            stream.write_all(&row)?;
        }
        plane.finish()
    })?;
    file.flush()?;
    Ok(())
}

// Only merged previews with a negative layer count use a white matte.
// Undo that matte in encoded space, before the ICC conversion. 65535²
// requires a wider intermediate than signed 32 bits.
fn unmatte(row: &mut [u8], wide: bool) {
    let recover = |v: i64, a: i64, max: i64| {
        if a == 0 {
            0
        } else {
            ((v * max - max * (max - a) + a / 2) / a).clamp(0, max)
        }
    };
    if wide {
        for px in row.as_chunks_mut::<8>().0 {
            let a = i64::from(u16::from_be_bytes([px[6], px[7]]));
            if a == 65535 {
                continue;
            }
            for v in px[..6].as_chunks_mut::<2>().0 {
                *v = (recover(u16::from_be_bytes(*v).into(), a, 65535) as u16).to_be_bytes();
            }
        }
    } else {
        for px in row.as_chunks_mut::<4>().0 {
            let a = i64::from(px[3]);
            if a == 255 {
                continue;
            }
            for v in &mut px[..3] {
                *v = recover((*v).into(), a, 255) as u8;
            }
        }
    }
}
