//! Open or place a photograph in an editable image document.

use crate::asset_png::{decode_upload, png_budget, stage_project_png, ASSET_LIMIT};
use crate::document_dimensions::{default_frame, GRID};
use crate::document_png::{encode_scanlines, open_png, read_png_rgba};
use crate::glb_image::{checked_size, Image, ImageMetadata};
use crate::icc::{known_space, profile, profile_bytes, transform, Transform8};
use crate::icc_upload::{output_mode, prepare_profile_upload, UPLOAD_LIMIT};
use crate::material_images::{image_orientation, platform_format_error, source_coordinates};
use crate::tiff_photo;
use lcms2::{ColorSpaceSignature, InfoType, Locale, PixelFormat};
use png::ColorType;
use serde::{Deserialize, Serialize};
use std::borrow::Cow;
use std::fs::{self, File, OpenOptions};
use std::io::{BufReader, BufWriter, Read};
use std::path::{Path, PathBuf};

type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;
const LAB_D50: &[u8] = include_bytes!("../public/color-profiles/Lab-D50.icc");
const UNREADABLE: &str = "无法读取贴图";
const OPEN_SIZE: &str = "绘制文档宽高须在 8192 像素以内，可先缩小图片或置入现有图像";
const BATCH_SIZE: &str = "转换后每张贴图须在 64 MiB 内，整批须在 128 MiB 内";
const UPLOAD_SIZE: &str = "图片大小须在 24 MiB 以内";

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Entry {
    name: String,
    source: PathBuf,
    destination: PathBuf,
    open_working_space: Option<String>,
    source_space: Option<String>,
    profile_file: Option<PathBuf>,
    document_info: Option<PathBuf>,
    working_space: Option<String>,
    render_frame: Option<[f64; 6]>,
    render_aspect: Option<[u32; 2]>,
    #[serde(default)]
    render_layout_only: bool,
    #[serde(default)]
    pixel_size: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct DocumentInfo {
    color_space: String,
    source_profile: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    bit_depth: Option<u8>,
}

enum Source {
    Decoded(Image),
    StreamedRender(Box<crate::document_png::RasterReader>),
}

struct Photo {
    source: Source,
    tags: ImageMetadata,
    gray: bool,
    place_color: ColorType,
    orientation: Option<u8>,
    lab_d50: Option<bool>,
    tiff: bool,
    srgb: bool,
    linear_gamma: bool,
    cicp: Option<[u8; 4]>,
}

fn photo_size(width: u32, height: u32, open: bool) -> Result<[usize; 2]> {
    if open && width.max(height) > 8192 {
        return Err(OPEN_SIZE.into());
    }
    checked_size(width, height)
}

fn photo_read_error(error: Box<dyn std::error::Error>) -> Box<dyn std::error::Error> {
    if error.to_string() == OPEN_SIZE {
        error
    } else {
        platform_format_error(error)
    }
}

impl Photo {
    fn read(entry: &Entry, placement: Placement) -> Result<Self> {
        let extension = Path::new(&entry.name).extension().and_then(|e| e.to_str());
        match extension {
            Some("png") => Self::read_png(entry, placement),
            Some("tif" | "tiff") => {
                let open = entry.open_working_space.is_some();
                let size =
                    |width, height| photo_size(width, height, open).map_err(photo_read_error);
                let decoded = tiff_photo::decode(&entry.source, size, open)?;
                Ok(Self {
                    source: Source::Decoded(decoded.image),
                    tags: ImageMetadata {
                        icc: decoded.icc,
                        exif: None,
                        xmp: decoded.xmp,
                    },
                    gray: decoded.gray,
                    place_color: decoded.place_color,
                    orientation: decoded.orientation,
                    lab_d50: decoded.lab_d50,
                    tiff: true,
                    srgb: false,
                    linear_gamma: false,
                    cicp: None,
                })
            }
            Some("jpeg" | "jpg" | "webp") => {
                let source = fs::read(&entry.source).map_err(|_| UNREADABLE)?;
                let size =
                    |width, height| photo_size(width, height, entry.open_working_space.is_some());
                let (image, tags) = match extension {
                    Some("webp") => Image::webp(&source, true, size),
                    _ => Image::jpeg(&source, true, size),
                }
                .map_err(photo_read_error)?;
                let color = image.color_type();
                Ok(Self {
                    source: Source::Decoded(image),
                    tags,
                    gray: color == ColorType::Grayscale,
                    place_color: color,
                    orientation: None,
                    lab_d50: None,
                    tiff: false,
                    srgb: false,
                    linear_gamma: false,
                    cicp: None,
                })
            }
            _ => Err(UNREADABLE.into()),
        }
    }

    fn read_png(entry: &Entry, placement: Placement) -> Result<Self> {
        let path = &entry.source;
        let mut reader = open_png(BufReader::new(File::open(path).map_err(|_| UNREADABLE)?))
            .map_err(|_| UNREADABLE)?;
        let info = reader.info();
        let size = photo_size(info.width, info.height, true).map_err(photo_read_error)?;
        if info
            .animation_control
            .is_some_and(|control| control.num_frames != 1 || info.frame_control.is_none())
        {
            return Err("请选择单帧贴图".into());
        }
        let gray = matches!(
            info.color_type,
            ColorType::Grayscale | ColorType::GrayscaleAlpha
        );
        let alpha = matches!(info.color_type, ColorType::GrayscaleAlpha | ColorType::Rgba)
            || info.trns.is_some();
        let srgb = info.srgb.is_some();
        let linear_gamma = info
            .gama_chunk
            .is_some_and(|gamma| gamma.into_scaled() == 100_000);
        let cicp = info.coding_independent_code_points.map(|codes| {
            [
                codes.color_primaries,
                codes.transfer_function,
                codes.matrix_coefficients,
                u8::from(codes.is_video_full_range_image),
            ]
        });
        let render = matches!(placement, Placement::Render);
        if render {
            let (w, h) = (info.width, info.height);
            if fs::metadata(path)?.len() > png_budget(w, h) {
                return Err("渲染图超过当前尺寸的 PNG 容量".into());
            }
            check_render_aspect(entry, w, h)?;
            if let Some(frame) = entry.render_frame {
                fit_render(frame, f64::from(w), f64::from(h))?;
            }
        }
        let wide = render && info.bit_depth == png::BitDepth::Sixteen;
        if wide && (info.trns.is_some() || info.interlaced) {
            return Err("暂不支持此 16 位渲染图的透明色或交错编码".into());
        }
        // Multilayer EXRs include an 8-bit RGBA preview even when the scene
        // is rendered in half or full float. Keep aligned previews streaming.
        let preview = render && info.bit_depth == png::BitDepth::Eight
            && info.color_type == ColorType::Rgba && !info.interlaced
            && info.trns.is_none() && info.exif_metadata.is_none()
            && entry.source_space.is_none() && entry.profile_file.is_none()
            && entry.open_working_space.is_some();
        let decoded = if wide || preview {
            None
        } else {
            Some(read_png_rgba(&mut reader, false).map_err(|_| UNREADABLE)?)
        };
        let info = reader.info();
        let tags = ImageMetadata {
            icc: info.icc_profile.as_deref().map(ToOwned::to_owned),
            exif: info.exif_metadata.as_deref().map(ToOwned::to_owned),
            xmp: None,
        };
        Ok(Self {
            source: match decoded {
                Some(pixels) => Source::Decoded(Image::from_rgba(size, pixels)),
                None => Source::StreamedRender(Box::new(reader)),
            },
            tags,
            gray,
            place_color: if alpha {
                ColorType::Rgba
            } else if gray {
                ColorType::Grayscale
            } else {
                ColorType::Rgb
            },
            orientation: None,
            lab_d50: None,
            tiff: false,
            srgb,
            linear_gamma,
            cicp,
        })
    }

    fn named_png_space(&self) -> Result<Option<&'static str>> {
        let Some(codes) = self.cicp else {
            return Ok(None);
        };
        Ok(crate::icc::png_cicp_space(
            codes,
            self.srgb || self.tags.icc.as_ref().is_some_and(|icc| !icc.is_empty()),
        )?)
    }

    fn is_cmyk(&self) -> bool {
        matches!(&self.source, Source::Decoded(image) if image.cmyk().is_some())
    }

    fn input_format(&self) -> PixelFormat {
        if self.is_cmyk() {
            PixelFormat::CMYK_8
        } else if self.lab_d50.is_some() {
            PixelFormat::Lab_8
        } else if self.gray {
            PixelFormat::GRAY_8
        } else {
            PixelFormat::RGBA_8
        }
    }

    fn write_in_space(
        &self,
        path: &Path,
        source: &[u8],
        working: &str,
        alpha: bool,
    ) -> Result<()> {
        let target = profile_bytes(working)?;
        let format = output_format(working);
        let input = self.input_format();
        let converter = if source == target && input == format {
            None
        } else {
            Some(transform(&profile(source)?, input, &profile(target)?, format)?)
        };
        let color = match (format == PixelFormat::GRAY_8, alpha) {
            (true, false) => ColorType::Grayscale,
            (true, true) => ColorType::GrayscaleAlpha,
            (false, false) => ColorType::Rgb,
            (false, true) => ColorType::Rgba,
        };
        self.write(path, Some(target), color, converter.as_ref())
    }

    fn write(
        &self,
        path: &Path,
        icc: Option<&[u8]>,
        color: ColorType,
        converter: Option<&Transform8>,
    ) -> Result<()> {
        let Source::Decoded(image) = &self.source else {
            return Err("16 位渲染图需按原始方向和位深置入".into());
        };
        let orientation = self
            .orientation
            .unwrap_or_else(|| image_orientation(&self.tags));
        let [width, height] = if (5..=8).contains(&orientation) {
            [image.size[1], image.size[0]]
        } else {
            image.size
        };
        let cmyk = image.cmyk();
        let mut info = png::Info::with_size(width as u32, height as u32);
        info.color_type = color;
        info.icc_profile = icc.map(Cow::Borrowed);
        let output = BufWriter::new(OpenOptions::new().write(true).create_new(true).open(path)?);
        let out_gray = matches!(color, ColorType::Grayscale | ColorType::GrayscaleAlpha);
        let input_step = self.input_format().bytes_per_pixel();
        let output_step = if out_gray { 1 } else { 4 };
        encode_scanlines(info, output, |stream| {
            let mut rgba = vec![[0u8; 4]; width];
            let mut input = vec![0u8; width * input_step];
            let mut converted = vec![0u8; width * output_step];
            let mut row = vec![0u8; width * color.samples()];
            for y in 0..height {
                for (x, pixel) in rgba.iter_mut().enumerate() {
                    let [sx, sy] = source_coordinates(orientation, image.size, x, y);
                    if let (Some(_), Some(cmyk)) = (converter, cmyk) {
                        let start = x * input_step;
                        input[start..start + input_step]
                            .copy_from_slice(&cmyk[sy * image.size[0] + sx]);
                        *pixel = [0, 0, 0, 255];
                    } else {
                        *pixel = image.pixel(sx, sy);
                        if converter.is_some() {
                            let start = x * input_step;
                            input[start..start + input_step].copy_from_slice(&pixel[..input_step]);
                        }
                    }
                }
                if let Some(converter) = converter {
                    converter.transform_pixels(&input, &mut converted);
                    for (pixel, output) in rgba.iter_mut().zip(converted.chunks_exact(output_step))
                    {
                        let colors = if out_gray { 1 } else { 3 };
                        pixel[..colors].copy_from_slice(&output[..colors]);
                    }
                }
                for (out, pixel) in row.chunks_exact_mut(color.samples()).zip(&rgba) {
                    if color == ColorType::GrayscaleAlpha {
                        out.copy_from_slice(&[pixel[0], pixel[3]]);
                    } else {
                        out.copy_from_slice(&pixel[..color.samples()]);
                    }
                }
                stream.write_all(&row)?;
            }
            Ok(())
        })?;
        Ok(())
    }
}

