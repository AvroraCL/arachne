//! PSD channel bytes. ag-psd supplies the records and compressed channel
//! slices. Its PixelData is RGBA8, so read the original samples here. Bound
//! every run by its declared row and check the last zlib checksum as well.
use super::Result;
use ag_psd::psd::Compression;
use flate2::{Decompress, FlushDecompress, Status};
use std::{borrow::Cow, io};

fn damaged() -> io::Error {
    io::Error::new(io::ErrorKind::InvalidData, "PSD 图像通道长度或压缩数据无效")
}

fn take<'a>(bytes: &mut &'a [u8], count: usize) -> io::Result<&'a [u8]> {
    let (data, tail) = bytes.split_at_checked(count).ok_or_else(damaged)?;
    *bytes = tail;
    Ok(data)
}

// PSD PackBits runs never span scanlines. Short rows must fail instead of
// shifting the following rows into the wrong Y coordinate.
fn unpack(mut bytes: &[u8], mut row: &mut [u8]) -> io::Result<()> {
    while let Some((&code, rest)) = bytes.split_first() {
        bytes = rest;
        if code == 128 {
            continue;
        }
        let n = if code < 128 {
            usize::from(code) + 1
        } else {
            257 - usize::from(code)
        };
        let (run, remaining) = row.split_at_mut_checked(n).ok_or_else(damaged)?;
        if code < 128 {
            run.copy_from_slice(take(&mut bytes, n)?);
        } else {
            run.fill(take(&mut bytes, 1)?[0]);
        }
        row = remaining;
    }
    if !row.is_empty() {
        return Err(damaged());
    }
    Ok(())
}

fn undo_prediction(row: &mut [u8], wide: bool) {
    // Prediction resets per row. At 16 bits a difference is one big-endian
    // sample (including carries), not two unrelated byte differences.
    if wide {
        let mut last = 0u16;
        for value in row.as_chunks_mut::<2>().0 {
            last = last.wrapping_add(u16::from_be_bytes(*value));
            *value = last.to_be_bytes();
        }
    } else {
        let mut last = 0u8;
        for value in row {
            last = last.wrapping_add(*value);
            *value = last;
        }
    }
}

struct Zip<'a> {
    bytes: &'a [u8],
    codec: Decompress,
    ended: bool,
}

impl<'a> Zip<'a> {
    fn new(bytes: &'a [u8]) -> Self {
        Self {
            bytes,
            codec: Decompress::new(true),
            ended: false,
        }
    }

    // A composite may contain a single stream or several joined precisely
    // at channel boundaries. A layer channel must always be a single stream.
    fn fill(&mut self, mut output: &mut [u8], mut boundary: bool) -> io::Result<()> {
        while !output.is_empty() {
            if self.ended {
                if !boundary {
                    return Err(damaged());
                }
                self.codec.reset(true);
                self.ended = false;
                boundary = false;
            }
            let (i, o) = (self.codec.total_in(), self.codec.total_out());
            self.ended = self
                .codec
                .decompress(self.bytes, output, FlushDecompress::None)
                .map_err(|_| damaged())?
                == Status::StreamEnd;
            let consumed = (self.codec.total_in() - i) as usize;
            let count = (self.codec.total_out() - o) as usize;
            if consumed == 0 && count == 0 && !self.ended {
                return Err(damaged());
            }
            self.bytes = &self.bytes[consumed..];
            output = &mut output[count..];
            boundary &= count == 0;
        }
        Ok(())
    }

    fn finish(&mut self) -> io::Result<()> {
        if !self.ended {
            let (i, o) = (self.codec.total_in(), self.codec.total_out());
            let end = self
                .codec
                .decompress(self.bytes, &mut [0], FlushDecompress::Finish)
                .map_err(|_| damaged())?;
            if end != Status::StreamEnd || self.codec.total_out() != o {
                return Err(damaged());
            }
            self.bytes = &self.bytes[(self.codec.total_in() - i) as usize..];
        }
        if !self.bytes.is_empty() {
            return Err(damaged());
        }
        Ok(())
    }
}

enum Input<'a> {
    Raw { data: Cow<'a, [u8]>, offset: usize },
    PackBits { sizes: &'a [u8], bytes: &'a [u8] },
    Zip(Box<Zip<'a>>),
    Constant(u8),
}

pub(super) struct Plane<'a> {
    input: Input<'a>,
    prediction: Option<bool>,
}

impl<'a> Plane<'a> {
    fn new(input: Input<'a>) -> Self {
        Self {
            input,
            prediction: None,
        }
    }
    pub(super) fn constant(byte: u8) -> Self {
        Self::new(Input::Constant(byte))
    }

