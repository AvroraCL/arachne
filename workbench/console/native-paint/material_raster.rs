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

pub(crate) fn read_material(
    reader: impl BufRead + Seek,
    channels: u8,
    edge: usize,
    space: &str,
) -> Result<([usize; 2], Vec<u8>)> {
    let mut png = open_png(reader)?;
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