fn output_format(space: &str) -> PixelFormat {
    if matches!(space, "gray-g22" | "gray-linear") {
        PixelFormat::GRAY_8
    } else {
        PixelFormat::RGBA_8
    }
}

// Keep PNG big-endian 16-bit samples throughout the transform, including alpha.
fn render_transform(source: &[u8], working: &str, color: ColorType) -> Result<(ColorType, Transform8)> {
    use lcms2::{Flags, Intent, Transform};
    let alpha = matches!(color, ColorType::Rgba | ColorType::GrayscaleAlpha);
    let output = match (output_format(working) == PixelFormat::GRAY_8, alpha) {
        (true, true) => ColorType::GrayscaleAlpha,
        (true, false) => ColorType::Grayscale,
        (false, true) => ColorType::Rgba,
        (false, false) => ColorType::Rgb,
    };
    let format = |kind| match (kind, cfg!(target_endian = "little")) {
        (ColorType::Rgba, true) => PixelFormat::RGBA_16_SE,
        (ColorType::Rgba, false) => PixelFormat::RGBA_16,
        (ColorType::Rgb, true) => PixelFormat::RGB_16_SE,
        (ColorType::Rgb, false) => PixelFormat::RGB_16,
        (ColorType::GrayscaleAlpha, true) => PixelFormat::GRAYA_16_SE,
        (ColorType::GrayscaleAlpha, false) => PixelFormat::GRAYA_16,
        (_, true) => PixelFormat::GRAY_16_SE,
        (_, false) => PixelFormat::GRAY_16,
    };
    let transform = Transform::new_flags(
        &profile(source)?, format(color), &profile(profile_bytes(working)?)?, format(output),
        Intent::RelativeColorimetric, if alpha { Flags::COPY_ALPHA } else { Flags::default() },
    ).map_err(|_| "无法保留 16 位渲染图的颜色精度")?;
    Ok((output, transform))
}

