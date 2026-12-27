//! Read registered PNG artwork in the channel layout consumed by a material.

use crate::bicubic_resize::{bilinear_thumbnail, fit_square};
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
    if channels == 1
        && profile.is_none()
        && !info.interlaced
        && png.output_color_type() == (png::ColorType::Grayscale, png::BitDepth::Eight)
    {
        if size == target {
            let mut pixels = vec![0; size[0] * size[1]];
            png.next_frame(&mut pixels)?;
            png.finish()?;
            return Ok((target, pixels));
        }
        // Match the generic resizer's horizontal-first pass order. Each
        // intermediate value is rounded to a byte, so order matters.
        if size == target.map(|n| n * 2)
            && target[0] >= 2
            && target[1] >= 2
            && target[1] <= 2 * target[0]
        {
            return Ok((target, half_gray(&mut png, target)?));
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

// At exactly 2:1 the bilinear weights are [1, 3, 3, 1] / 8. At the two
// boundaries the missing tap is removed and the other three sum to seven.
#[inline]
fn middle(a: u8, b: u8, c: u8, d: u8) -> u8 {
    ((a as u16 + 3 * (b as u16 + c as u16) + d as u16 + 4) >> 3) as u8
}

#[inline]
fn border(a: u8, b: u8, c: u8) -> u8 {
    ((3 * (a as u16 + b as u16) + c as u16 + 3) / 7) as u8
}

fn half_gray(
    png: &mut png::Reader<impl BufRead + Seek>,
    [width, height]: [usize; 2],
) -> Result<Vec<u8>> {
    let mut output = vec![0; width * height];
    let mut rows = vec![vec![0; width]; 4];
    let mut read = 0;
    for (y, dst) in output.chunks_exact_mut(width).enumerate() {
        while read < (2 * y + 3).min(2 * height) {
            let row = png.next_row()?.ok_or("PNG 像素行不完整")?;
            let src = row.data();
            if src.len() != 2 * width {
                return Err("PNG 像素行宽度无效".into());
            }
            let line = &mut rows[read % 4];
            let end = src.len();
            line[0] = border(src[0], src[1], src[2]);
            for (x, value) in line[1..width - 1].iter_mut().enumerate() {
                let i = 2 * x + 1;
                *value = middle(src[i], src[i + 1], src[i + 2], src[i + 3]);
            }
            line[width - 1] = border(src[end - 1], src[end - 2], src[end - 3]);
            read += 1;
        }
        let [a, b, c, d] = [3, 0, 1, 2].map(|i| &rows[(2 * y + i) % 4]);
        if y == 0 {
            for x in 0..width {
                dst[x] = border(b[x], c[x], d[x]);
            }
        } else if y + 1 == height {
            for x in 0..width {
                dst[x] = border(c[x], b[x], a[x]);
            }
        } else {
            for x in 0..width {
                dst[x] = middle(a[x], b[x], c[x], d[x]);
            }
        }
    }
    png.finish()?;
    Ok(output)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Cursor;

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
