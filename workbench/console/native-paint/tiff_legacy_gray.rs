//! Packed scanlines from legacy grayscale TIFFs.
//!
//! Format reference: LibTIFF tif_next.c and tif_thunder.c, see Rust-TIFF-LICENSES.txt.

use crate::tiff_chunks::PackedRows;
use rusty_tiff::{
    tags::{compression, photometric, predictor, sample_format},
    Decoder, Limits, Tag, TiffError, TiffResult,
};
use std::{
    io::{self, Read, Seek},
    path::Path,
};

pub(crate) fn read_gray12(
    path: &Path,
    decoder: &mut Decoder<impl Read + Seek>,
    [width, height]: [usize; 2],
    limits: &Limits,
) -> TiffResult<Vec<u8>> {
    let mut tag = |tag, default| {
        if decoder.current_ifd().contains(tag) {
            decoder.get_tag_u32(tag)
        } else {
            Ok(default)
        }
    };
    let photo = tag(
        Tag::PhotometricInterpretation,
        u32::from(photometric::BLACK_IS_ZERO),
    )?;
    if !matches!(
        u16::try_from(photo),
        Ok(photometric::BLACK_IS_ZERO | photometric::WHITE_IS_ZERO)
    ) || tag(Tag::SamplesPerPixel, 1)? != 1
        || !matches!(
            u16::try_from(tag(Tag::SampleFormat, u32::from(sample_format::UINT))?),
            Ok(sample_format::UINT | sample_format::VOID)
        )
        || tag(Tag::Predictor, u32::from(predictor::NONE))? != u32::from(predictor::NONE)
    {
        return Err(TiffError::Unsupported("12-bit TIFF sample layout".into()));
    }
    let compression = u16::try_from(tag(Tag::Compression, 1)?)
        .map_err(|_| TiffError::Format("invalid TIFF compression".into()))?;
    if !matches!(
        compression,
        compression::NONE
            | compression::LZW
            | compression::DEFLATE
            | compression::OLD_DEFLATE
            | compression::PACKBITS
            | 34925
            | 50000
    ) {
        return Err(TiffError::Unsupported("12-bit TIFF compression".into()));
    }
    let fill_order = match tag(Tag::FillOrder, 1)? {
        n @ (1 | 2) => n as u16,
        _ => return Err(TiffError::Format("invalid TIFF fill order".into())),
    };
    let tiled = tag(Tag::TileWidth, 0)? != 0 || decoder.current_ifd().contains(Tag::TileOffsets);
    let (chunk_width, chunk_height) = if tiled {
        (
            decoder.get_tag_u32(Tag::TileWidth)? as usize,
            decoder.get_tag_u32(Tag::TileLength)? as usize,
        )
    } else {
        let rows = if decoder.current_ifd().contains(Tag::RowsPerStrip) {
            decoder.get_tag_u64(Tag::RowsPerStrip)?.min(height as u64) as usize
        } else {
            height
        };
        (width, rows)
    };
    if chunk_width == 0 || chunk_height == 0 {
        return Err(TiffError::Format("zero-sized 12-bit TIFF chunk".into()));
    }
    let (across, down) = (width.div_ceil(chunk_width), height.div_ceil(chunk_height));
    let stride = (chunk_width * 12).div_ceil(8);
    let packed_rows = if tiled {
        across * down * chunk_height
    } else {
        height
    };
    let dimension = |value| {
        u32::try_from(value)
            .map_err(|_| TiffError::Limits("12-bit TIFF exceeds the decode budget".into()))
    };
    let packed = PackedRows {
        stride: dimension(stride)?,
        rows: dimension(packed_rows)?,
        rows_per_chunk: dimension(chunk_height)?,
        tiled,
        compression,
        fill_order,
    }
    .read(path, decoder, limits)?;
    let mut gray = vec![0; width * height];
    // Keep the previous I;16-to-working conversion: packed values are
    // widened without scaling before quantizing to 8-bit working samples.
    for (index, chunk) in packed.chunks(stride * chunk_height).enumerate() {
        let x0 = index % across * chunk_width;
        let y0 = index / across * chunk_height;
        let visible_width = chunk_width.min(width - x0);
        let visible_height = chunk_height.min(height - y0);
        for (y, row) in chunk.chunks_exact(stride).take(visible_height).enumerate() {
            let target = (y0 + y) * width + x0;
            let pixels = &mut gray[target..target + visible_width];
            for (pair, bytes) in pixels.chunks_exact_mut(2).zip(row.chunks_exact(3)) {
                pair[0] = quantize_gray16(u16::from(bytes[0]) << 4 | u16::from(bytes[1]) >> 4);
                pair[1] = quantize_gray16((u16::from(bytes[1]) & 15) << 8 | u16::from(bytes[2]));
            }
            if visible_width % 2 != 0 {
                let last = visible_width / 2 * 3;
                pixels[visible_width - 1] =
                    quantize_gray16(u16::from(row[last]) << 4 | u16::from(row[last + 1]) >> 4);
            }
        }
    }
    Ok(gray)
}