    pub(super) fn channel(
        data: &'a [u8],
        compression: Compression,
        width: usize,
        height: usize,
        wide: bool,
    ) -> Result<Self> {
        if matches!(
            compression,
            Compression::ZipWithoutPrediction | Compression::ZipWithPrediction
        ) {
            return Ok(Self {
                input: Input::Zip(Box::new(Zip::new(data))),
                prediction: (compression == Compression::ZipWithPrediction).then_some(wide),
            });
        }
        Ok(split(data, compression as u16, width, height, wide, 1)?
            .pop()
            .ok_or_else(damaged)?)
    }

    pub(super) fn read(&mut self, row: &mut [u8]) -> io::Result<()> {
        match &mut self.input {
            Input::Raw { data, offset } => {
                let end = *offset + row.len();
                row.copy_from_slice(data.get(*offset..end).ok_or_else(damaged)?);
                *offset = end;
            }
            Input::PackBits { sizes, bytes } => {
                let next = take(sizes, 2)?;
                let len = u16::from_be_bytes([next[0], next[1]]);
                unpack(take(bytes, len.into())?, row)?;
            }
            Input::Zip(codec) => codec.fill(row, false)?,
            Input::Constant(byte) => row.fill(*byte),
        }
        if let Some(wide) = self.prediction {
            undo_prediction(row, wide);
        }
        Ok(())
    }

    pub(super) fn finish(&mut self) -> io::Result<()> {
        match &mut self.input {
            Input::Zip(codec) => codec.finish(),
            Input::Raw { data, offset } if *offset != data.len() => Err(damaged()),
            Input::PackBits { sizes, bytes } if !sizes.is_empty() || !bytes.is_empty() => {
                Err(damaged())
            }
            _ => Ok(()),
        }
    }
}

// RAW and RLE have independent, seekable planes. Only the rare ZIP
// composite (one zlib stream covering several channels) needs expansion
// here. Keep at most RGBA, discarding any saved selections after checking.
pub(super) fn split(
    mut bytes: &[u8],
    compression: u16,
    width: usize,
    height: usize,
    wide: bool,
    channels: usize,
) -> Result<Vec<Plane<'_>>> {
    let size = width * height * if wide { 2 } else { 1 };
    if (size as u64) * channels as u64 > super::MAX_PIXELS {
        return Err("PSD 合成图通道数据过大".into());
    }
    let mut planes = Vec::with_capacity(channels.min(4));
    match compression {
        0 => {
            if bytes.len() != size * channels {
                return Err(damaged().into());
            }
            for plane in bytes.chunks_exact(size).take(4) {
                planes.push(Plane::new(Input::Raw {
                    data: Cow::Borrowed(plane),
                    offset: 0,
                }));
            }
        }
        1 => {
            let sizes = take(&mut bytes, 2 * height * channels)?;
            for (channel, sizes) in sizes.chunks_exact(2 * height).enumerate() {
                let len: usize = sizes
                    .as_chunks::<2>()
                    .0
                    .iter()
                    .map(|len| usize::from(u16::from_be_bytes(*len)))
                    .sum();
                let bytes = take(&mut bytes, len)?;
                if channel < 4 {
                    planes.push(Plane::new(Input::PackBits { sizes, bytes }));
                }
            }
            if !bytes.is_empty() {
                return Err(damaged().into());
            }
        }
        2 | 3 => {
            let mut zip = Zip::new(bytes);
            let mut data = Vec::new();
            for channel in 0..channels {
                data.resize(size, 0);
                zip.fill(&mut data, channel > 0)?;
                if channel < 4 {
                    planes.push(Plane {
                        input: Input::Raw {
                            data: Cow::Owned(std::mem::take(&mut data)),
                            offset: 0,
                        },
                        prediction: (compression == 3).then_some(wide),
                    });
                }
            }
            zip.finish()?;
        }
        _ => return Err(damaged().into()),
    }
    Ok(planes)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn bounded_packbits_and_16_bit_prediction() -> Result<()> {
        let mut row = [0; 6];
        unpack(&[128, 254, 7, 2, 1, 2, 3, 128], &mut row)?;
        assert_eq!(row, [7, 7, 7, 1, 2, 3]);
        for data in [&[252, 7][..], &[250, 7], &[251], &[5, 1], &[251, 0, 0, 0]] {
            assert!(unpack(data, &mut row).is_err());
        }
        row = [0x44, 0xff, 0, 2, 0xff, 0xfe];
        undo_prediction(&mut row, true);
        assert_eq!(row, [0x44, 0xff, 0x45, 1, 0x44, 0xff]);
        Ok(())
    }
}
