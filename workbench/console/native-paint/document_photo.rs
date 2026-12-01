//! Open or place a photograph in an editable image document.

use crate::asset_png::{decode_upload, stage_project_png, Asset, ASSET_LIMIT};
use crate::document_dimensions::{default_frame, GRID};
use crate::document_png::{encode_scanlines, open_png, read_png_rgba};
use crate::glb_image::{checked_size, Image, ImageMetadata};
use crate::icc::{known_space, profile, profile_bytes, transform, Transform8};
use crate::icc_upload::{output_mode, HEADER_LENGTH, UPLOAD_LIMIT};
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
const OPEN_SIZE: &str = "绘制文档宽高须在 4096 像素以内，可先缩小图片或置入现有图像";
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
    #[serde(default)]
    pixel_size: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct DocumentInfo {
    color_space: String,
    source_profile: String,
}

struct Photo {
    image: Image,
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
    let size = checked_size(width, height)?;
    if open && width.max(height) > 4096 {
        return Err(OPEN_SIZE.into());
    }
    Ok(size)
}

fn photo_read_error(error: Box<dyn std::error::Error>) -> Box<dyn std::error::Error> {
    if error.to_string() == OPEN_SIZE {
        error
    } else {
        platform_format_error(error)
    }
}

impl Photo {
    fn read(entry: &Entry) -> Result<Self> {
        let extension = Path::new(&entry.name).extension().and_then(|e| e.to_str());
        match extension {
            Some("png") => Self::read_png(&entry.source),
            Some("tif" | "tiff") => {
                let open = entry.open_working_space.is_some();
                let size =
                    |width, height| photo_size(width, height, open).map_err(photo_read_error);
                let decoded = tiff_photo::decode(&entry.source, size, open)?;
                Ok(Self {
                    image: decoded.image,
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
                    image,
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

    fn read_png(path: &Path) -> Result<Self> {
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
        let pixels = read_png_rgba(&mut reader, false).map_err(|_| UNREADABLE)?;
        let info = reader.info();
        let tags = ImageMetadata {
            icc: info.icc_profile.as_deref().map(ToOwned::to_owned),
            exif: info.exif_metadata.as_deref().map(ToOwned::to_owned),
            xmp: None,
        };
        Ok(Self {
            image: Image::from_rgba(size, pixels),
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

    fn input_format(&self) -> PixelFormat {
        if self.image.cmyk().is_some() {
            PixelFormat::CMYK_8
        } else if self.lab_d50.is_some() {
            PixelFormat::Lab_8
        } else if self.gray {
            PixelFormat::GRAY_8
        } else {
            PixelFormat::RGBA_8
        }
    }

    fn write(
        &self,
        path: &Path,
        icc: Option<&[u8]>,
        color: ColorType,
        converter: Option<&Transform8>,
    ) -> Result<()> {
        let orientation = self
            .orientation
            .unwrap_or_else(|| image_orientation(&self.tags));
        let [width, height] = if (5..=8).contains(&orientation) {
            [self.image.size[1], self.image.size[0]]
        } else {
            self.image.size
        };
        let cmyk = self.image.cmyk();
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
                    let [sx, sy] = source_coordinates(orientation, self.image.size, x, y);
                    if let (Some(_), Some(cmyk)) = (converter, cmyk) {
                        let start = x * input_step;
                        input[start..start + input_step]
                            .copy_from_slice(&cmyk[sy * self.image.size[0] + sx]);
                        *pixel = [0, 0, 0, 255];
                    } else {
                        *pixel = self.image.pixel(sx, sy);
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

fn open_photo(mut photo: Photo, entry: &Entry, working: &str) -> Result<DocumentInfo> {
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
    let cmyk = photo.image.cmyk().is_some();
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
    if color_space == "linear" {
        if device_color {
            return Err("CMYK 和 Lab 文件须选择颜色工作空间".into());
        }
        photo.write(&entry.destination, None, ColorType::Rgba, None)?;
    } else {
        let target = profile_bytes(color_space)?;
        let source = embedded.as_deref().unwrap_or(profile_bytes(source_space)?);
        let format = output_format(color_space);
        let input_format = photo.input_format();
        let converter = if source == target && input_format == format {
            None
        } else {
            Some(transform(
                &profile(source)?,
                input_format,
                &profile(target)?,
                format,
            )?)
        };
        let color = match (format == PixelFormat::GRAY_8, device_color) {
            (true, true) => ColorType::Grayscale,
            (true, false) => ColorType::GrayscaleAlpha,
            (false, true) => ColorType::Rgb,
            (false, false) => ColorType::Rgba,
        };
        photo.write(&entry.destination, Some(target), color, converter.as_ref())?;
    }
    Ok(DocumentInfo {
        color_space: color_space.to_owned(),
        source_profile: description,
    })
}

fn place_photo(mut photo: Photo, entry: &Entry) -> Result<()> {
    let mut embedded = photo
        .tags
        .icc
        .take()
        .filter(|icc| !icc.is_empty())
        .map(Cow::Owned);
    let device_color = photo.image.cmyk().is_some() || photo.lab_d50.is_some();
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
            let target = profile_bytes(if working == "linear" { "srgb" } else { working })?;
            let format = output_format(working);
            let converter = transform(
                &profile(source)?,
                photo.input_format(),
                &profile(target)?,
                format,
            )?;
            let color = if format == PixelFormat::GRAY_8 {
                ColorType::Grayscale
            } else {
                ColorType::Rgb
            };
            return photo.write(&entry.destination, Some(target), color, Some(&converter));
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

fn convert(entry: &Entry) -> Result<Option<DocumentInfo>> {
    let convert = || -> Result<Option<DocumentInfo>> {
        let photo = Photo::read(entry)?;
        let info = if let Some(working) = &entry.open_working_space {
            Some(open_photo(photo, entry, working)?)
        } else {
            place_photo(photo, entry)?;
            None
        };
        if fs::metadata(&entry.destination)?.len() > ASSET_LIMIT {
            return Err(BATCH_SIZE.into());
        }
        Ok(info)
    };
    convert().map_err(|error| format!("{error}：{}", entry.name).into())
}

pub fn normalize_document_photo(config: &Path) -> Result<Vec<PathBuf>> {
    let [entry]: [Entry; 1] = serde_json::from_slice(&fs::read(config)?)?;
    if let Some(info) = convert(&entry)? {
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
    #[serde(flatten)]
    asset: Asset,
    #[serde(skip_serializing_if = "Option::is_none")]
    document: Option<DocumentInfo>,
    x: f64,
    y: f64,
    scale: f64,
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
        decode_upload(input, profile, UPLOAD_LIMIT as u64, "ICC 文件标识或长度无效", "ICC 配置不能超过 24 MiB")?;
        let mut file = File::open(profile)?;
        let mut header = [0; HEADER_LENGTH];
        file.read_exact(&mut header).map_err(|error| {
            if error.kind() == std::io::ErrorKind::UnexpectedEof {
                std::io::Error::new(error.kind(), "ICC 文件头不完整")
            } else {
                error
            }
        })?;
        output_mode(&header, file.metadata()?.len())?;
    }
    let size = fs::metadata(&entry.source)?.len();
    if !(1..=UPLOAD_LIMIT as u64).contains(&size) {
        return Err(UPLOAD_SIZE.into());
    }
    let document = convert(&entry)?;
    let asset = stage_project_png(&entry.destination, config.parent().ok_or(UNREADABLE)?)?;
    let [left, top, width, height] = default_frame(f64::from(asset.width), f64::from(asset.height));
    let scale = width.max(height) / GRID;
    let scale = if entry.pixel_size || document.is_some() {
        scale
    } else {
        scale.min(1.0)
    };
    Ok(vec![PreparedPhoto {
        asset,
        document,
        x: (left + width / 2.0) / GRID,
        y: (top + height / 2.0) / GRID,
        scale,
    }])
}
