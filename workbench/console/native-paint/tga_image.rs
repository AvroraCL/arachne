//! Decode the TGA variants accepted by the material-map importer.

use crate::document_png::encode_scanlines_filtered;
use png::ColorType;
use std::io::{BufReader, Read, Seek, SeekFrom, Write};

const INVALID: &str = "无法读取贴图";
type Result<T> = std::result::Result<T, &'static str>;

fn word(bytes: &[u8]) -> u16 {
    u16::from_le_bytes([bytes[0], bytes[1]])
}

fn bgr(pixel: &[u8]) -> [u8; 4] {
    match pixel {
        [b, g, r] => [*r, *g, *b, 255],
        [b, g, r, a] => [*r, *g, *b, *a],
        [lo, hi] => {
            let word = u16::from_le_bytes([*lo, *hi]);
            let expand = |shift: u32| ((((word >> shift) & 31) * 255) / 31) as u8;
            // Match the previous importer's 15-bit packed alpha convention.
            [
                expand(10),
                expand(5),
                expand(0),
                if word & 0x8000 == 0 { 255 } else { 0 },
            ]
        }
        _ => unreachable!(),
    }
}

// The footer and optional v2 metadata are never part of the pixel stream.
// Otherwise a truncated scanline can silently borrow bytes from the footer.
pub(crate) fn raster_end(input: &mut (impl Read + Seek)) -> Result<(usize, bool)> {
    let length =
        usize::try_from(input.seek(SeekFrom::End(0)).map_err(|_| INVALID)?).map_err(|_| INVALID)?;
    if length < 26 {
        return Ok((length, false));
    }
    let mut footer = [0; 26];
    input.seek(SeekFrom::End(-26)).map_err(|_| INVALID)?;
    input.read_exact(&mut footer).map_err(|_| INVALID)?;
    if !footer.ends_with(b"TRUEVISION-XFILE.\0") {
        return Ok((length, false));
    }
    let mut end = length - 26;
    let mut opaque = false;
    for (i, field) in footer[..8].chunks_exact(4).enumerate() {
        let offset = u32::from_le_bytes(field.try_into().unwrap()) as usize;
        if offset == 0 {
            continue;
        }
        if offset < 18 || offset >= length - 26 {
            return Err(INVALID);
        }
        end = end.min(offset);
        if i == 0 {
            if length - 26 - offset < 495 {
                return Err(INVALID);
            }
            input
                .seek(SeekFrom::Start(offset as u64 + 494))
                .map_err(|_| INVALID)?;
            let mut alpha = [0];
            input.read_exact(&mut alpha).map_err(|_| INVALID)?;
            opaque = alpha[0] == 0;
        }
    }
    Ok((end, opaque))
}

struct Row {
    start: usize,
    end: usize,
    skip: usize,
}

fn packet(tag: u8, unit: usize) -> (usize, usize) {
    let count = usize::from(tag & 127) + 1;
    (count, if tag >= 128 { unit } else { count * unit })
}

// One offset per row lets even bottom-up RLE files stream into the PNG
// encoder. Old writers allow a single packet to span multiple scanlines.
fn index_rows(
    input: &mut (impl Read + Seek),
    mut pos: usize,
    end: usize,
    width: usize,
    height: usize,
    depth: u8,
    compressed: bool,
) -> Result<Vec<Row>> {
    let stride = (width * usize::from(depth)).div_ceil(8);
    if !compressed {
        if pos + stride * height > end {
            return Err(INVALID);
        }
        return Ok((0..height)
            .map(|y| Row {
                start: pos + y * stride,
                end: pos + (y + 1) * stride,
                skip: 0,
            })
            .collect());
    }
    if depth == 1 {
        return Err(INVALID);
    }
    let mut reader = BufReader::with_capacity(64 * 1024, input);
    let mut rows: Vec<Row> = Vec::with_capacity(height);
    let mut pixels = 0;
    while pixels < width * height {
        let mut tag = [0];
        reader.read_exact(&mut tag).map_err(|_| INVALID)?;
        let (count, size) = packet(tag[0], usize::from(depth / 8));
        let next = pos + 1 + size;
        if next > end || pixels + count > width * height {
            return Err(INVALID);
        }
        if pixels % width != 0 {
            rows.last_mut().unwrap().end = next;
        }
        while rows.len() * width < pixels + count {
            rows.push(Row {
                start: pos,
                end: next,
                skip: rows.len() * width - pixels,
            });
        }
        reader.seek_relative(size as i64).map_err(|_| INVALID)?;
        pixels += count;
        pos = next;
    }
    Ok(rows)
}