fn open_photo(mut photo: Photo, entry: &Entry, working: &str, placement: Placement) -> Result<DocumentInfo> {
    let assigned = entry.source_space.is_some() || entry.profile_file.is_some();
    let named = if assigned || working == "linear" {
        None
    } else {
        photo.named_png_space()?
    };
    let mut embedded = if let Some(name) = entry.source_space.as_deref().or(named) {
        Some(Cow::Borrowed(profile_bytes(name)?))
    } else if let Some(file) = &entry.profile_file {
        let bytes = fs::read(file)?;
        output_mode(&bytes, bytes.len() as u64)?;
        Some(Cow::Owned(bytes))
    } else {
        photo
            .tags
            .icc
            .take()
            .filter(|icc| !icc.is_empty())
            .map(Cow::Owned)
    };
    if named.is_some() {
        photo.gray = false;
    }
    let cmyk = photo.is_cmyk();
    let device_color = cmyk || photo.lab_d50.is_some();
    let (source_space, description) = if let Some(embedded) = &embedded {
        let embedded_profile = profile(embedded)?;
        let expected = if cmyk {
            ColorSpaceSignature::CmykData
        } else if photo.lab_d50.is_some() {
            ColorSpaceSignature::LabData
        } else if photo.gray {
            ColorSpaceSignature::GrayData
        } else {
            ColorSpaceSignature::RgbData
        };
        if embedded_profile.color_space() != expected {
            let kind = if assigned {
                "指定的源"
            } else {
                "嵌入的"
            };
            return Err(format!("{kind} ICC 与图片通道不匹配").into());
        }
        let description = embedded_profile
            .info(InfoType::Description, Locale::new("en_US"))
            .unwrap_or_default();
        let prefix = if assigned {
            "指定 · "
        } else if named.is_some() {
            "PNG cICP · "
        } else {
            ""
        };
        let description: String = description.trim().chars().take(100).collect();
        let source_space = known_space(embedded, &embedded_profile).unwrap_or(if photo.gray {
            "gray-g22"
        } else {
            "prophoto-rgb"
        });
        (source_space, format!("{prefix}{description}"))
    } else if cmyk {
        return Err("CMYK 图片缺少印刷 ICC，请在源配置中指定此图片使用的印刷配置".into());
    } else if let Some(d50) = photo.lab_d50 {
        if !d50 {
            return Err("此 Lab 图片使用其他白点，请先嵌入 ICC".into());
        }
        embedded = Some(Cow::Borrowed(LAB_D50));
        ("prophoto-rgb", "Lab D50".to_string())
    } else {
        let pair = match (photo.gray, photo.linear_gamma && !photo.srgb) {
            (true, true) => ("gray-linear", "线性灰度"),
            (true, false) => ("gray-g22", "灰度 Gamma 2.2"),
            (false, true) => ("linear-srgb", "线性 RGB"),
            (false, false) => ("srgb", "sRGB"),
        };
        (pair.0, format!("无 ICC · {}", pair.1))
    };
    let color_space = if working == "auto" {
        source_space
    } else {
        working
    };
    // Preserve the original samples for aligned, unconverted PNG imports.
    // Re-encode only the pixels so unrelated source metadata stays private.
    let mut wide = false;
    let aligned = color_space == "linear"
        || (color_space == source_space
            && embedded.as_deref().is_none_or(|icc| profile_bytes(source_space).ok() == Some(icc)));
    let preserve = !assigned && image_orientation(&photo.tags) == 1;
    // Preserve the original conversion path for non-aligned 8-bit profiles.
    if let Source::StreamedRender(reader) = &mut photo.source {
        if !aligned && reader.info().bit_depth == png::BitDepth::Eight {
            let size = photo_size(reader.info().width, reader.info().height, true)?;
            let rgba = read_png_rgba(reader, false).map_err(|_| UNREADABLE)?;
            photo.source = Source::Decoded(Image::from_rgba(size, rgba));
        }
    }
    let mut streamed = false;
    let mut reader = match &mut photo.source {
        Source::StreamedRender(reader) if preserve => Some(reader.as_mut()),
        Source::StreamedRender(_) => return Err("16 位渲染图需按原始方向和位深置入".into()),
        Source::Decoded(_) => None,
    };
    let mut reopened;
    if matches!(placement, Placement::Project) && aligned && preserve
        && entry.name.to_ascii_lowercase().ends_with(".png")
    {
        reopened = open_png(BufReader::new(File::open(&entry.source)?))?;
        reader = Some(&mut reopened);
    }
    if let Some(png) = reader {
        let info = png.info();
        let narrow = matches!(placement, Placement::Render) && info.bit_depth == png::BitDepth::Eight;
        if (narrow || info.bit_depth == png::BitDepth::Sixteen) && info.trns.is_none() && !info.interlaced {
            let (color, converter) = if aligned {
                (info.color_type, None)
            } else {
                let source = embedded.as_deref().unwrap_or(profile_bytes(source_space)?);
                let (color, cms) = render_transform(source, color_space, info.color_type)?;
                (color, Some(cms))
            };
            let mut converted = if converter.is_some() {
                vec![0; info.width as usize * color.samples() * 2]
            } else {
                Vec::new()
            };
            // Keep the same ICC payload as Photo::write_in_space for 8-bit
            // renders so both pixel bytes and content addresses stay identical.
            let (tag, profile) = if narrow {
                (0, if color_space == "linear" { &[][..] } else { profile_bytes(color_space)? })
            } else {
                crate::document_png::working_png_tags(color_space)
            };
            let mut out = crate::document_png::document_png_info(
                info.width,
                info.height,
                color,
                tag,
                profile,
            );
            out.bit_depth = info.bit_depth;
            let height = info.height;
            let dst = BufWriter::new(File::create_new(&entry.destination)?);
            encode_scanlines(out, dst, |stream| {
                for _ in 0..height {
                    let row = png
                        .next_row()
                        .map_err(std::io::Error::other)?
                        .ok_or_else(|| std::io::Error::other("PNG 数据不完整"))?;
                    if let Some(cms) = &converter {
                        cms.transform_pixels(row.data(), &mut converted);
                        stream.write_all(&converted)?;
                    } else {
                        stream.write_all(row.data())?;
                    }
                }
                Ok(())
            })?;
            // Do not admit a truncated stream or skip CRC checks after the last row.
            if png.next_row()?.is_some() {
                return Err("渲染图帧数无效".into());
            }
            png.finish()?;
            streamed = true;
            wide = !narrow;
        }
    }
    if !streamed && color_space == "linear" {
        if device_color {
            return Err("CMYK 和 Lab 文件须选择颜色工作空间".into());
        }
        photo.write(&entry.destination, None, ColorType::Rgba, None)?;
    } else if !streamed {
        let source = embedded.as_deref().unwrap_or(profile_bytes(source_space)?);
        photo.write_in_space(&entry.destination, source, color_space, !device_color)?;
    }
    Ok(DocumentInfo {
        color_space: color_space.to_owned(),
        source_profile: description,
        bit_depth: wide.then_some(16),
    })
}

