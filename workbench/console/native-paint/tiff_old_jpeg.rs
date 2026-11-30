//! Reconstruct a baseline JPEG stream from TIFF 6's obsolete JPEG fields.

use crate::glb_image::Image;
use crate::tiff_color;
use jpeg_decoder::{ColorTransform, Decoder as JpegDecoder};
use rusty_tiff::{
    tags::photometric, Decoder, ImageInfo, Limits, SampleKind, Tag, TiffError, TiffResult,
};
use std::io::{Read, Seek};

const SOI: &[u8] = b"\xff\xd8";
const EOI: &[u8] = b"\xff\xd9";

fn invalid() -> TiffError {
    TiffError::Format("invalid old-style JPEG TIFF stream".into())
}

fn unsupported() -> TiffError {
    TiffError::Unsupported("old-style JPEG TIFF layout".into())
}

fn range(data: &[u8], offset: u64, length: u64) -> TiffResult<&[u8]> {
    let start = usize::try_from(offset).map_err(|_| invalid())?;
    let length = usize::try_from(length).map_err(|_| invalid())?;
    let end = start.checked_add(length).ok_or_else(invalid)?;
    data.get(start..end)
        .filter(|bytes| !bytes.is_empty())
        .ok_or_else(invalid)
}

fn marker(out: &mut Vec<u8>, code: u8, data: &[u8]) {
    out.extend_from_slice(&[255, code]);
    out.extend_from_slice(&((data.len() + 2) as u16).to_be_bytes());
    out.extend_from_slice(data);
}

fn append(out: &mut Vec<u8>, data: &[u8], limits: &Limits) -> TiffResult<()> {
    if data.len() > limits.intermediate_buffer_size.saturating_sub(out.len()) {
        return Err(TiffError::Limits(
            "old-style JPEG TIFF stream exceeds the decode budget".into(),
        ));
    }
    out.extend_from_slice(data);
    Ok(())
}

fn optional(decoder: &mut Decoder<impl Read + Seek>, tag: u16) -> TiffResult<Option<u64>> {
    let tag = Tag::from_u16(tag);
    if decoder.current_ifd().contains(tag) {
        decoder.get_tag_u64(tag).map(Some)
    } else {
        Ok(None)
    }
}

/// Build baseline headers for TIFFs storing bare entropy data and separate
/// quantization/Huffman tables. Table numbers refer to offsets in the TIFF.
fn table_header(
    decoder: &mut Decoder<impl Read + Seek>,
    input: &[u8],
    [width, height]: [u16; 2],
    count: usize,
    sampling: [u16; 2],
) -> TiffResult<Vec<u8>> {
    let mut stream = SOI.to_vec();
    let mut ids = [[0; 3]; 3];
    for (kind, tag) in [519, 520, 521].into_iter().enumerate() {
        let offsets = decoder.get_tag_u64_vec(Tag::from_u16(tag))?;
        if offsets.len() != count {
            return Err(invalid());
        }
        for (index, &offset) in offsets.iter().enumerate() {
            let first = offsets[..index]
                .iter()
                .position(|&earlier| earlier == offset);
            let id = first.unwrap_or(index) as u8;
            ids[kind][index] = id;
            if first.is_some() {
                continue;
            }
            if kind == 0 {
                let mut values = vec![id];
                values.extend_from_slice(range(input, offset, 64)?);
                marker(&mut stream, 0xdb, &values);
            } else {
                let lengths = range(input, offset, 16)?;
                let symbols = lengths.iter().map(|&length| u64::from(length)).sum::<u64>();
                if symbols == 0 || symbols > 256 {
                    return Err(invalid());
                }
                let mut values = vec![id | if kind == 2 { 0x10 } else { 0 }];
                values.extend_from_slice(range(input, offset, 16 + symbols)?);
                marker(&mut stream, 0xc4, &values);
            }
        }
    }
    let mut frame = vec![8];
    frame.extend_from_slice(&height.to_be_bytes());
    frame.extend_from_slice(&width.to_be_bytes());
    frame.push(count as u8);
    let mut scan = vec![count as u8];
    for index in 0..count {
        let factor = if index == 0 {
            (sampling[0] << 4 | sampling[1]) as u8
        } else {
            0x11
        };
        frame.extend_from_slice(&[index as u8, factor, ids[0][index]]);
        scan.extend_from_slice(&[index as u8, ids[1][index] << 4 | ids[2][index]]);
    }
    // Some TIFF writers duplicated the chroma Huffman tables at distinct
    // offsets. Extended sequential JPEG permits the resulting third selector.
    let frame_marker = if ids[1..].iter().flatten().any(|&id| id > 1) {
        0xc1
    } else {
        0xc0
    };
    marker(&mut stream, frame_marker, &frame);
    scan.extend_from_slice(&[0, 63, 0]);
    marker(&mut stream, 0xda, &scan);
    Ok(stream)
}

