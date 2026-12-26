//! Decode only the embedded, full-resolution compatibility image. Do not
//! evaluate adjustment layers or follow links to smart-object source files.
use super::{resources, PixelData, Result};
use ag_psd::reader::{read_data_raw, read_data_rle, DecodeTarget, PsdReader};
use flate2::{Decompress, FlushDecompress, Status};

const DAMAGED: &str = "PSD 合成图像素不完整";
const MISSING: &str = "PSD 未保存兼容合成图，请在原软件中启用兼容性后另存副本";

pub(super) struct Preview<'a> {
    samples: &'a [u8],
    compression: u16,
    channels: usize,
    transparent: bool,
}

impl<'a> Preview<'a> {
    pub(super) fn locate(document: &'a [u8], meta: &resources::Metadata) -> Result<Self> {
        if meta.no_preview {
            return Err(MISSING.into());
        }
        let channels = usize::from(u16::from_be_bytes(document[12..14].try_into()?));
        let (_, _, mut tail) = resources::sections(document)?;
        let mut layers = resources::section(&mut tail)?;
        let transparent = if layers.is_empty() {
            false
        } else {
            let records = resources::section(&mut layers)?;
            // A negative count declares merged transparency. A fourth
            // channel on its own is often a saved selection or spot ink.
            records.first().is_some_and(|value| value & 128 != 0)
        };
        if !(3..=56).contains(&channels) || transparent && channels == 3 {
            return Err("PSD 合成图通道数无效".into());
        }
        let (kind, samples) = tail.split_at_checked(2).ok_or(MISSING)?;
        let compression = u16::from_be_bytes(kind.try_into()?);
        if samples.is_empty() || compression > 3 {
            return Err(MISSING.into());
        }
        Ok(Self {
            samples,
            compression,
            channels,
            transparent,
        })
    }

    pub(super) fn decode(&self, width: u32, height: u32) -> Result<PixelData> {
        let (w, h) = (width as usize, height as usize);
        let size = w * h;
        if (size as u64) * (self.channels as u64) > super::MAX_PIXELS {
            return Err("PSD 合成图通道数据过大".into());
        }
        let mut target = DecodeTarget::rgba(w, h);
        match self.compression {
            0 => {
                if self.samples.len() != size * self.channels {
                    return Err(DAMAGED.into());
                }
                for (index, plane) in self.samples.chunks_exact(size).take(4).enumerate() {
                    read_data_raw(plane, Some(&mut target), 8, 4, index);
                }
            }
            1 => {
                let offsets = (0..self.channels).collect::<Vec<_>>();
                let mut reader = PsdReader::new(self.samples, None, None);
                read_data_rle(&mut reader, Some(&mut target), w, h, 8, 4, &offsets, false)
                    .map_err(|_| DAMAGED)?;
            }
            2 | 3 => self.inflate(&mut target)?,
            _ => return Err(MISSING.into()),
        }
        // Photoshop stores RGB over a white matte in the merged preview.
        // Undo the matte before any ICC transform, never on a spot channel.
        for px in target.data.chunks_exact_mut(4) {
            if !self.transparent {
                px[3] = 255;
                continue;
            }
            let a = i32::from(px[3]);
            if a == 0 {
                px[..3].fill(0);
            } else if a != 255 {
                for c in &mut px[..3] {
                    *c = ((i32::from(*c) * 255 - 255 * (255 - a) + a / 2) / a).clamp(0, 255) as u8;
                }
            }
        }
        Ok(target.into_pixel_data())
    }

    // Editors write either one zlib stream for the full planar image or
    // one stream per channel. Both cases share one bounded channel buffer.
    fn inflate(&self, target: &mut DecodeTarget) -> Result<()> {
        let mut decoder = Decompress::new(true);
        let mut input = self.samples;
        let mut plane = vec![0; target.width * target.height];
        for channel in 0..self.channels {
            let (i, o) = (decoder.total_in(), decoder.total_out());
            let status = decoder
                .decompress(input, &mut plane, FlushDecompress::None)
                .map_err(|_| DAMAGED)?;
            if decoder.total_out() - o != plane.len() as u64 {
                return Err(DAMAGED.into());
            }
            input = &input[(decoder.total_in() - i) as usize..];
            if status == Status::StreamEnd {
                decoder.reset(true);
            } else if channel + 1 == self.channels {
                let i = decoder.total_in();
                let end = decoder
                    .decompress(input, &mut [0], FlushDecompress::Finish)
                    .map_err(|_| DAMAGED)?;
                if end != Status::StreamEnd || decoder.total_out() != o + plane.len() as u64 {
                    return Err(DAMAGED.into());
                }
                input = &input[(decoder.total_in() - i) as usize..];
            }
            if channel >= 4 {
                continue;
            }
            if self.compression == 3 {
                for row in plane.chunks_exact_mut(target.width) {
                    let mut last = 0u8;
                    for value in row {
                        last = last.wrapping_add(*value);
                        *value = last;
                    }
                }
            }
            read_data_raw(&plane, Some(target), 8, 4, channel);
        }
        if !input.is_empty() {
            return Err(DAMAGED.into());
        }
        Ok(())
    }
}