pub(crate) fn quantize_gray16(sample: u16) -> u8 {
    ((u32::from(sample) + 128) / 257) as u8
}

fn byte(input: &mut impl Read) -> io::Result<u8> {
    let mut value = [0];
    input.read_exact(&mut value)?;
    Ok(value[0])
}

fn store(row: &mut [u8], index: usize, bits: usize, gray: u8) {
    let pixels_per_byte = 8 / bits;
    let shift = bits * (pixels_per_byte - 1 - index % pixels_per_byte);
    let mask = ((1 << bits) - 1) << shift;
    let packed = &mut row[index / pixels_per_byte];
    *packed = (*packed & !mask) | (gray << shift);
}

pub(crate) fn read_next(input: &mut impl Read, output: &mut [u8], width: usize) -> io::Result<()> {
    for row in output.chunks_exact_mut(width.div_ceil(4)) {
        row.fill(255);
        match byte(input)? {
            0 => input.read_exact(row)?,
            0x40 => {
                let mut header = [0; 4];
                input.read_exact(&mut header)?;
                let offset = usize::from(u16::from_be_bytes([header[0], header[1]]));
                let count = usize::from(u16::from_be_bytes([header[2], header[3]]));
                let span = row.get_mut(offset..offset + count).ok_or_else(|| {
                    io::Error::new(
                        io::ErrorKind::InvalidData,
                        "NeXT literal span exceeds the scanline",
                    )
                })?;
                input.read_exact(span)?;
            }
            mut code => {
                let mut offset = 0;
                loop {
                    let gray = code >> 6;
                    let count = usize::from(code & 63).min(width - offset);
                    for index in offset..offset + count {
                        store(row, index, 2, gray);
                    }
                    offset += count;
                    if offset == width {
                        break;
                    }
                    code = byte(input)?;
                }
            }
        }
    }
    Ok(())
}

pub(crate) fn read_thunder(
    input: &mut impl Read,
    output: &mut [u8],
    width: usize,
) -> io::Result<()> {
    for row in output.chunks_exact_mut(width.div_ceil(2)) {
        row.fill(0);
        let mut offset = 0;
        let mut previous = 0u8;
        while offset < width {
            let code = byte(input)?;
            match code >> 6 {
                0 => {
                    let count = usize::from(code & 63);
                    if count > width - offset {
                        return Err(io::Error::new(
                            io::ErrorKind::InvalidData,
                            "ThunderScan run exceeds the scanline",
                        ));
                    }
                    for index in offset..offset + count {
                        store(row, index, 4, previous);
                    }
                    offset += count;
                }
                mode @ (1 | 2) => {
                    let bits = usize::from(mode) + 1;
                    let skip = 1u8 << (bits - 1);
                    for slot in (0..6 / bits).rev() {
                        let delta = (code >> (slot * bits)) & (2 * skip - 1);
                        if delta != skip {
                            let signed = if delta < skip {
                                delta as i8
                            } else {
                                delta as i8 - (2 * skip) as i8
                            };
                            previous = previous.wrapping_add_signed(signed) & 15;
                            store(row, offset, 4, previous);
                            offset += 1;
                            if offset == width {
                                break;
                            }
                        }
                    }
                }
                _ => {
                    previous = code & 15;
                    store(row, offset, 4, previous);
                    offset += 1;
                }
            }
        }
    }
    Ok(())
}
