//! Read registered PNG artwork in the channel layout consumed by a material.

use crate::bicubic_resize::{bilinear_thumbnail, can_half, fit_square, half_row, half_rows, premultiply};
use crate::document_png::{luma_byte, open_png, read_png_pixels, read_png_rgba};
use crate::icc::{png_cicp_space, profile_bytes};
use crate::icc_pixels::convert_rgba_in_place;
use std::io::{BufRead, Seek};

type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;

fn source_profile<'a>(info: &'a png::Info<'_>, space: &str) -> Result<Option<&'a [u8]>> {
    match space {
        "" => Ok(None),
        "auto" => {
            let embedded = info
                .icc_profile
                .as_deref()
                .filter(|profile| !profile.is_empty());
            if let Some(tag) = info.coding_independent_code_points {
                let codes = [
                    tag.color_primaries,
                    tag.transfer_function,
                    tag.matrix_coefficients,
                    u8::from(tag.is_video_full_range_image),
                ];
                if let Some(named) =
                    png_cicp_space(codes, embedded.is_some() || info.srgb.is_some())?
                {
                    return Ok(Some(profile_bytes(named)?));
                }
            }
            let linear = info
                .gama_chunk
                .is_some_and(|gamma| gamma.into_scaled() == 100_000);
            if embedded.is_none() && linear && info.srgb.is_none() {
                return Ok(Some(profile_bytes("linear-srgb")?));
            }
            Ok(embedded)
        }
        named => Ok(Some(profile_bytes(named)?)),
    }
}

// Source masks are stored top to bottom. The atlas is bottom to top and samples
// step/2 in each cell, so the first retained PNG row is step/2 - 1.
fn atlas_samples(png: &mut png::Reader<impl BufRead + Seek>, side: usize) -> Result<Vec<u8>> {
    use crate::glb_surface_cache::ATLAS;
    let step = ATLAS / side;
    let mut pixels = vec![0; side * side];
    for y in (0..ATLAS).rev() {
        let row = png.next_row()?.ok_or("PNG 像素行不完整")?;
        if y % step != step / 2 {
            continue;
        }
        let bytes = row.data();
        if bytes.len() != ATLAS {
            return Err("PNG 像素行宽度无效".into());
        }
        let start = y / step * side;
        for (dst, cell) in pixels[start..start + side]
            .iter_mut()
            .zip(bytes.chunks_exact(step))
        {
            *dst = cell[step / 2];
        }
    }
    png.finish()?;
    Ok(pixels)
}

pub(crate) fn read_atlas_mask(
    reader: impl BufRead + Seek,
    side: usize,
) -> Result<([usize; 2], Vec<u8>, bool)> {
    let mut png = open_png(reader)?;
    let info = png.info();
    if crate::material_resolution::proxy(side)
        && !info.interlaced
        && [info.width as usize, info.height as usize] == [crate::glb_surface_cache::ATLAS; 2]
        && png.output_color_type() == (png::ColorType::Grayscale, png::BitDepth::Eight)
    {
        return Ok(([side; 2], atlas_samples(&mut png, side)?, true));
    }
    let (size, pixels) = read_open_material(png, 1, 2048, "")?;
    Ok((size, pixels, false))
}

pub(crate) fn read_material(
    reader: impl BufRead + Seek,
    channels: u8,
    edge: usize,
    space: &str,
) -> Result<([usize; 2], Vec<u8>)> {
    read_open_material(open_png(reader)?, channels, edge, space)
}

pub(crate) fn read_graph_image(
    reader: impl BufRead + Seek,
    space: &str,
    preview: bool,
) -> Result<([usize; 2], Vec<u8>)> {
    let png = open_png(reader)?;
    // EXPAND turns tRNS into an alpha channel. Preserve it and all textures
    // requiring color conversion through the normal RGBA path.
    let channels = if space.is_empty() && !png.info().interlaced {
        match png.output_color_type() {
            (png::ColorType::Grayscale, png::BitDepth::Eight) => 1,
            // Two 4K RGB images fit the preview budget. Full bakes
            // can instead share a single RGBA decode with a decal.
            (png::ColorType::Rgb, png::BitDepth::Eight) if preview => 3,
            _ => 4,
        }
    } else {
        4
    };
    read_open_material(png, channels, 0, space)
}

