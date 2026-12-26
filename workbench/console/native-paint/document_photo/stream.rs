//! Preserve source precision when importing a document, an ordinary PNG
//! layer or a render. Only Adam7 and EXIF reordering require a frame buffer.
use super::*;
use crate::document_png::{document_png_info, working_png_tags, RasterReader};
use png::BitDepth;

pub(crate) fn write(
    reader: &mut RasterReader,
    path: &Path,
    orientation: u8,
    working: &str,
    convert_from: Option<&[u8]>,
) -> Result<()> {
    let source = [reader.info().width as usize, reader.info().height as usize];
    crate::glb_image::checked_size(source[0] as u32, source[1] as u32)?;
    let [width, height] = if (5..=8).contains(&orientation) {
        [source[1], source[0]]
    } else {
        source
    };
    let (input, depth) = reader.output_color_type();
    if (convert_from.is_some() && depth != BitDepth::Sixteen)
        || (reader.info().trns.is_some()
            && !matches!(input, ColorType::Rgba | ColorType::GrayscaleAlpha))
    {
        return Err("PNG 数据须先展开透明色并保留原始位深".into());
    }
    let (color, converter) = if let Some(profile) = convert_from {
        let (color, cms) = crate::icc_pixels::png16_transform(profile, working, input)?;
        (color, Some(cms))
    } else {
        (input, None)
    };
    // The 8-bit render preview uses the original ICC payload so its content
    // address does not change. Wider PNGs use the standard working-space tags.
    let (tag, profile) = if depth == BitDepth::Eight && working != "linear" {
        (0, profile_bytes(working)?)
    } else if depth == BitDepth::Eight {
        (0, &[][..])
    } else {
        working_png_tags(working)
    };
    let mut info = document_png_info(width as u32, height as u32, color, tag, profile);
    info.bit_depth = depth;
    let step = input.samples() * if depth == BitDepth::Sixteen { 2 } else { 1 };
    let mut converted = converter
        .as_ref()
        .map(|_| vec![0; width * color.samples() * 2]);
    let reorder = orientation != 1 || reader.info().interlaced;
    let dst = BufWriter::new(File::create_new(path)?);
    encode_scanlines(info, dst, |stream| {
        let mut write = |row: &[u8]| {
            if let (Some(cms), Some(buffer)) = (&converter, &mut converted) {
                cms.transform_pixels(row, buffer);
                stream.write_all(buffer)
            } else {
                stream.write_all(row)
            }
        };
        if reorder {
            let mut frame = Vec::new();
            let size = source[0] * source[1] * step;
            frame
                .try_reserve_exact(size)
                .map_err(std::io::Error::other)?;
            frame.resize(size, 0);
            reader
                .next_frame(&mut frame)
                .map_err(std::io::Error::other)?;
            let mut row = vec![0; width * step];
            for y in 0..height {
                for (x, pixel) in row.chunks_exact_mut(step).enumerate() {
                    let [sx, sy] = source_coordinates(orientation, source, x, y);
                    let i = (sy * source[0] + sx) * step;
                    pixel.copy_from_slice(&frame[i..i + step]);
                }
                write(&row)?;
            }
        } else {
            for _ in 0..height {
                let row = reader
                    .next_row()
                    .map_err(std::io::Error::other)?
                    .ok_or_else(|| std::io::Error::other("PNG 数据不完整"))?;
                write(row.data())?;
            }
            if reader.next_row().map_err(std::io::Error::other)?.is_some() {
                return Err(std::io::Error::other("PNG 帧数无效"));
            }
        }
        Ok(())
    })?;
    reader.finish()?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::document_png::open_raster;
    use png::Encoder;

    struct Scratch(PathBuf);
    impl Drop for Scratch {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn transparent_key_uses_both_bytes_and_orientation_is_lossless() -> Result<()> {
        let tmp = Scratch(
            std::env::temp_dir().join(format!("arachne-wide-png-{}", uuid::Uuid::new_v4())),
        );
        fs::create_dir(&tmp.0)?;
        let from = tmp.0.join("from.png");
        let to = tmp.0.join("to.png");
        let mut encoder = Encoder::new(File::create_new(&from)?, 2, 1);
        encoder.set_color(ColorType::Grayscale);
        encoder.set_depth(BitDepth::Sixteen);
        encoder.set_trns(vec![0x77, 0x55]);
        let mut image = encoder.write_header()?;
        image.write_image_data(&[0x77, 0x55, 0x77, 0x56])?;
        image.finish()?;
        let mut reader = open_png_with_alpha(BufReader::new(File::open(&from)?), true)?;
        write(&mut reader, &to, 6, "gray-g22", None)?;
        let mut output = open_raster(to)?;
        assert_eq!(output.info().size(), (1, 2));
        assert_eq!(
            output.output_color_type(),
            (ColorType::GrayscaleAlpha, BitDepth::Sixteen)
        );
        assert_eq!(output.next_row()?.unwrap().data(), [0x77, 0x55, 0, 0]);
        assert_eq!(output.next_row()?.unwrap().data(), [0x77, 0x56, 255, 255]);
        let mut damaged = fs::read(&from)?;
        *damaged.last_mut().unwrap() ^= 1;
        fs::write(&from, damaged)?;
        let mut reader = open_png_with_alpha(BufReader::new(File::open(&from)?), true)?;
        assert!(write(&mut reader, &tmp.0.join("broken.png"), 1, "gray-g22", None).is_err());
        Ok(())
    }
}
