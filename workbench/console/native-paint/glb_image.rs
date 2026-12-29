//! Decode still images embedded in a GLB without using a host image runtime.

use crate::document_png::glb_png_rgba;
use jpeg_decoder::{Decoder, PixelFormat};
use std::io::Cursor;

pub(crate) const UNSUPPORTED: &str = "保留源贴图支持宽高不超过 8192 像素的 PNG、JPEG 或静态 WebP";
type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;

pub(crate) fn checked_size(width: u32, height: u32) -> Result<[usize; 2]> {
    if (1..=8192).contains(&width) && (1..=8192).contains(&height) {
        Ok([width as usize, height as usize])
    } else {
        Err(UNSUPPORTED.into())
    }
}

enum Pixels {
    Rgba(Vec<u8>),
    Packed { bytes: Vec<u8>, format: PixelFormat },
}

pub(crate) struct Image {
    pub(crate) size: [usize; 2],
    pixels: Pixels,
}

#[derive(Default)]
pub(crate) struct ImageMetadata {
    pub(crate) icc: Option<Vec<u8>>,
    pub(crate) exif: Option<Vec<u8>>,
    pub(crate) xmp: Option<Vec<u8>>,
}

impl Image {
    pub(crate) fn decode(data: &[u8]) -> Result<Self> {
        if data.starts_with(b"\x89PNG\r\n\x1a\n") {
            let (size, pixels) = glb_png_rgba(data)?;
            return Ok(Self::from_rgba(size, pixels));
        }
        if data.starts_with(b"\xff\xd8") {
            return Ok(Self::jpeg(data, false, checked_size)?.0);
        }
        if data.starts_with(b"RIFF") && data.get(8..12) == Some(b"WEBP") {
            return Ok(Self::webp(data, false, checked_size)?.0);
        }
        Err(UNSUPPORTED.into())
    }

    pub(crate) fn jpeg(data: &[u8], metadata: bool, size: impl FnOnce(u32, u32) -> Result<[usize; 2]>) -> Result<(Self, ImageMetadata)> {
        let mut decoder = Decoder::new(data);
        decoder.read_info()?;
        let info = decoder.info().ok_or(UNSUPPORTED)?;
        let size = size(u32::from(info.width), u32::from(info.height))?;
        decoder.set_max_decoding_buffer_size(size[0] * size[1] * 4);
        let bytes = decoder.decode()?;
        let tags = if metadata {
            ImageMetadata { icc: decoder.icc_profile(), exif: decoder.exif_data().map(ToOwned::to_owned),
                xmp: decoder.xmp_data().map(ToOwned::to_owned) }
        } else { ImageMetadata::default() };
        Ok((Self { size, pixels: Pixels::Packed { bytes, format: info.pixel_format } }, tags))
    }

    pub(crate) fn webp(data: &[u8], metadata: bool, size: impl FnOnce(u32, u32) -> Result<[usize; 2]>) -> Result<(Self, ImageMetadata)> {
        let mut decoder = image_webp::WebPDecoder::new(Cursor::new(data))?;
        let (width, height) = decoder.dimensions();
        let size = size(width, height)?;
        if decoder.is_animated() && decoder.num_frames() != 1 {
            return Err(if metadata { "请选择单帧贴图" } else { "GLB 源贴图须为静态图像" }.into());
        }
        let bytes = decoder.output_buffer_size().ok_or(UNSUPPORTED)?;
        // Allocate the final image in its decoded layout, including WebP alpha.
        let pixels = if decoder.has_alpha() {
            let mut pixels = vec![0; bytes];
            decoder.read_image(&mut pixels)?;
            Pixels::Rgba(pixels)
        } else {
            let mut pixels = vec![0; bytes];
            decoder.read_image(&mut pixels)?;
            Pixels::Packed { bytes: pixels, format: PixelFormat::RGB24 }
        };
        let tags = if metadata {
            ImageMetadata { icc: decoder.icc_profile()?, exif: decoder.exif_metadata()?, xmp: decoder.xmp_metadata()? }
        } else { ImageMetadata::default() };
        Ok((Self { size, pixels }, tags))
    }