#[derive(Clone, Copy)]
enum Placement {
    // Standalone normalization keeps an embedded RGB/gray profile for later reuse.
    PreserveSource,
    // A newly placed document asset belongs to the requested composition space.
    Project,
    Render,
}

fn place_photo(mut photo: Photo, entry: &Entry, placement: Placement) -> Result<()> {
    let mut embedded = photo
        .tags
        .icc
        .take()
        .filter(|icc| !icc.is_empty())
        .map(Cow::Owned);
    let device_color = photo.is_cmyk() || photo.lab_d50.is_some();
    if embedded.is_none() {
        if let Some(d50) = photo.lab_d50 {
            if !d50 {
                return Err("此 Lab TIFF 指定了其他白点，请先嵌入对应的 ICC 配置".into());
            }
            embedded = Some(Cow::Borrowed(LAB_D50));
        } else if device_color && photo.tiff {
            return Err("CMYK TIFF 缺少 ICC 配置，请在原软件中嵌入印刷配置再置入".into());
        }
    }
    let working = entry.working_space.as_deref().unwrap_or("srgb");
    if let Some(source) = &embedded {
        if device_color {
            let space = if working == "linear" { "srgb" } else { working };
            return photo.write_in_space(&entry.destination, source, space, false);
        }
        if matches!(placement, Placement::Project) && working != "linear" && entry.working_space.is_some() {
            let alpha = matches!(photo.place_color, ColorType::Rgba | ColorType::GrayscaleAlpha);
            return photo.write_in_space(&entry.destination, source, working, alpha);
        }
        if working != "linear" {
            let source = profile(source)?;
            let input = if source.color_space() == ColorSpaceSignature::GrayData {
                PixelFormat::GRAY_8
            } else {
                PixelFormat::RGBA_8
            };
            transform(
                &source,
                input,
                &profile(profile_bytes(working)?)?,
                output_format(working),
            )?;
        }
    }
    photo.write(
        &entry.destination,
        embedded.as_deref(),
        photo.place_color,
        None,
    )
}

