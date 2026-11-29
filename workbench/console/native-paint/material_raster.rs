//! Read registered PNG artwork in the channel layout consumed by a material.

use crate::bicubic_resize::{bilinear_thumbnail, fit_square};
use crate::document_png::{encode_scanlines, luma_byte, open_png, read_png_pixels, read_png_rgba};
use crate::icc::{png_cicp_space, profile_bytes};
use crate::icc_pixels::convert_rgba_in_place;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::BTreeMap;
use std::fs::{self, File, OpenOptions};
use std::io::{self, BufRead, BufReader, BufWriter, Seek};
use std::path::{Path, PathBuf};
use std::ptr::null_mut;
use std::slice::{from_raw_parts, from_raw_parts_mut};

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

fn read_material(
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

/// Decode a registered PNG. Return a packed byte buffer owned by Rust.
///
/// # Safety
/// Path and space address readable UTF-8 buffers with the given lengths.
/// Size is a writable pair. Error addresses error_capacity writable bytes.
/// Release a successful result with arachne_free_document_png_v1 and the
/// product of its width, height and channel count.
#[no_mangle]
pub unsafe extern "C" fn arachne_read_material_raster_v1(
    path: *const u8,
    path_len: usize,
    channels: u8,
    edge: usize,
    space: *const u8,
    space_len: usize,
    size: &mut [usize; 2],
    error: *mut u8,
    error_capacity: usize,
) -> *mut u8 {
    let result = || -> Result<_> {
        let filename = std::str::from_utf8(unsafe { from_raw_parts(path, path_len) })?;
        let space = std::str::from_utf8(unsafe { from_raw_parts(space, space_len) })?;
        read_material(BufReader::new(File::open(filename)?), channels, edge, space)
    };
    match result() {
        Ok((shape, bytes)) => {
            *size = shape;
            Box::into_raw(bytes.into_boxed_slice()).cast()
        }
        Err(reason) => {
            let message = format!("{reason}");
            let mut length = message.len().min(error_capacity.saturating_sub(1));
            while !message.is_char_boundary(length) {
                length -= 1;
            }
            let output = unsafe { from_raw_parts_mut(error, error_capacity) };
            if !output.is_empty() {
                output[..length].copy_from_slice(&message.as_bytes()[..length]);
                output[length] = 0;
            }
            null_mut()
        }
    }
}

#[derive(Deserialize)]
struct ProfiledInput {
    id: String,
    asset: String,
    file: PathBuf,
    space: String,
}

#[derive(Serialize)]
struct ProfiledImage {
    file: PathBuf,
    sha256: String,
}

fn digest(reader: &mut impl io::Read) -> io::Result<String> {
    let mut hash = Sha256::new();
    io::copy(reader, &mut hash)?;
    Ok(format!("{:x}", hash.finalize()))
}

/// Stage sRGB PNGs for the optional Blender graph consumer. Identical
/// assets interpreted in the same source space share one staged texture.
pub fn stage_material_profiles(config: &Path) -> Result<()> {
    let folder = config.parent().ok_or("材质颜色配置路径无效")?;
    let requests: Vec<ProfiledInput> =
        serde_json::from_reader(BufReader::new(File::open(config)?))?;
    let mut images = Vec::new();
    let mut keys = BTreeMap::new();
    let mut nodes = BTreeMap::new();
    for input in requests {
        let key = (input.asset, input.space);
        let index = if let Some(&index) = keys.get(&key) {
            index
        } else {
            let mut reader = BufReader::new(File::open(input.file)?);
            if digest(&mut reader)? != key.0 {
                return Err("材质图像源文件指纹变化".into());
            }
            reader.rewind()?;
            let ([width, height], pixels) = read_material(reader, 4, 0, &key.1)?;
            let index = images.len();
            let file = folder.join(format!("profiled-{index}.png"));
            let mut info = png::Info::with_size(width as u32, height as u32);
            info.color_type = png::ColorType::Rgba;
            let output = BufWriter::new(
                OpenOptions::new()
                    .write(true)
                    .create_new(true)
                    .open(&file)?,
            );
            encode_scanlines(info, output, |stream| stream.write_all(&pixels))?;
            let sha256 = digest(&mut BufReader::new(File::open(&file)?))?;
            images.push(ProfiledImage { file, sha256 });
            keys.insert(key, index);
            index
        };
        nodes.insert(input.id, index);
    }
    let report: BTreeMap<_, _> = nodes
        .into_iter()
        .map(|(id, index)| (id, &images[index]))
        .collect();
    fs::write(
        folder.join("profiled-images.json"),
        serde_json::to_vec(&report)?,
    )?;
    Ok(())
}
