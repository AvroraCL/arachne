//! TIFF sample ordering and color interpretation at the photo import boundary.

use crate::{glb_image::Image, tiff_chunks, tiff_color, tiff_legacy_gray, tiff_old_jpeg, tiff_palette, tiff_ycbcr};
use png::ColorType;
use rusty_tiff::{
    tags::{compression, photometric},
    Decoder, DecodingResult, Limits, SampleKind, Tag, TiffError,
};
use std::fmt;
use std::fs::File;
use std::io::{BufReader, Read, Seek};
use std::path::Path;

type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;
const UNREADABLE: &str = "无法读取贴图";

#[derive(Debug)]
pub struct LegacyTiff;

impl fmt::Display for LegacyTiff {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("此 TIFF 需要兼容解码")
    }
}

impl std::error::Error for LegacyTiff {}

pub(crate) struct TiffPhoto {
    pub image: Image,
    pub icc: Option<Vec<u8>>,
    pub orientation: Option<u8>,
    pub xmp: Option<Vec<u8>>,
    pub gray: bool,
    pub place_color: ColorType,
    // Some(false) is a Lab image with an explicit white point other than D50.
    pub lab_d50: Option<bool>,
}

fn read_error(error: TiffError) -> Box<dyn std::error::Error> {
    match error {
        TiffError::Unsupported(_) => LegacyTiff.into(),
        _ => UNREADABLE.into(),
    }
}

fn read_samples(
    decoder: &mut Decoder<impl Read + Seek>,
    path: &Path,
    info: &rusty_tiff::ImageInfo,
    limits: Limits,
    raw: bool,
) -> Result<DecodingResult> {
    if let Some(codec) = tiff_chunks::Codec::for_tag(info.compression) {
        let input = tiff_chunks::uncompressed_view(path, decoder, info, &limits, codec)
            .map_err(read_error)?;
        let mut decoder = Decoder::new(input).map_err(read_error)?.with_limits(limits);
        return if raw {
            decoder.read_image_raw()
        } else {
            decoder.read_image()
        }
        .map_err(read_error);
    }
    if raw {
        decoder.read_image_raw()
    } else {
        decoder.read_image()
    }
    .map_err(read_error)
}

pub(crate) fn decode(
    path: &Path,
    dimensions: impl FnOnce(u32, u32) -> Result<[usize; 2]>,
    open: bool,
) -> Result<TiffPhoto> {
    let reader = BufReader::new(File::open(path).map_err(|_| UNREADABLE)?);
    let mut limits = Limits::default();
    limits.max_fill_ratio = 0;
    let mut decoder = Decoder::new(reader)
        .map_err(read_error)?
        .with_limits(limits.clone());
    let width = decoder.get_tag_u32(Tag::ImageWidth).map_err(read_error)?;
    let height = decoder.get_tag_u32(Tag::ImageLength).map_err(read_error)?;
    let size = dimensions(width, height)?;
    if decoder.more_images() {
        return Err("请选择单帧贴图".into());
    }
    let ifd = decoder.current_ifd();
    if ifd.contains(Tag::PhotometricInterpretation)
        && ifd.contains(Tag::SamplesPerPixel)
        && decoder
            .get_tag_u32(Tag::PhotometricInterpretation)
            .map_err(read_error)?
            == u32::from(photometric::PALETTE)
        && decoder
            .get_tag_u32(Tag::SamplesPerPixel)
            .map_err(read_error)?
            == 2
    {
        let view = tiff_palette::indices_view(path, &decoder).map_err(read_error)?;
        let samples = Decoder::new(view)
            .map_err(read_error)?
            .with_limits(limits.clone());
        return decode_image(samples, path, size, limits, open, true);
    }
    decode_image(decoder, path, size, limits, open, false)
}