fn convert(entry: &Entry, placement: Placement) -> Result<Option<DocumentInfo>> {
    let convert = || -> Result<Option<DocumentInfo>> {
        let photo = Photo::read(entry, placement)?;
        let info = if let Some(working) = &entry.open_working_space {
            Some(open_photo(photo, entry, working, placement)?)
        } else {
            place_photo(photo, entry, placement)?;
            None
        };
        let length = fs::metadata(&entry.destination)?.len();
        if matches!(placement, Placement::Render) {
            if length > ASSET_LIMIT {
                return Err("转换后的渲染图超过 8K PNG 容量".into());
            }
        } else if length > 64 * 1024 * 1024 {
            return Err(BATCH_SIZE.into());
        }
        Ok(info)
    };
    convert().map_err(|error| format!("{error}：{}", entry.name).into())
}

pub fn normalize_document_photo(config: &Path) -> Result<Vec<PathBuf>> {
    let [entry]: [Entry; 1] = serde_json::from_slice(&fs::read(config)?)?;
    if let Some(info) = convert(&entry, Placement::PreserveSource)? {
        let output = entry
            .document_info
            .as_ref()
            .ok_or("图片缺少文档信息输出路径")?;
        fs::write(output, serde_json::to_vec(&info)?)?;
    }
    Ok(vec![entry.destination])
}