    pub(crate) fn from_rgba(size: [usize; 2], pixels: Vec<[u8; 4]>) -> Self {
        Self::from_rgba_bytes(size, pixels.into_flattened())
    }

    pub(crate) fn from_rgba_bytes(size: [usize; 2], pixels: Vec<u8>) -> Self {
        Self { size, pixels: Pixels::Rgba(pixels) }
    }

    pub(crate) fn from_rgb(size: [usize; 2], bytes: Vec<u8>) -> Self {
        Self { size, pixels: Pixels::Packed { bytes, format: PixelFormat::RGB24 } }
    }

    pub(crate) fn from_gray(size: [usize; 2], bytes: Vec<u8>) -> Self {
        Self { size, pixels: Pixels::Packed { bytes, format: PixelFormat::L8 } }
    }

    pub(crate) fn from_cmyk(size: [usize; 2], bytes: Vec<u8>) -> Self {
        Self { size, pixels: Pixels::Packed { bytes, format: PixelFormat::CMYK32 } }
    }

    pub(crate) fn cmyk(&self) -> Option<&[[u8; 4]]> {
        match &self.pixels {
            Pixels::Packed { bytes, format: PixelFormat::CMYK32 } => Some(bytes.as_chunks::<4>().0),
            _ => None,
        }
    }

    pub(crate) fn color_type(&self) -> png::ColorType {
        match self.pixels {
            Pixels::Rgba(_) => png::ColorType::Rgba,
            Pixels::Packed { format: PixelFormat::L8, .. } => png::ColorType::Grayscale,
            Pixels::Packed { .. } => png::ColorType::Rgb,
        }
    }

    pub(crate) fn direct_pixels(&self, color: png::ColorType) -> Option<&[u8]> {
        match (&self.pixels, color) {
            (Pixels::Rgba(pixels), png::ColorType::Rgba) => Some(pixels),
            (Pixels::Packed { bytes, format: PixelFormat::L8 }, png::ColorType::Grayscale)
            | (Pixels::Packed { bytes, format: PixelFormat::RGB24 }, png::ColorType::Rgb) => Some(bytes),
            _ => None,
        }
    }

    pub(crate) fn direct_row(&self, y: usize) -> Option<&[u8]> {
        let color = self.color_type();
        let stride = self.size[0] * color.samples();
        Some(&self.direct_pixels(color)?[y * stride..(y + 1) * stride])
    }

    #[inline]
    pub(crate) fn pixel(&self, x: usize, y: usize) -> [u8; 4] {
        let i = y * self.size[0] + x;
        match &self.pixels {
            Pixels::Rgba(pixels) => pixels.as_chunks::<4>().0[i],
            Pixels::Packed { bytes, format: PixelFormat::RGB24 } =>
                [bytes[3 * i], bytes[3 * i + 1], bytes[3 * i + 2], 255],
            Pixels::Packed { bytes, format: PixelFormat::L8 } =>
                [bytes[i], bytes[i], bytes[i], 255],
            Pixels::Packed { bytes, format: PixelFormat::L16 } => {
                let v = u16::from_ne_bytes([bytes[2 * i], bytes[2 * i + 1]]).min(255) as u8;
                [v, v, v, 255]
            }
            Pixels::Packed { bytes, format: PixelFormat::CMYK32 } => {
                let [c, m, y, k]: [u8; 4] = bytes[4 * i..4 * i + 4].try_into().unwrap();
                let black = u32::from(255 - k);
                let rgb = |component| ((u32::from(255 - component) * black + 127) / 255) as u8;
                [rgb(c), rgb(m), rgb(y), 255]
            }
        }
    }
}
