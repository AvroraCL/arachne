//! Workspace ICC profiles and the native Little CMS boundary.

use lcms2::{ColorSpaceSignature, Intent, PixelFormat, Profile, Tag, TagSignature, Transform};

macro_rules! profiles {
    ($($space:literal => $file:literal),+ $(,)?) => {
        const PROFILES: &[(&str, &[u8])] = &[
            $(($space, include_bytes!(concat!("../public/color-profiles/", $file)))),+
        ];
    };
}

profiles! {
    "srgb" => "sRGB-v4.icc",
    "gray-g22" => "Gray-g22.icc",
    "gray-linear" => "Gray-linear.icc",
    "display-p3" => "DisplayP3-v4.icc",
    "adobe-rgb" => "AdobeCompat-v2.icc",
    "prophoto-rgb" => "ProPhoto-v4.icc",
    "eci-rgb-v2" => "eciRGB-v2.icc",
    "rec709-g24" => "Rec709-g24.icc",
    "linear-prophoto-rgb" => "ROMM-linear.icc",
    "rec709" => "Rec709-v4.icc",
    "rec2020" => "Rec2020-v4.icc",
    "rec2020-g24" => "Rec2020-g24-v4.icc",
    "dci-p3" => "DCI-P3-v4.icc",
    "linear-p3" => "P3-D65-linear.icc",
    "linear-rec2020" => "Rec2020-linear.icc",
    "linear-adobe-rgb" => "AdobeRGB-linear.icc",
    "acescg" => "ACEScg-linear.icc",
    "aces2065-1" => "ACES2065-1-linear.icc",
    "linear-srgb" => "scRGB-v2.icc",
}

pub(crate) const INVALID_ICC: &str = "图片的 ICC 配置无效或与通道类型不匹配";
pub(crate) type Transform8 = Transform<u8, u8>;

pub(crate) fn profile_bytes(space: &str) -> Result<&'static [u8], &'static str> {
    PROFILES
        .iter()
        .find(|&&(name, _)| name == space)
        .map(|&(_, bytes)| bytes)
        .ok_or("图片颜色空间无效")
}

/// Select a supported full-range RGB PNG cICP declaration. An unsupported
/// declaration may have an ICC or sRGB chunk as its compatibility profile.
pub(crate) fn png_cicp_space(
    [primaries, transfer, matrix, range]: [u8; 4], tagged: bool,
) -> Result<Option<&'static str>, &'static str> {
    let name = match (primaries, transfer, matrix, range) {
        (1, 13, 0, 1) => "srgb",
        (12, 13, 0, 1) => "display-p3",
        (1, 8, 0, 1) => "linear-srgb",
        (12, 8, 0, 1) => "linear-p3",
        (9, 8, 0, 1) => "linear-rec2020",
        (1, 1, 0, 1) => "rec709",
        (9, 14 | 15, 0, 1) => "rec2020",
        _ if tagged => return Ok(None),
        _ => return Err(match transfer {
            16 => "此 PNG 使用 HDR PQ，请先转为 SDR，或用数据模式读取原始通道",
            18 => "此 PNG 使用 HDR HLG，请先转为 SDR，或用数据模式读取原始通道",
            _ => "PNG cICP 颜色编码暂不支持，请指定对应的源配置或转为全范围 RGB",
        }),
    };
    Ok(Some(name))
}

pub(crate) fn profile(bytes: &[u8]) -> Result<Profile, &'static str> {
    // The C API returns this header field as a Rust enum. Reject unsupported
    // signatures before calling color_space() on an uploaded profile.
    if !matches!(
        bytes.get(16..20),
        Some(b"RGB " | b"GRAY" | b"CMYK" | b"Lab ")
    ) {
        return Err(INVALID_ICC);
    }
    Profile::new_icc(bytes).map_err(|_| INVALID_ICC)
}

pub(crate) fn transform(
    source: &Profile,
    source_format: PixelFormat,
    target: &Profile,
    target_format: PixelFormat,
) -> Result<Transform8, &'static str> {
    Transform::new(
        source,
        source_format,
        target,
        target_format,
        Intent::RelativeColorimetric,
    )
    .map_err(|_| INVALID_ICC)
}

fn colorants(profile: &Profile) -> Option<[f64; 9]> {
    use TagSignature::{BlueColorantTag, GreenColorantTag, RedColorantTag};
    let mut components = [0.; 9];
    for (tag, out) in [RedColorantTag, GreenColorantTag, BlueColorantTag]
        .into_iter()
        .zip(components.chunks_exact_mut(3))
    {
        let Tag::CIEXYZ(value) = profile.read_tag(tag) else {
            return None;
        };
        out.copy_from_slice(&[value.X, value.Y, value.Z]);
    }
    Some(components)
}

pub(crate) fn known_space(bytes: &[u8], source: &Profile) -> Option<&'static str> {
    PROFILES
        .iter()
        .find(|&&(_, candidate)| candidate == bytes)
        .map(|&(name, _)| name)
        .or_else(|| matching_rgb_space(source))
}

fn matching_rgb_space(source: &Profile) -> Option<&'static str> {
    if source.color_space() != ColorSpaceSignature::RgbData || !source.is_matrix_shaper() {
        return None;
    }
    let source_colorants = colorants(source)?;
    // Compare pure primaries and the neutral ramp with the candidate. The
    // subsequent conversion still uses the provided profile, including its TRC.
    let mut ramp = [[0u8; 4]; 4 * 256];
    for code in 0..=255 {
        for channel in 0..3 {
            ramp[channel * 256 + code][channel] = code as u8;
        }
        ramp[3 * 256 + code][..3].fill(code as u8);
    }
    let mut converted = [[0u8; 4]; 4 * 256];
    for &(name, bytes) in PROFILES {
        let target = profile(bytes).ok()?;
        let Some(target_colorants) = colorants(&target) else {
            continue;
        };
        if target_colorants
            .into_iter()
            .zip(source_colorants)
            .any(|(a, b)| (a - b).abs() > 0.0008)
        {
            continue;
        }
        let Ok(transform) = transform(source, PixelFormat::RGBA_8, &target, PixelFormat::RGBA_8)
        else {
            continue;
        };
        transform.transform_pixels(ramp.as_flattened(), converted.as_flattened_mut());
        if converted
            .iter()
            .zip(&ramp)
            .all(|(a, b)| (0..3).all(|channel| a[channel].abs_diff(b[channel]) <= 1))
        {
            return Some(name);
        }
    }
    None
}