#[derive(Serialize)]
pub struct PreparedPhoto {
    #[serde(skip_serializing_if = "Option::is_none")]
    id: Option<String>,
    width: u32,
    height: u32,
    #[serde(skip_serializing_if = "Option::is_none")]
    document: Option<DocumentInfo>,
    x: f64,
    y: f64,
    scale: f64,
    #[serde(skip_serializing_if = "Option::is_none")]
    stretch: Option<[f64; 2]>,
}

pub fn prepare_document_photo(
    config: &Path,
    encoded_image_length: u64,
    mut input: impl Read,
) -> Result<Vec<PreparedPhoto>> {
    let [entry]: [Entry; 1] = serde_json::from_slice(&fs::read(config)?)?;
    decode_upload(
        input.by_ref().take(encoded_image_length),
        &entry.source,
        UPLOAD_LIMIT as u64,
        UNREADABLE,
        UPLOAD_SIZE,
    )?;
    if let Some(profile) = &entry.profile_file {
        prepare_profile_upload(input, profile)?;
    }
    let size = fs::metadata(&entry.source)?.len();
    if !(1..=UPLOAD_LIMIT as u64).contains(&size) {
        return Err(UPLOAD_SIZE.into());
    }
    stage_photo(config, entry, Placement::Project)
}

