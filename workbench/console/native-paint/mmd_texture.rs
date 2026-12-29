//! Convert staged MMD maps, including BMP sphere maps, with bounded row buffers.
use crate::{document_png::encode_scanlines, new_output::write_new, tga_image};
use image::{codecs::tga::TgaDecoder, DynamicImage, ImageDecoder, ImageFormat};
use std::fs::File;
use std::io::{BufReader, Read, Seek, SeekFrom, Write};
use std::path::Path;

type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;

pub fn convert_mmd_texture(source: &Path, destination: &Path, ext: &str) -> Result<()> {
    let mut input = File::open(source)?;
    let mut limits = image::Limits::default();
    limits.max_image_width = Some(8192);
    limits.max_image_height = Some(8192);
    limits.max_alloc = Some(512 * 1024 * 1024);
    write_new(destination, |out| {
        let image = match ext {
            "tga" => {
                let mut header = [0; 18];
                input.read_exact(&mut header)?;
                let (end, opaque) = tga_image::raster_end(&mut input)?;
                input.rewind()?;
                let common = matches!(
                    (header[2], header[16], header[17] & 15),
                    (2 | 10, 24, 0) | (2 | 10, 32, 0 | 8) | (3 | 11, 8, 0 | 8)
                );
                if common && header[1] == 0 && !(opaque && header[16] == 32) {
                    // Keep the image crate's fast PNG compressor for raw color
                    // boards. RLE maps benefit from encoding long repeated runs.
                    let compression = if header[2] == 2 {
                        png::DeflateCompression::FdeflateUltraFast
                    } else {
                        png::DeflateCompression::Level(3)
                    };
                    return tga_image::convert_raster(input, out, (end, opaque), compression);
                }
                // Keep the established MMD treatment of 5-bit RGB, palettes,
                // gray-alpha and ambiguous alpha bits. Never read the footer.
                let mut decoder = TgaDecoder::new(BufReader::new(input.take(end as u64)))?;
                limits.reserve(decoder.total_bytes())?;
                decoder.set_limits(limits)?;
                DynamicImage::from_decoder(decoder)?
            }
            "bmp" => {
                if stream_bmp(&mut input, &mut *out)? {
                    return Ok(());
                }
                input.rewind()?;
                let mut reader =
                    image::ImageReader::with_format(BufReader::new(input), ImageFormat::Bmp);
                reader.limits(limits);
                reader.decode()?
            }
            _ => return Err("无法识别贴图格式".into()),
        };
        Ok(image.write_to(out, ImageFormat::Png)?)
    })
}