fn decode_image(
    mut decoder: Decoder<impl Read + Seek>,
    path: &Path,
    size: [usize; 2],
    limits: Limits,
    open: bool,
    indexed_alpha: bool,
) -> Result<TiffPhoto> {
    let icc = decoder.icc_profile().map_err(read_error)?;
    let orientation = if decoder.current_ifd().contains(Tag::Orientation) {
        u8::try_from(decoder.get_tag_u32(Tag::Orientation).map_err(read_error)?).ok()
    } else {
        None
    };
    let xmp = if orientation.is_none() {
        decoder.xmp().map_err(read_error)?
    } else {
        None
    };
    if decoder.current_ifd().contains(Tag::BitsPerSample)
        && decoder.get_tag_u16_vec(Tag::BitsPerSample).map_err(read_error)? == [12]
    {
        let gray = tiff_legacy_gray::read_gray12(path, &mut decoder, size, &limits).map_err(read_error)?;
        return Ok(TiffPhoto {
            image: Image::from_gray(size, gray),
            icc,
            orientation,
            xmp,
            gray: true,
            place_color: ColorType::Grayscale,
            lab_d50: None,
        });
    }
    let info = decoder.info().map_err(read_error)?;
    let count = usize::from(info.samples_per_pixel);
    let bits = info.bits_per_sample;
    if matches!(info.sample_kind, SampleKind::Float)
        || bits > 16
        || (info.sample_kind == SampleKind::Int && bits > 8)
    {
        return Err(if open {
            "此图像使用整数或浮点通道，请先导出为 8 位或 16 位图像"
        } else {
            "请先将整数或浮点 TIFF 转为 8 位或 16 位图像"
        }
        .into());
    }

    let extra = info.extra_samples.first().copied();
    let gray = !indexed_alpha
        && (matches!(
            info.photometric,
            photometric::WHITE_IS_ZERO | photometric::BLACK_IS_ZERO
        ) || (info.photometric == photometric::YCBCR && count == 1));
    let lab = info.photometric == photometric::CIELAB;
    let cmyk = info.photometric == photometric::SEPARATED;
    if info.compression == compression::OLD_JPEG {
        let input = std::fs::read(path).map_err(|_| UNREADABLE)?;
        let image = tiff_old_jpeg::decode(&input, &mut decoder, &info, size, &limits).map_err(read_error)?;
        return Ok(TiffPhoto {
            place_color: image.color_type(),
            image,
            icc,
            orientation,
            xmp,
            gray,
            lab_d50: None,
        });
    }
    let palette = indexed_alpha || info.photometric == photometric::PALETTE;
    let ycbcr = info.photometric == photometric::YCBCR
        && info.compression != compression::JPEG
        && info.sample_kind == SampleKind::Uint
        && bits == 8
        && count == 3;
    let subsampling = if ycbcr {
        let sampling = if decoder.current_ifd().contains(Tag::YCbCrSubSampling) {
            decoder
                .get_tag_u16_vec(Tag::YCbCrSubSampling)
                .map_err(read_error)?
        } else {
            vec![2, 2]
        };
        let [horizontal @ (1 | 2 | 4), vertical @ (1 | 2 | 4)] = sampling.as_slice() else {
            return Err(UNREADABLE.into());
        };
        [*horizontal, *vertical]
    } else {
        [1, 1]
    };
    let rgb = info.photometric == photometric::RGB
        || ycbcr
        || (info.photometric == photometric::YCBCR
            && info.compression == compression::JPEG
            && count == 3);
    // Pillow treats RGB with a missing ExtraSamples tag as unassociated alpha.
    let alpha = match (gray, rgb, palette, count, extra) {
        (true, _, _, 2, Some(2)) | (_, _, true, 2, Some(2)) => true,
        (_, true, _, 4..=6, Some(1 | 2 | 999)) | (_, true, _, 4, None) => true,
        _ => false,
    };
    let safe_layout = (gray && (count == 1 || count == 2 && matches!(extra, Some(0 | 2))))
        || (rgb && matches!(count, 3..=6) && (count == 3 || alpha || extra == Some(0)))
        || (palette
            && bits <= 8
            && (count == 1 || bits == 8 && count == 2 && matches!(extra, Some(0 | 2))))
        || (lab && bits == 8 && count == 3)
        || (cmyk && matches!(count, 4..=6) && (count == 4 || extra == Some(0)));
    if !safe_layout || (bits < 8 && (count != 1 || !(gray || palette))) {
        return Err(LegacyTiff.into());
    }

    let lab_d50 = if lab {
        let d50 = if decoder.current_ifd().contains(Tag::WhitePoint) {
            let white = decoder
                .get_tag_f64_vec(Tag::WhitePoint)
                .map_err(read_error)?;
            matches!(white.as_slice(), [x, y] if (x - 0.3457).abs() <= 0.001 && (y - 0.3585).abs() <= 0.001)
        } else {
            true
        };
        Some(d50)
    } else {
        None
    };
    let place_color = if alpha {
        ColorType::Rgba
    } else if gray && bits != 1 {
        ColorType::Grayscale
    } else {
        ColorType::Rgb
    };

    let image = if palette {
        let table = decoder.get_tag_u16_vec(Tag::ColorMap).map_err(read_error)?;
        let entries = 1usize << bits;
        if table.len() != 3 * entries {
            return Err(UNREADABLE.into());
        }
        let DecodingResult::U8(indices) = read_samples(&mut decoder, path, &info, limits, true)?
        else {
            return Err(LegacyTiff.into());
        };
        let color = |index: u8, coverage| {
            let i = usize::from(index);
            [
                (table[i] >> 8) as u8,
                (table[entries + i] >> 8) as u8,
                (table[2 * entries + i] >> 8) as u8,
                coverage,
            ]
        };
        let data = if bits < 8 {
            unpack(&indices, size, bits, |index| color(index, 255))?
        } else {
            if indices.len() != size[0] * size[1] * count {
                return Err(UNREADABLE.into());
            }
            indices
                .chunks_exact(count)
                .map(|sample| color(sample[0], if alpha { sample[1] } else { 255 }))
                .collect()
        };
        Image::from_rgba(size, data)
    } else {
        // The existing 16-bit grayscale importer reads stored samples even
        // for WhiteIsZero TIFF. Keep those values stable when reimporting.
        let decoded = if subsampling == [1, 1] {
            read_samples(
                &mut decoder,
                path,
                &info,
                limits,
                gray && bits == 16 || ycbcr,
            )?
        } else {
            DecodingResult::U8(
                tiff_ycbcr::read(path, &mut decoder, &info, &limits, subsampling)
                    .map_err(read_error)?,
            )
        };
        let mut data = match decoded {
            DecodingResult::U8(values) if bits < 8 => {
                let step = 255 / ((1u8 << bits) - 1);
                let data = unpack(&values, size, bits, |v| [v * step, v * step, v * step, 255])?;
                return Ok(TiffPhoto {
                    image: Image::from_rgba(size, data),
                    icc,
                    orientation,
                    xmp,
                    gray,
                    place_color,
                    lab_d50,
                });
            }
            DecodingResult::U8(values) => values,
            DecodingResult::I8(values) => values.into_iter().map(|v| v as u8).collect(),
            DecodingResult::U16(values) if gray => values
                .into_iter()
                .map(tiff_legacy_gray::quantize_gray16)
                .collect(),
            DecodingResult::U16(values) => values.into_iter().map(|v| (v >> 8) as u8).collect(),
            _ => return Err(LegacyTiff.into()),
        };
        if data.len() != size[0] * size[1] * count {
            return Err(UNREADABLE.into());
        }
        if ycbcr {
            tiff_color::ycbcr_to_rgb(
                &mut data,
                &mut decoder,
                subsampling == [1, 1] && info.compression == compression::NONE,
            )
            .map_err(read_error)?;
        }
        if cmyk {
            let inks = if count == 4 {
                data
            } else {
                data.chunks_exact(count)
                    .flat_map(|sample| sample[..4].iter().copied())
                    .collect()
            };
            Image::from_cmyk(size, inks)
        } else if lab {
            let mut data = data;
            // CIELab TIFF stores signed a/b; the Little CMS byte formatter
            // takes the same components biased by 128.
            for sample in data.chunks_exact_mut(3) {
                sample[1] ^= 0x80;
                sample[2] ^= 0x80;
            }
            Image::from_rgb(size, data)
        } else if rgb && count == 3 {
            Image::from_rgb(size, data)
        } else if rgb && count == 4 && alpha && extra != Some(1) {
            Image::from_rgba_bytes(size, data)
        } else {
            let pixels = data
                .chunks_exact(count)
                .map(|p| {
                    let a = if alpha {
                        p[if gray { 1 } else { 3 }]
                    } else {
                        255
                    };
                    if gray {
                        return [p[0], p[0], p[0], a];
                    }
                    let channel = |v| {
                        if matches!(extra, Some(1)) && a != 0 && a != 255 {
                            (u16::from(v) * 255 / u16::from(a)).min(255) as u8
                        } else {
                            v
                        }
                    };
                    [channel(p[0]), channel(p[1]), channel(p[2]), a]
                })
                .collect();
            Image::from_rgba(size, pixels)
        }
    };
    Ok(TiffPhoto {
        image,
        icc,
        orientation,
        xmp,
        gray,
        place_color,
        lab_d50,
    })
}

fn unpack(
    data: &[u8],
    [width, height]: [usize; 2],
    bits: u16,
    mut pixel: impl FnMut(u8) -> [u8; 4],
) -> Result<Vec<[u8; 4]>> {
    let bits = usize::from(bits);
    let stride = (width * bits).div_ceil(8);
    if data.len() != height * stride {
        return Err(UNREADABLE.into());
    }
    let mask = (1u8 << bits) - 1;
    let mut result = Vec::with_capacity(width * height);
    for row in data.chunks_exact(stride) {
        for x in 0..width {
            let bit = x * bits;
            result.push(pixel((row[bit / 8] >> (8 - bits - bit % 8)) & mask));
        }
    }
    Ok(result)
}