/// Get JPEG sampling factors and the restart interval's byte position from
/// the existing frame header. A TIFF's sampling tag can disagree with it.
fn scan_header(stream: &[u8], components: usize) -> TiffResult<([u32; 2], usize, Option<usize>)> {
    let mut at = SOI.len();
    let mut sampling = None;
    let mut restart = None;
    loop {
        let start = at;
        if stream.get(at) != Some(&255) {
            return Err(invalid());
        }
        while stream.get(at) == Some(&255) {
            at += 1;
        }
        let [code, high, low] = stream.get(at..at + 3).ok_or_else(invalid)? else {
            return Err(invalid());
        };
        let length = usize::from(u16::from_be_bytes([*high, *low]));
        if length < 2 {
            return Err(invalid());
        }
        let end = at + 1 + length;
        let payload = stream.get(at + 3..end).ok_or_else(invalid)?;
        match code {
            0xc0 | 0xc1
                if payload.len() == 6 + 3 * components && payload[5] as usize == components =>
            {
                let [mut horizontal, mut vertical] = [1, 1];
                for component in payload[6..].chunks_exact(3) {
                    horizontal = horizontal.max(u32::from(component[1] >> 4));
                    vertical = vertical.max(u32::from(component[1] & 15));
                }
                sampling = Some([horizontal, vertical]);
            }
            0xdd if payload.len() == 2 => restart = Some(at + 3),
            0xda if payload.first() == Some(&(components as u8)) => {
                return Ok((sampling.ok_or_else(unsupported)?, start, restart));
            }
            0xda => return Err(unsupported()),
            _ => {}
        }
        at = end;
    }
}

fn jpeg_error(error: jpeg_decoder::Error) -> TiffError {
    match error {
        jpeg_decoder::Error::Unsupported(_) => unsupported(),
        _ => invalid(),
    }
}

