//! Preserve source precision when importing a document, an ordinary PNG
//! layer or a render. Only Adam7 and EXIF reordering require a frame buffer.
use super::*;
use crate::document_png::{document_png_info, strips::Color, working_png_tags, RasterReader};
use png::BitDepth;

pub(crate) fn write(
    reader: &mut RasterReader,
    path: &Path,
    orientation: u8,
    working: &str,
    convert_from: Option<&[u8]>,
) -> Result<()> {
    encode(reader, path, orientation, working, convert_from, false)
}

pub(super) fn write_photo(
    reader: &mut RasterReader,
    path: &Path,
    orientation: u8,
    working: &str,
    convert_from: Option<&[u8]>,
) -> Result<()> {
    encode(reader, path, orientation, working, convert_from, true)
}

fn encode(
    reader: &mut RasterReader,
    path: &Path,
    orientation: u8,
    working: &str,
    convert_from: Option<&[u8]>,
    keep_photo_icc: bool,
) -> Result<()> {
    let source = [reader.info().width as usize, reader.info().height as usize];
    crate::glb_image::checked_size(source[0] as u32, source[1] as u32)?;
    let [width, height] = if (5..=8).contains(&orientation) {
        [source[1], source[0]]
    } else {
        source
    };
    let (input, depth) = reader.output_color_type();
    if !matches!(depth, BitDepth::Eight | BitDepth::Sixteen)
        || input == ColorType::Indexed
        || (reader.info().trns.is_some()
            && !matches!(input, ColorType::Rgba | ColorType::GrayscaleAlpha))
    {
        return Err("PNG 数据须先展开透明色并保留原始位深".into());
    }
    // Match write_working_png and legacy photo outputs. Both store straight
    // alpha even for an opaque 8-bit input. Raw 16-bit samples retain their shape.
    let narrow_gray = depth == BitDepth::Eight && crate::transfer::gray_space(working);
    let (color, mut converter) = if depth == BitDepth::Eight {
        let pair = if let Some(source) = convert_from {
            Some((source, profile_bytes(working)?))
        } else {
            None
        };
        let color = if narrow_gray {
            ColorType::GrayscaleAlpha
        } else {
            ColorType::Rgba
        };
        (color, Color::rgba8(input.samples(), width, pair)?)
    } else if let Some(profile) = convert_from {
        let (color, transform) = crate::icc_pixels::png16_transform(profile, working, input)?;
        (
            color,
            Color::Wide {
                transform,
                output: vec![0; width * color.samples() * 2],
            },
        )
    } else {
        (input, Color::Direct)
    };
    // Keep the original ICC payload for 8-bit photos and render previews so
    // the content address does not change. Layered files use working PNG tags.
    let (tag, profile) = if keep_photo_icc && depth == BitDepth::Eight {
        if working == "linear" {
            (0, &[][..])
        } else {
            (0, profile_bytes(working)?)
        }
    } else {
        working_png_tags(working)
    };
    let mut info = document_png_info(width as u32, height as u32, color, tag, profile);
    info.bit_depth = depth;
    let step = input.samples() * if depth == BitDepth::Sixteen { 2 } else { 1 };
    let mut gray = if narrow_gray {
        vec![[0; 2]; width]
    } else {
        Vec::new()
    };
    let reorder = orientation > 2 || reader.info().interlaced;
    let rows = |stream: &mut dyn Write| {
        let mut write = |row: &[u8]| {
            let bytes = converter.apply(row);
            if narrow_gray {
                for (out, p) in gray.iter_mut().zip(bytes.chunks_exact(4)) {
                    *out = [p[0], p[3]];
                }
                stream.write_all(gray.as_flattened())
            } else {
                stream.write_all(bytes)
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
            let mut mirror = (orientation == 2).then(|| vec![0; width * step]);
            for _ in 0..height {
                let row = reader
                    .next_row()
                    .map_err(std::io::Error::other)?
                    .ok_or_else(|| std::io::Error::other("PNG 数据不完整"))?;
                if let Some(mirror) = &mut mirror {
                    for (out, p) in mirror
                        .chunks_exact_mut(step)
                        .zip(row.data().rchunks_exact(step))
                    {
                        out.copy_from_slice(p);
                    }
                    write(mirror)?;
                } else {
                    write(row.data())?;
                }
            }
            if reader.next_row().map_err(std::io::Error::other)?.is_some() {
                return Err(std::io::Error::other("PNG 帧数无效"));
            }
        }
        reader.finish().map_err(std::io::Error::other)
    };
    write_new(path, |dst| Ok(encode_scanlines(info, dst, rows)?))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::document_png::{open_png_with_alpha, open_raster};
    use png::Encoder;

    struct Scratch(PathBuf);
    impl Drop for Scratch {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn byte_layers_match_full_rgba_profile_conversion_and_orientation() -> Result<()> {
        use crate::document_png::encode_working_png;
        use crate::icc_pixels::convert_rgba_in_place;
        let tmp = Scratch(
            std::env::temp_dir().join(format!("arachne-byte-png-{}", uuid::Uuid::new_v4())),
        );
        fs::create_dir(&tmp.0)?;
        let from = tmp.0.join("from.png");
        let to = tmp.0.join("to.png");
        let (w, h) = (4111, 3);
        for (kind, source) in [
            (ColorType::Grayscale, "gray-g22"),
            (ColorType::GrayscaleAlpha, "gray-linear"),
            (ColorType::Rgb, "srgb"),
            (ColorType::Rgba, "display-p3"),
        ] {
            let mut png = Encoder::new(File::create(&from)?, w, h);
            png.set_color(kind);
            let pixels = (0..kind.samples() * (w * h) as usize)
                .map(|n| (n * 43 + n / 97) as u8)
                .collect::<Vec<_>>();
            png.write_header()?.write_image_data(&pixels)?;
            let raw = read_png_rgba(&mut open_raster(&from)?, false)?;
            let source = profile_bytes(source)?;
            for space in ["gray-g22", "display-p3", "srgb"] {
                let dest = profile_bytes(space)?;
                let mut converted = raw.clone();
                convert_rgba_in_place(&mut converted, source, dest)?;
                for orientation in [1, 2, 6] {
                    let size = if orientation == 6 { [h, w] } else { [w, h] };
                    let expected = encode_working_png(size, space, space, |write| {
                        let mut row = vec![[0; 4]; size[0] as usize];
                        for y in 0..size[1] as usize {
                            for (x, pixel) in row.iter_mut().enumerate() {
                                let [sx, sy] =
                                    source_coordinates(orientation, [w as usize, h as usize], x, y);
                                *pixel = converted[sy * w as usize + sx];
                            }
                            write(&mut row)?;
                        }
                        Ok(())
                    })
                    .map_err(|_| "编码参考图失败")?;
                    let mut reader = open_photo_png(BufReader::new(File::open(&from)?), true)?;
                    write(
                        &mut reader,
                        &to,
                        orientation,
                        space,
                        (source != dest).then_some(source),
                    )?;
                    assert!(
                        fs::read(&to)? == expected,
                        "{kind:?} -> {space}, orientation {orientation}"
                    );
                    fs::remove_file(&to)?;
                }
            }
        }
        Ok(())
    }

    #[test]
    fn incomplete_open_can_retry_at_the_same_path_with_an_uppercase_suffix() -> Result<()> {
        let tmp = Scratch(std::env::temp_dir().join(format!("arachne-open-{}", uuid::Uuid::new_v4())));
        fs::create_dir(&tmp.0)?;
        let source = tmp.0.join("input");
        let path = tmp.0.join("image.png");
        let manifest = tmp.0.join("manifest.json");
        let mut bytes = Vec::new();
        let mut png = Encoder::new(&mut bytes, 1, 1);
        png.set_color(ColorType::Rgba);
        png.write_header()?.write_image_data(&[1, 2, 3, 4])?;
        let mut entry = serde_json::json!({
            "source":source, "name":"图片.PNG", "destination":path, "openWorkingSpace":"auto"
        });
        fs::write(&source, &bytes)?;
        fs::write(&manifest, serde_json::to_vec(&[&entry])?)?;
        assert!(normalize_document_photo(&manifest).is_err());
        assert!(!path.exists());
        for invalid in [&path, &source, &tmp.0] {
            entry["documentInfo"] = serde_json::json!(invalid);
            fs::write(&manifest, serde_json::to_vec(&[&entry])?)?;
            assert!(normalize_document_photo(&manifest).is_err());
            assert!(!path.exists());
            assert_eq!(fs::read(&source)?, bytes);
        }
        entry["documentInfo"] = serde_json::json!(tmp.0.join("metadata.json"));
        fs::write(&manifest, serde_json::to_vec(&[&entry])?)?;
        fs::write(&source, &bytes[..bytes.len() - 11])?;
        assert!(normalize_document_photo(&manifest).is_err());
        assert!(!path.exists());
        fs::write(&source, bytes)?;
        normalize_document_photo(&manifest)?;
        let (_, pixels) = crate::document_png::glb_png_rgba(&fs::read(path)?)?;
        assert_eq!(pixels, [[1, 2, 3, 4]]);
        Ok(())
    }

    #[test]
    fn damaged_source_gamma_must_not_silently_fall_back_to_srgb() -> Result<()> {
        let mut bytes = Vec::new();
        let mut png = Encoder::new(&mut bytes, 1, 1);
        png.set_color(ColorType::Rgb);
        png.set_source_gamma(png::ScaledFloat::from_scaled(100_000));
        png.write_header()?.write_image_data(&[1, 2, 3])?;
        let chunk = bytes.windows(4).position(|w| w == b"gAMA").unwrap();
        bytes[chunk + 8] ^= 1;
        assert!(open_photo_png(std::io::Cursor::new(bytes), true).is_err());
        Ok(())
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
        assert!(!tmp.0.join("broken.png").exists());
        Ok(())
    }
}