fn check_render_aspect(entry: &Entry, w: u32, h: u32) -> Result<()> {
    if let Some([old_w, old_h]) = entry.render_aspect {
        if old_w == 0 || old_h == 0
            || u64::from(old_w) * u64::from(h) != u64::from(old_h) * u64::from(w)
        {
            return Err("渲染图宽高比与原图不同，请置入为新图层".into());
        }
    }
    Ok(())
}

/// An existing local frame needs no browser upload or base64 decoding.
pub fn prepare_render_photo(config: &Path) -> Result<Vec<PreparedPhoto>> {
    let [entry]: [Entry; 1] = serde_json::from_slice(&fs::read(config)?)?;
    let meta = fs::symlink_metadata(&entry.source)?;
    if !meta.is_file() || entry.source.file_name() != Some("render.png".as_ref()) {
        return Err("渲染结果不可用".into());
    }
    if !(1..=ASSET_LIMIT).contains(&meta.len()) {
        return Err("渲染图为空或超过 8K PNG 容量".into());
    }
    if entry.render_layout_only {
        // The pixels are taken from the sealed EXR. Verify the companion PNG
        // container and geometry without decoding or writing a beauty copy.
        let (w, h) = crate::asset_png::asset_png_dimensions(
            BufReader::new(File::open(&entry.source)?),
            meta.len(),
            &mut [0; 65536],
        )?;
        photo_size(w, h, true)?;
        check_render_aspect(&entry, w, h)?;
        fs::create_dir(config.parent().ok_or(UNREADABLE)?.join("prepared"))?;
        return positioned_photo(&entry, w, h, None, None);
    }
    stage_photo(config, entry, Placement::Render)
}

fn stage_photo(config: &Path, entry: Entry, placement: Placement) -> Result<Vec<PreparedPhoto>> {
    let document = convert(&entry, placement)?;
    let asset = stage_project_png(&entry.destination, config.parent().ok_or(UNREADABLE)?)?;
    positioned_photo(&entry, asset.width, asset.height, Some(asset.id), document)
}