// Only uncompressed BITMAPINFOHEADER BGR and BGRX. Delegate bitfields, RLE,
// palettes and other DIB layouts to image, including BMPs with real alpha.
fn stream_bmp(input: &mut (impl Read + Seek), out: impl Write) -> Result<bool> {
    let mut hdr = [0; 34];
    if input.read_exact(&mut hdr).is_err() {
        return Ok(false);
    }
    let word = |i: usize| u32::from_le_bytes(hdr[i..i + 4].try_into().unwrap());
    let depth = u16::from_le_bytes([hdr[28], hdr[29]]);
    if &hdr[..2] != b"BM"
        || word(14) != 40
        || hdr[26..28] != [1, 0]
        || !matches!(depth, 24 | 32)
        || word(30) != 0
    {
        return Ok(false);
    }
    let (offset, width, signed_height) = (u64::from(word(10)), word(18), word(22) as i32);
    let height = signed_height.unsigned_abs();
    let [w, h] = crate::glb_image::checked_size(width, height)?;
    let step = usize::from(depth / 8);
    let stride = (w * step).next_multiple_of(4);
    if offset < 54 || offset + (stride * h) as u64 > input.seek(SeekFrom::End(0))? {
        return Err("BMP 像素数据不完整".into());
    }
    let mut info = png::Info::with_size(width, height);
    info.color_type = png::ColorType::Rgb;
    input.seek(SeekFrom::Start(offset))?;
    encode_scanlines(info, out, |writer| {
        // Read bottom-up boards in contiguous bands to limit backwards seeks.
        let rows = if signed_height > 0 { h.min(16) } else { 1 };
        let mut band = vec![0; stride * rows];
        let mut rgb = vec![0; w * 3];
        for y in 0..h {
            let index = if signed_height > 0 {
                (h - 1 - y) % rows
            } else {
                0
            };
            if y == 0 || index + 1 == rows {
                if signed_height > 0 {
                    input.seek(SeekFrom::Start(
                        offset + ((h - 1 - y - index) * stride) as u64,
                    ))?;
                }
                input.read_exact(&mut band[..(index + 1) * stride])?;
            }
            let row = &mut band[index * stride..(index + 1) * stride];
            if step == 3 {
                for p in row[..w * 3].chunks_exact_mut(3) {
                    p.swap(0, 2);
                }
                writer.write_all(&row[..w * 3])?;
            } else {
                // BI_RGB reserves the fourth byte. It is not opacity.
                for (p, &[b, g, r, _]) in rgb.chunks_exact_mut(3).zip(row.as_chunks::<4>().0) {
                    p.copy_from_slice(&[r, g, b]);
                }
                writer.write_all(&rgb)?;
            }
        }
        Ok(())
    })?;
    Ok(true)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Cursor;

    #[test]
    fn mmd_tga_preserves_packed_rgb_and_rejects_truncated_frames_with_footers() -> Result<()> {
        let dir = std::env::temp_dir().join(format!("arachne-tga-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir(&dir)?;
        let input = dir.join("map.tga");
        let output = dir.join("map.png");
        for (bits, pixel) in [(16, &[0xab, 0x88][..]), (32, &[2, 5, 13, 91][..])] {
            let mut data = vec![0, 0, 2, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 0, 1, 0, bits, 32];
            data.extend(pixel);
            data.extend_from_slice(&[0; 8]);
            data.extend_from_slice(b"TRUEVISION-XFILE.\0");
            let expected = image::load_from_memory_with_format(&data, ImageFormat::Tga)?;
            data[12] = 2;
            std::fs::write(&input, &data)?;
            assert!(convert_mmd_texture(&input, &output, "tga").is_err());
            assert!(!output.exists());
            data[12] = 1;
            std::fs::write(&input, &data)?;
            convert_mmd_texture(&input, &output, "tga")?;
            assert_eq!(image::open(&output)?, expected);
            std::fs::remove_file(&output)?;
        }
        std::fs::remove_dir_all(dir)?;
        Ok(())
    }

    #[test]
    fn bitmap_matches_image_with_padding_both_origins_and_reserved_bytes() -> Result<()> {
        for h in [-3i32, 3, 17, 32, 49] {
            for bpp in [24u16, 32] {
                let mut data = vec![0; 58];
                data[..2].copy_from_slice(b"BM");
                data[10] = 58;
                data[14] = 40;
                data[18] = 3;
                data[22..26].copy_from_slice(&h.to_le_bytes());
                data[26] = 1;
                data[28..30].copy_from_slice(&bpp.to_le_bytes());
                data.extend((0..12 * h.unsigned_abs()).map(|i| i as u8));
                let expected =
                    image::load_from_memory_with_format(&data, ImageFormat::Bmp)?.to_rgb8();
                let mut out = vec![];
                assert!(stream_bmp(&mut Cursor::new(&data), &mut out)?);
                assert_eq!(image::load_from_memory(&out)?.to_rgb8(), expected);
                data.pop();
                assert!(stream_bmp(&mut Cursor::new(&data), &mut vec![]).is_err());
                data[30] = 3;
                assert!(!stream_bmp(&mut Cursor::new(&data), &mut vec![])?);
            }
        }
        Ok(())
    }
}