fn expand(
    mut bytes: &[u8],
    mut skip: usize,
    unit: usize,
    mut out: &mut [[u8; 4]],
    sample: impl Fn(&[u8]) -> [u8; 4],
) -> std::io::Result<()> {
    use std::io::ErrorKind::InvalidData;
    while !out.is_empty() {
        let (&tag, tail) = bytes.split_first().ok_or(InvalidData)?;
        let (count, size) = packet(tag, unit);
        let (src, rest) = tail.split_at_checked(size).ok_or(InvalidData)?;
        if skip >= count {
            return Err(InvalidData.into());
        }
        let (part, remaining) = out.split_at_mut((count - skip).min(out.len()));
        if tag >= 128 {
            part.fill(sample(src));
        } else {
            for (p, value) in part.iter_mut().zip(src[skip * unit..].chunks_exact(unit)) {
                *p = sample(value);
            }
        }
        bytes = rest;
        out = remaining;
        skip = 0;
    }
    Ok(())
}

pub(crate) fn convert(
    mut input: impl Read + Seek,
    output: impl Write,
) -> std::result::Result<(), Box<dyn std::error::Error>> {
    let layout = raster_end(&mut input)?;
    convert_raster(input, output, layout, png::DeflateCompression::Level(3))
}

pub(crate) fn convert_raster(
    mut input: impl Read + Seek,
    output: impl Write,
    (end, opaque): (usize, bool),
    compression: png::DeflateCompression,
) -> std::result::Result<(), Box<dyn std::error::Error>> {
    input.rewind()?;
    let mut header = [0; 18];
    input.read_exact(&mut header).map_err(|_| INVALID)?;
    let (palette_flag, kind, depth, flags) = (header[1], header[2], header[16], header[17]);
    let (color_mode, compressed) = (kind & 7, kind & 8 != 0);
    let (width, height) = (
        usize::from(word(&header[12..])),
        usize::from(word(&header[14..])),
    );
    if width == 0 || height == 0 || palette_flag > 1 || kind > 11 {
        return Err(INVALID.into());
    }
    if width > 8192 || height > 8192 {
        return Err("宽高不能超过 8192 像素".into());
    }
    let mut pos = 18 + usize::from(header[0]);
    input.seek(SeekFrom::Start(pos as u64))?;
    let mut palette = [[0, 0, 0, 255]; 256];
    let palette_bits = header[7];
    if palette_flag != 0 {
        let entry_size = match palette_bits {
            16 | 24 | 32 => usize::from(palette_bits / 8),
            _ => return Err(INVALID.into()),
        };
        let start = usize::from(word(&header[3..]));
        let count = usize::from(word(&header[5..]));
        let slots = palette.get_mut(..start + count).ok_or(INVALID)?;
        let mut entries = vec![0; count * entry_size];
        input.read_exact(&mut entries).map_err(|_| INVALID)?;
        if entry_size == 4 {
            slots[..start].fill([0; 4]);
        }
        for (slot, pixel) in slots[start..]
            .iter_mut()
            .zip(entries.chunks_exact(entry_size))
        {
            *slot = bgr(pixel);
        }
        pos += entries.len();
    }

    let color = match (color_mode, depth, palette_flag) {
        (1, 8, 1) if palette_bits != 24 => ColorType::Rgba,
        (1, 8, 1) | (2, 24, _) | (3, 1, _) => ColorType::Rgb,
        (1, 8, 0) | (3, 8, _) => ColorType::Grayscale,
        (2, 16 | 32, _) | (3, 16, _) => ColorType::Rgba,
        _ => return Err(INVALID.into()),
    };
    let sample = |pixel: &[u8]| match (color_mode, palette_flag) {
        (1, 1) => palette[pixel[0] as usize],
        (2, _) => {
            let mut rgba = bgr(pixel);
            if opaque {
                rgba[3] = 255;
            }
            rgba
        }
        _ => [
            pixel[0],
            pixel[0],
            pixel[0],
            pixel.get(1).copied().unwrap_or(255),
        ],
    };

    let mut rows = index_rows(&mut input, pos, end, width, height, depth, compressed)?;
    if flags & 0x20 == 0 {
        rows.reverse();
    }
    let mut info = png::Info::with_size(width as u32, height as u32);
    info.color_type = color;
    let unit = usize::from(depth / 8);
    let filter = if color == ColorType::Grayscale {
        png::Filter::Up
    } else {
        png::Filter::Adaptive
    };
    encode_scanlines_filtered(info, output, filter, compression, |stream| {
        let mut raw = Vec::new();
        let mut rgba = vec![[0; 4]; width];
        let mut packed = vec![0; width * color.samples()];
        let mut cursor = None;
        for row in rows {
            if cursor != Some(row.start) {
                input.seek(SeekFrom::Start(row.start as u64))?;
            }
            raw.resize(row.end - row.start, 0);
            input.read_exact(&mut raw)?;
            cursor = Some(row.end);
            if compressed {
                expand(&raw, row.skip, unit, &mut rgba, sample)?;
            } else if depth == 1 {
                for (x, p) in rgba.iter_mut().enumerate() {
                    let v = if raw[x / 8] & (128 >> (x % 8)) != 0 {
                        255
                    } else {
                        0
                    };
                    *p = [v, v, v, 255];
                }
            } else if depth == 32 {
                for (p, &[b, g, r, a]) in rgba.iter_mut().zip(raw.as_chunks::<4>().0) {
                    *p = [r, g, b, if opaque { 255 } else { a }];
                }
            } else if color == ColorType::Grayscale {
                if flags & 0x10 != 0 {
                    raw.reverse();
                }
                stream.write_all(&raw)?;
                continue;
            } else {
                for (p, pixel) in rgba.iter_mut().zip(raw.chunks_exact(unit)) {
                    *p = sample(pixel);
                }
            }
            if flags & 0x10 != 0 {
                rgba.reverse();
            }
            if color == ColorType::Rgba {
                stream.write_all(rgba.as_flattened())?;
            } else {
                for (dst, p) in packed.chunks_exact_mut(color.samples()).zip(&rgba) {
                    dst.copy_from_slice(&p[..color.samples()]);
                }
                stream.write_all(&packed)?;
            }
        }
        Ok(())
    })?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Cursor;
    fn decode(
        bytes: &[u8],
    ) -> std::result::Result<(Vec<[u8; 4]>, ColorType), Box<dyn std::error::Error>> {
        let mut out = Vec::new();
        convert(Cursor::new(bytes), &mut out)?;
        let color = png::Decoder::new(Cursor::new(&out))
            .read_info()?
            .info()
            .color_type;
        let (_, pixels) = crate::document_png::glb_png_rgba(&out)?;
        Ok((pixels, color))
    }

    #[test]
    fn rle_palette_alpha_and_both_origin_bits_remain_visible() {
        let mut bytes = [0, 1, 9, 1, 0, 2, 0, 32, 0, 0, 0, 0, 2, 0, 2, 0, 8, 0x10].to_vec();
        bytes.extend([201, 23, 7, 61, 88, 146, 220, 255]);
        bytes.extend([1, 0, 1, 129, 2]);
        let (pixels, color) = decode(&bytes).unwrap();
        assert_eq!(color, ColorType::Rgba);
        assert_eq!(
            pixels,
            [
                [220, 146, 88, 255],
                [220, 146, 88, 255],
                [7, 23, 201, 61],
                [0, 0, 0, 0]
            ]
        );
        bytes.pop();
        assert!(decode(&bytes).is_err());
    }
    #[test]
    fn raw_and_run_packets_cross_rows_and_preserve_gray_and_alpha() {
        let mut bytes = [0, 0, 11, 0, 0, 0, 0, 0, 0, 0, 0, 0, 2, 0, 4, 0, 8, 0].to_vec();
        bytes.extend([2, 1, 2, 3, 131, 4, 0, 5]);
        let (pixels, color) = decode(&bytes).unwrap();
        assert_eq!(color, ColorType::Grayscale);
        assert_eq!(pixels, [4, 5, 4, 4, 3, 4, 1, 2].map(|v| [v, v, v, 255]));
        bytes[16] = 16;
        bytes.truncate(18);
        bytes.extend([135, 34, 53]);
        assert_eq!(decode(&bytes).unwrap().0, [[34, 34, 34, 53]; 8]);
        bytes[18] = 136;
        assert!(decode(&bytes).is_err());
    }
    #[test]
    fn metadata_cannot_complete_truncated_pixels_or_packets() {
        let mut bytes = [0, 0, 2, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 0, 1, 0, 32, 40].to_vec();
        bytes.extend([30, 20, 10, 5]);
        let mut extension = [0; 495];
        extension[..2].copy_from_slice(&495u16.to_le_bytes());
        bytes.extend(extension);
        bytes.extend(22u32.to_le_bytes());
        bytes.extend([0; 4]);
        bytes.extend(b"TRUEVISION-XFILE.\0");
        assert_eq!(decode(&bytes).unwrap().0, [[10, 20, 30, 255]]);
        bytes[22 + 494] = 3;
        assert_eq!(decode(&bytes).unwrap().0, [[10, 20, 30, 5]]);
        bytes[12] = 2;
        assert!(decode(&bytes).is_err());
        bytes.drain(22..22 + 495);
        bytes[22] = 0;
        assert!(decode(&bytes).is_err());
        bytes[12] = 1;
        bytes[2] = 10;
        bytes[18] = 128;
        assert!(decode(&bytes).is_err());
    }
}