fn read_open_material(
    mut png: png::Reader<impl BufRead + Seek>,
    channels: u8,
    edge: usize,
    space: &str,
) -> Result<([usize; 2], Vec<u8>)> {
    let info = png.info();
    let size = crate::glb_image::checked_size(info.width, info.height)?;
    let target = if edge == 0 {
        size
    } else {
        fit_square(size, edge)
    };
    let srgb = profile_bytes("srgb")?;
    let profile = source_profile(info, space)?
        .filter(|source| *source != srgb)
        .map(ToOwned::to_owned);
    if profile.is_none() && !info.interlaced {
        let format = png.output_color_type();
        // The decoder already expands palettes and tRNS. Only use its packed
        // rows when no channel conversion or resampling is needed.
        if size == target && format.1 == png::BitDepth::Eight && matches!(
            (channels, format.0),
            (1, png::ColorType::Grayscale) | (3, png::ColorType::Rgb) | (4, png::ColorType::Rgba)
        ) {
            let mut pixels = vec![0; size[0] * size[1] * usize::from(channels)];
            png.next_frame(&mut pixels)?;
            png.finish()?;
            return Ok((target, pixels));
        }
        if can_half(size, target) && format.1 == png::BitDepth::Eight {
            match (channels, format.0) {
                (1, png::ColorType::Grayscale) => return Ok((target, half_png::<1>(&mut png, target)?)),
                (3, png::ColorType::Rgb) => return Ok((target, half_png::<3>(&mut png, target)?)),
                (4, png::ColorType::Rgba) => return Ok((target, half_png::<4>(&mut png, target)?)),
                _ => {}
            }
        }
    }
    let pixels = match channels {
        4 => {
            let mut pixels = read_png_rgba(&mut png, false)?;
            if let Some(profile) = profile {
                convert_rgba_in_place(&mut pixels, &profile, srgb)?;
            }
            bilinear_thumbnail(pixels, size, target).into_flattened()
        }
        3 if profile.is_none() => bilinear_thumbnail(
            read_png_pixels(&mut png, false, |[r, g, b, _]| [r, g, b])?,
            size,
            target,
        )
        .into_flattened(),
        1 if profile.is_none() => bilinear_thumbnail(
            read_png_pixels(&mut png, false, |[r, g, b, _]| [luma_byte([r, g, b])])?,
            size,
            target,
        )
        .into_flattened(),
        _ => return Err("ICC 转换需要 8 位 RGBA 图像".into()),
    };
    Ok((target, pixels))
}

