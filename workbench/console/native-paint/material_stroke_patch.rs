//! Only the painted rectangle crosses the browser boundary. Keep the actual
//! asset full-sized so saved files, layer replay and older readers agree.
use super::{size, Result, UNREADABLE};
use crate::document_png::encode_filtered_scanlines;
use png::{BitDepth, ColorType, Filter, Info};
use std::io::{self, BufRead, Seek, Write};

pub(super) fn expand(
    input: impl BufRead + Seek,
    output: impl Write,
    [side, left, top]: [u32; 3],
) -> Result<()> {
    let [width, _] = size(side, side)?;
    let mut decoder = png::Decoder::new(input);
    decoder.set_ignore_text_chunk(true);
    let header = decoder.read_header_info().map_err(|_| UNREADABLE)?;
    if left >= side || top >= side || header.width > side - left || header.height > side - top {
        return Err("笔触超出瓦片范围".into());
    }
    let mut reader = decoder.read_info().map_err(|_| UNREADABLE)?;
    let source = reader.info();
    if source.interlaced || source.animation_control.is_some() || source.trns.is_some()
        || source.bit_depth != BitDepth::Eight || !matches!(source.color_type, ColorType::Rgba | ColorType::Rgb)
    {
        return Err("笔触需要单帧 8 位 RGB 或 RGBA 贴图".into());
    }
    let (w, h, rgb) = (source.width as usize, source.height, source.color_type == ColorType::Rgb);
    let mut info = Info::with_size(side, side);
    info.color_type = ColorType::Rgba;
    info.bit_depth = BitDepth::Eight;
    info.srgb = source.srgb;
    info.source_gamma = source.source_gamma;
    info.source_chromaticities = source.source_chromaticities;
    info.icc_profile = source.icc_profile.clone();
    // The margins are entirely zero. Avoid filtering the same empty rows
    // thousands of times, and never allocate a second 8K page.
    encode_filtered_scanlines(info, output, Filter::NoFilter, |stream| {
        let mut row = vec![0; width * 4];
        for _ in 0..top { stream.write_all(&row)?; }
        let start = left as usize * 4;
        let range = start..start + w * 4;
        for _ in 0..h {
            let decoded = reader.next_row().map_err(|_| io::Error::from(io::ErrorKind::InvalidData))?
                .ok_or(io::ErrorKind::UnexpectedEof)?;
            let target = &mut row[range.clone()];
            if rgb {
                for (out, src) in target.chunks_exact_mut(4).zip(decoded.data().chunks_exact(3)) {
                    out.copy_from_slice(&[src[0], src[1], src[2], 255]);
                }
            } else {
                target.copy_from_slice(decoded.data());
            }
            stream.write_all(&row)?;
        }
        reader.finish().map_err(|_| io::Error::from(io::ErrorKind::InvalidData))?;
        row[range].fill(0);
        for _ in top + h..side { stream.write_all(&row)?; }
        Ok(())
    })?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Cursor;

    fn patch(color: ColorType, pixels: &[u8]) -> Vec<u8> {
        let mut bytes = Vec::new();
        let mut encoder = png::Encoder::new(&mut bytes, 1, 2);
        encoder.set_color(color);
        encoder.set_depth(BitDepth::Eight);
        encoder.write_header().unwrap().write_image_data(pixels).unwrap();
        bytes
    }

    #[test]
    fn straight_alpha_and_exact_edges_survive_expansion() {
        for (color, data, x, y, alpha) in [
            (ColorType::Rgba, &[1, 2, 3, 0, 4, 5, 6, 29][..], 2, 1, [0, 29]),
            (ColorType::Rgb, &[1, 2, 3, 4, 5, 6][..], 0, 0, [255, 255]),
        ] {
            let mut output = Vec::new();
            expand(Cursor::new(patch(color, data)), &mut output, [3, x, y]).unwrap();
            let mut png = png::Decoder::new(Cursor::new(output)).read_info().unwrap();
            let mut pixels = [0; 36];
            png.next_frame(&mut pixels).unwrap();
            let mut expected = [0; 36];
            let offset = (y * 3 + x) as usize * 4;
            expected[offset..offset + 4].copy_from_slice(&[1, 2, 3, alpha[0]]);
            expected[offset + 12..offset + 16].copy_from_slice(&[4, 5, 6, alpha[1]]);
            assert_eq!(pixels, expected);
        }
    }

    #[test]
    fn invalid_patch_is_never_published() {
        let data = patch(ColorType::Rgba, &[0; 8]);
        for region in [[2, 0, 1], [3, u32::MAX, 0], [0; 3], [8193, 0, 0]] {
            assert!(expand(Cursor::new(&data), io::sink(), region).is_err());
        }
        let bad = |bytes: &[u8]| expand(Cursor::new(bytes), io::sink(), [8, 0, 0]).is_err();
        assert!(bad(&data[..data.len() - 15]));
        assert!(bad(&patch(ColorType::Grayscale, &[0; 2])));
    }
}
