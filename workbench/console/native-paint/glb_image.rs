//! Decode still images embedded in a GLB without using a host image runtime.

use crate::document_png::glb_png_rgba;
use jpeg_decoder::{Decoder, PixelFormat};
use std::io::Cursor;

const UNSUPPORTED: &str = "保留源贴图支持宽高不超过 8192 像素的 PNG、JPEG 或静态 WebP";
type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;

pub(crate) fn checked_size(width: u32, height: u32) -> Result<[usize; 2]> {
    if (1..=8192).contains(&width) && (1..=8192).contains(&height) {
        Ok([width as usize, height as usize])
    } else {
        Err(UNSUPPORTED.into())
    }
}

enum Pixels {
    Rgba(Vec<[u8; 4]>),
    Packed { bytes: Vec<u8>, format: PixelFormat },
}

pub(crate) struct Image {
    pub(crate) size: [usize; 2],
    pixels: Pixels,
}

impl Image {
    pub(crate) fn decode(data: &[u8]) -> Result<Self> {
        if data.starts_with(b"\x89PNG\r\n\x1a\n") {
            let (size, pixels) = glb_png_rgba(data)?;
            return Ok(Self { size, pixels: Pixels::Rgba(pixels) });
        }
        if data.starts_with(b"\xff\xd8") {
            let mut decoder = Decoder::new(data);
            decoder.read_info()?;
            let info = decoder.info().ok_or(UNSUPPORTED)?;
            let size = checked_size(u32::from(info.width), u32::from(info.height))?;
            decoder.set_max_decoding_buffer_size(8192 * 8192 * 4);
            let bytes = decoder.decode()?;
            return Ok(Self { size, pixels: Pixels::Packed { bytes, format: info.pixel_format } });
        }
        if data.starts_with(b"RIFF") && data.get(8..12) == Some(b"WEBP") {
            let mut decoder = image_webp::WebPDecoder::new(Cursor::new(data))?;
            let (width, height) = decoder.dimensions();
            let size = checked_size(width, height)?;
            if decoder.is_animated() && decoder.num_frames() != 1 {
                return Err("GLB 源贴图须为静态图像".into());
            }
            let bytes = decoder.output_buffer_size().ok_or(UNSUPPORTED)?;
            // Allocate the final image in its decoded layout, including WebP alpha.
            let pixels = if decoder.has_alpha() {
                let mut pixels = vec![[0; 4]; bytes / 4];
                decoder.read_image(pixels.as_flattened_mut())?;
                Pixels::Rgba(pixels)
            } else {
                let mut pixels = vec![0; bytes];
                decoder.read_image(&mut pixels)?;
                Pixels::Packed { bytes: pixels, format: PixelFormat::RGB24 }
            };
            return Ok(Self { size, pixels });
        }
        Err(UNSUPPORTED.into())
    }

    #[inline]
    pub(crate) fn pixel(&self, x: usize, y: usize) -> [u8; 4] {
        let i = y * self.size[0] + x;
        match &self.pixels {
            Pixels::Rgba(pixels) => pixels[i],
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