fn positioned_photo(
    entry: &Entry,
    w: u32,
    h: u32,
    id: Option<String>,
    document: Option<DocumentInfo>,
) -> Result<Vec<PreparedPhoto>> {
    let (width, height) = (f64::from(w), f64::from(h));
    let ([cx, cy, side], stretch) = match entry.render_frame {
        Some(frame) => {
            let (placement, stretch) = fit_render(frame, width, height)?;
            (placement, Some(stretch))
        }
        None => {
            let [x, y, w, h] = default_frame(width, height);
            ([x + w * 0.5, y + h * 0.5, w.max(h)], None)
        }
    };
    let scale = side / GRID;
    let scale = if entry.pixel_size || document.is_some() || id.is_none() {
        scale
    } else {
        scale.min(1.0)
    };
    Ok(vec![PreparedPhoto {
        id,
        width: w,
        height: h,
        document,
        x: cx / GRID,
        y: cy / GRID,
        scale,
        stretch,
    }])
}

// Fit in output pixels first. Resize Image may have changed the aspect ratio
// independently of the editing grid, so map each axis back separately.
fn fit_render(
    [x, y, w, h, out_w, out_h]: [f64; 6],
    width: f64,
    height: f64,
) -> Result<([f64; 3], [f64; 2])> {
    if ![x, y, w, h, out_w, out_h, width, height].iter().all(|v| v.is_finite())
        || w.min(h).min(out_w).min(out_h).min(width).min(height) <= 0.0
    {
        return Err("画布或渲染图尺寸无效".into());
    }
    let pixels = width.max(height) * (out_w / width).min(out_h / height);
    let (sx, sy) = (pixels * (w / out_w), pixels * (h / out_h));
    // Share the scale between both axes within the drawing layer's transform limits.
    let side = sx.max(sy).min(sx.min(sy) / 0.05).clamp(1.0, 4.0 * GRID);
    let stretch = [sx / side, sy / side];
    if !stretch.iter().all(|v| (0.05..=8.0).contains(v)) {
        return Err("画布比例超出图层变换范围，请将渲染图作为新图像打开".into());
    }
    Ok(([x + w * 0.5, y + h * 0.5, side], stretch))
}

#[cfg(test)]
mod render_tests {
    use super::*;

    #[test]
    fn convert_wide_render_without_quantizing_or_converting_alpha() {
        let source = profile_bytes("display-p3").unwrap();
        let rgba = [0x81, 0x32, 0x48, 0x56, 0x64, 0xad, 0x12, 0x34];
        for target in ["srgb", "gray-g22"] {
            let (format, converter) = render_transform(source, target, ColorType::Rgba).unwrap();
            let mut out = vec![0u8; format.samples() * 2];
            converter.transform_pixels(&rgba, &mut out);
            assert_eq!(&out[out.len() - 2..], &rgba[6..]);
            assert_ne!(out[0], out[1]);
            assert_ne!(&out[..2], &rgba[..2]);
        }
    }

    #[test]
    fn center_and_fit_without_stretching() {
        let cropped = [200.0, 400.0, 500.0, 500.0, 500.0, 500.0];
        let centered = ([450.0, 650.0, 500.0], [1.0, 1.0]);
        assert_eq!(fit_render(cropped, 800.0, 400.0).unwrap(), centered);
        assert_eq!(fit_render(cropped, 400.0, 800.0).unwrap(), centered);
        let [x, y, w, h] = default_frame(8192.0, 4096.0);
        let wide = [x, y, w, h, 8192.0, 4096.0];
        assert_eq!(fit_render(wide, 800.0, 400.0).unwrap(), ([2048.0, 2048.0, GRID], [1.0, 1.0]));
        assert!(fit_render(cropped, 0.0, 100.0).is_err());
    }

    #[test]
    fn resized_canvas_preserves_render_aspect_in_output_pixels() {
        let mut frame = [20.0, 40.0, 1000.0, 1000.0, 2000.0, 1000.0];
        let center = [520.0, 540.0, 1000.0];
        assert_eq!(fit_render(frame, 600.0, 600.0).unwrap(), (center, [0.5, 1.0]));
        frame.swap(4, 5);
        assert_eq!(fit_render(frame, 600.0, 600.0).unwrap(), (center, [1.0, 0.5]));
        frame[4] = 0.0;
        assert!(fit_render(frame, 600.0, 600.0).is_err());
    }
}