fn half_png<const N: usize>(
    png: &mut png::Reader<impl BufRead + Seek>,
    target: [usize; 2],
) -> Result<Vec<u8>> {
    let mut scratch = if N == 4 { vec![[0; N]; target[0] * 2] } else { Vec::new() };
    let pixels = half_rows(target, |_, dst: &mut [[u8; N]]| -> Result<()> {
        let row = png.next_row()?.ok_or("PNG 像素行不完整")?;
        if row.data().len() != 2 * target[0] * N {
            return Err("PNG 像素行宽度无效".into());
        }
        let src = row.data().as_chunks::<N>().0;
        if N == 4 {
            for (out, &pixel) in scratch.iter_mut().zip(src) {
                *out = premultiply(pixel);
            }
            half_row(&scratch, dst);
        } else {
            half_row(src, dst);
        }
        Ok(())
    })?;
    png.finish()?;
    Ok(pixels.into_flattened())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Cursor;

    fn check_half<const N: usize>(color: png::ColorType, shape: [usize; 2]) {
        use crate::bicubic_resize::{resize, unpremultiply, Kernel};
        let [w, h] = shape;
        let target = shape.map(|n| n / 2);
        let source: Vec<[u8; N]> = (0..w*h).map(|i| {
            std::array::from_fn(|k| (i * 73 + k * 59 + (i / w) * 17) as u8)
        }).collect();
        let mut encoded = Vec::new();
        {
            let mut encoder = png::Encoder::new(&mut encoded, w as u32, h as u32);
            encoder.set_color(color);
            encoder.write_header().unwrap().write_image_data(source.as_flattened()).unwrap();
        }
        let (full, unchanged) = read_material(Cursor::new(&encoded), N as u8, 0, "").unwrap();
        assert_eq!(full, shape);
        assert_eq!(unchanged, source.as_flattened());
        // Use the general fixed-point filter independently of the fast path.
        let mut expected = vec![[0; N]; target[0] * target[1]];
        resize(|y, row| {
            for (dst, &pixel) in row.iter_mut().zip(&source[y*w..]) {
                *dst = premultiply(pixel);
            }
        }, shape, target, [0., 0., w as f32, h as f32], Kernel::Bilinear,
            |index, pixel| expected[index] = unpremultiply(pixel));
        assert_eq!(bilinear_thumbnail(source, shape, target), expected);
        let edge = target[0].max(target[1]);
        let (size, actual) = read_material(Cursor::new(&encoded), N as u8, edge, "").unwrap();
        assert_eq!(size, target);
        assert_eq!(actual, expected.as_flattened());
        encoded.truncate(encoded.len() - 10);
        assert!(read_material(Cursor::new(&encoded), N as u8, edge, "").is_err());
        assert!(read_material(Cursor::new(&encoded), N as u8, 0, "").is_err());
    }

    #[test]
    fn graph_keeps_only_opaque_unconverted_sources_compact() {
        let gray = [0, 7, 31, 255];
        let rgb = [1, 1, 1, 5, 7, 9, 8, 12, 16, 255, 19, 254];
        for (color, pixels, key) in [
            (png::ColorType::Grayscale, gray.as_slice(), vec![0, 7]),
            (png::ColorType::Rgb, rgb.as_slice(), vec![0, 5, 0, 7, 0, 9]),
        ] {
            for transparent in [false, true] {
                let mut bytes = Vec::new();
                {
                    let mut encoder = png::Encoder::new(&mut bytes, 2, 2);
                    encoder.set_color(color);
                    encoder.set_depth(png::BitDepth::Eight);
                    if transparent {
                        encoder.set_trns(key.clone());
                    }
                    encoder.write_header().unwrap().write_image_data(pixels).unwrap();
                }
                let (size, preview) = read_graph_image(Cursor::new(&bytes), "", true).unwrap();
                let (_, bake) = read_graph_image(Cursor::new(&bytes), "", false).unwrap();
                let (_, rgba) = read_material(Cursor::new(&bytes), 4, 0, "").unwrap();
                assert_eq!(size, [2, 2]);
                if transparent {
                    assert_eq!(preview, rgba);
                    assert_eq!(preview[7], 0);
                } else {
                    assert_eq!(preview, pixels);
                }
                assert_eq!(bake, if color == png::ColorType::Rgb { rgba } else { preview });
                let converted = read_graph_image(Cursor::new(&bytes), "linear-srgb", true).unwrap();
                assert_eq!(converted, read_material(Cursor::new(&bytes), 4, 0, "linear-srgb").unwrap());
                bytes.truncate(bytes.len() - 10);
                assert!(read_graph_image(Cursor::new(&bytes), "", true).is_err());
            }
        }
    }

    #[test]
    fn half_size_rows_match_both_filter_orders_and_check_png_end() {
        for shape in [[4, 4], [258, 126], [128, 256], [128, 384]] {
            check_half::<1>(png::ColorType::Grayscale, shape);
            check_half::<3>(png::ColorType::Rgb, shape);
            check_half::<4>(png::ColorType::Rgba, shape);
        }
    }

    #[test]
    fn gray_mask_samples_match_general_filter_and_require_an_intact_png() {
        for shape in [
            [4, 4],
            [8, 6],
            [258, 126],
            [128, 256],
            [128, 384],
            [513, 512],
            [4096, 4096],
        ] {
            let [w, h] = shape;
            let pixels: Vec<u8> = (0..w * h)
                .map(|i| ((i * 73) ^ (i / 23) ^ (i / 167)) as u8)
                .collect();
            let mut encoded = Vec::new();
            {
                let mut encoder = png::Encoder::new(&mut encoded, w as u32, h as u32);
                encoder.set_color(png::ColorType::Grayscale);
                encoder.set_compression(png::Compression::Fast);
                encoder
                    .write_header()
                    .unwrap()
                    .write_image_data(&pixels)
                    .unwrap();
            }
            let edge = w.max(h) / 2;
            let target = fit_square(shape, edge);
            let (size, actual) = read_material(Cursor::new(&encoded), 1, edge, "").unwrap();
            assert_eq!(size, target);
            let expected = bilinear_thumbnail(pixels.iter().map(|&v| [v]).collect(), shape, target);
            assert!(actual == expected.as_flattened(), "mask {shape:?}");
            assert!(read_material(Cursor::new(&encoded), 1, 0, "").unwrap().1 == pixels);
            for side in [256, 512, 1024, 2048] {
                let (dims, samples, atlas) = read_atlas_mask(Cursor::new(&encoded), side).unwrap();
                assert_eq!(atlas, shape == [crate::glb_surface_cache::ATLAS; 2]);
                if atlas {
                    assert_eq!(dims, [side; 2]);
                    let step = w / side;
                    for (id, &value) in samples.iter().enumerate() {
                        let x = id % side * step + step / 2;
                        let y = h - 1 - (id / side * step + step / 2);
                        assert_eq!(value, pixels[y * w + x], "side={side}, texel={id}");
                    }
                } else {
                    assert_eq!(
                        (dims, samples),
                        read_material(Cursor::new(&encoded), 1, 2048, "").unwrap()
                    );
                }
            }
            encoded.truncate(encoded.len() - 10);
            assert!(read_atlas_mask(Cursor::new(&encoded), 256).is_err());
            assert!(read_material(Cursor::new(&encoded), 1, edge, "").is_err());
        }
    }
}