pub(crate) fn decode(
    input: &[u8],
    decoder: &mut Decoder<impl Read + Seek>,
    info: &ImageInfo,
    size: [usize; 2],
    limits: &Limits,
) -> TiffResult<Image> {
    let count = usize::from(info.samples_per_pixel);
    let gray = matches!(
        info.photometric,
        photometric::BLACK_IS_ZERO | photometric::WHITE_IS_ZERO
    ) || (info.photometric == photometric::YCBCR && count == 1);
    if info.planar
        || info.bits_per_sample != 8
        || info.sample_kind != SampleKind::Uint
        || !(gray && count == 1
            || count == 3 && matches!(info.photometric, photometric::YCBCR | photometric::RGB))
        || optional(decoder, 512)?.is_some_and(|process| process != 1)
    {
        return Err(unsupported());
    }
    let (chunk_width, chunk_height) = info.chunk_dimensions;
    if info.tiled && (chunk_width < info.width || chunk_height < info.height) {
        return Err(unsupported());
    }
    let offset_tag = if info.tiled {
        Tag::TileOffsets
    } else {
        Tag::StripOffsets
    };
    let length_tag = if info.tiled {
        Tag::TileByteCounts
    } else {
        Tag::StripByteCounts
    };
    let offsets = decoder.get_tag_u64_vec(offset_tag)?;
    let lengths = decoder.get_tag_u64_vec(length_tag)?;
    let chunks = info.height.div_ceil(chunk_height) as usize;
    let [first_offset, first_size] = [offsets[0], lengths[0]];
    let prefix =
        match optional(decoder, 513)?.filter(|&offset| offset != 0 && offset != first_offset) {
            Some(offset) => {
                let length = optional(decoder, 514)?
                    .filter(|&length| length != 0)
                    .or_else(|| first_offset.checked_sub(offset))
                    .ok_or_else(invalid)?;
                range(input, offset, length)?
            }
            None => &[],
        };
    let mut stream = Vec::new();
    if prefix.starts_with(SOI) {
        append(&mut stream, prefix, limits)?;
    } else if !prefix.is_empty() {
        return Err(unsupported());
    }
    if !stream.ends_with(EOI) {
        let first = range(input, first_offset, first_size)?;
        if stream.is_empty() && !first.starts_with(SOI) {
            let sampling = if gray || info.photometric != photometric::YCBCR {
                [1, 1]
            } else if decoder.current_ifd().contains(Tag::YCbCrSubSampling) {
                let factors = decoder.get_tag_u16_vec(Tag::YCbCrSubSampling)?;
                let &[h @ (1 | 2 | 4), v @ (1 | 2 | 4)] = factors.as_slice() else {
                    return Err(unsupported());
                };
                [h, v]
            } else {
                [2, 2]
            };
            let height = if info.tiled {
                chunk_height
            } else {
                info.height
            };
            stream = table_header(
                decoder,
                input,
                [
                    u16::try_from(chunk_width).map_err(|_| invalid())?,
                    u16::try_from(height).map_err(|_| invalid())?,
                ],
                count,
                sampling,
            )?;
        }
        append(&mut stream, first, limits)?;
        if chunks > 1 {
            let ([h, v], scan, restart) = scan_header(&stream, count)?;
            if chunk_height % (v * 8) != 0 || stream.ends_with(EOI) {
                return Err(unsupported());
            }
            let interval = u16::try_from(chunk_width.div_ceil(h * 8) * (chunk_height / (v * 8)))
                .map_err(|_| unsupported())?;
            if let Some(restart) = restart {
                stream[restart..restart + 2].copy_from_slice(&interval.to_be_bytes());
            } else {
                stream.splice(
                    scan..scan,
                    [255, 0xdd, 0, 4, (interval >> 8) as u8, interval as u8],
                );
            }
            for index in 1..chunks {
                let data = range(input, offsets[index], lengths[index])?;
                if data.starts_with(SOI) {
                    return Err(unsupported());
                }
                append(&mut stream, &[255, 0xd0 + ((index - 1) % 8) as u8], limits)?;
                append(&mut stream, data, limits)?;
            }
        }
    }
    if !stream.ends_with(EOI) {
        append(&mut stream, EOI, limits)?;
    }
    let mut jpeg = JpegDecoder::new(stream.as_slice());
    jpeg.set_color_transform(if gray {
        ColorTransform::Grayscale
    } else {
        // Interleave decoded samples so TIFF color coefficients and ranges
        // can be applied below, including video-range YCbCr from older files.
        ColorTransform::RGB
    });
    jpeg.read_info().map_err(jpeg_error)?;
    let frame = jpeg.info().ok_or_else(invalid)?;
    let [width, height] = [usize::from(frame.width), usize::from(frame.height)];
    let [out_width, out_height] = size;
    let padded = info.tiled && width <= chunk_width as usize && height <= chunk_height as usize;
    let bytes = width
        .checked_mul(height)
        .and_then(|area| area.checked_mul(count))
        .filter(|&bytes| bytes <= limits.decoding_buffer_size)
        .ok_or_else(invalid)?;
    if frame.pixel_format.pixel_bytes() != count
        || width < out_width
        || height < out_height
        || !padded && [width, height] != size
    {
        return Err(invalid());
    }
    jpeg.set_max_decoding_buffer_size(bytes);
    let mut pixels = jpeg.decode().map_err(jpeg_error)?;
    if width != out_width {
        for row in 1..out_height {
            let start = row * width * count;
            pixels.copy_within(start..start + out_width * count, row * out_width * count);
        }
    }
    pixels.truncate(out_width * out_height * count);
    if gray {
        if info.photometric == photometric::WHITE_IS_ZERO {
            pixels.iter_mut().for_each(|value| *value = 255 - *value);
        }
        Ok(Image::from_gray(size, pixels))
    } else {
        if info.photometric == photometric::YCBCR {
            tiff_color::ycbcr_to_rgb(&mut pixels, decoder, false)?;
        }
        Ok(Image::from_rgb(size, pixels))
    }
}
