//! Identity UV transforms need neither random PNG access nor a per-texel
//! sRGB power curve. The lookup tables use the original Layer::direct
//! arithmetic. Normalization still depends on all three input components.

use super::{decode32, Image, Layer, MapWriter, Result, MAP_SIDE};
use crate::document_png::{open_png, rgba8};
use png::{BitDepth, ColorType};
use std::io::Cursor;
use std::path::Path;

struct Direct {
    layer: Layer,
    bytes: [[u8; 3]; 256],
}

impl Direct {
    fn new(layer: Layer) -> Result<Self> {
        let mut bytes = [[0; 3]; 256];
        if !matches!(layer, Layer::Normal(_)) {
            for (i, dest) in bytes.iter_mut().enumerate() {
                let v = i as f32 / 255.;
                let rgb = if layer.rgb() { decode32(v) } else { v };
                *dest = layer.direct([rgb, rgb, rgb, v])?;
            }
        }
        Ok(Self { layer, bytes })
    }

    fn row(&self, pixels: impl Iterator<Item = [u8; 4]>, dst: &mut Vec<u8>) -> Result<()> {
        let table = &self.bytes;
        let channel = match self.layer {
            Layer::Color(_) | Layer::Emission(..) => {
                for [r, g, b, _] in pixels {
                    dst.extend_from_slice(&[
                        table[r as usize][0],
                        table[g as usize][1],
                        table[b as usize][2],
                    ]);
                }
                return Ok(());
            }
            Layer::Normal(_) => {
                for pixel in pixels {
                    dst.extend_from_slice(&self.layer.direct(pixel.map(|v| f32::from(v) / 255.))?);
                }
                return Ok(());
            }
            Layer::Ao(_) => 0,
            Layer::Roughness(_) => 1,
            Layer::Metallic(_) => 2,
            Layer::Alpha(_) => 3,
        };
        dst.extend(pixels.map(|pixel| table[pixel[channel] as usize][0]));
        Ok(())
    }
}

pub(super) fn write_png(bytes: &[u8], layers: &[Layer], out: &Path) -> Result<bool> {
    if !bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
        return Ok(false);
    }
    let mut png = open_png(Cursor::new(bytes))?;
    let info = png.info();
    let size = [info.width as usize, info.height as usize];
    // Keep palette/key expansion in open_png. Defer sub-byte tRNS,
    // interlacing, wide samples, animation and resizing to the full decoder.
    if info.bit_depth != BitDepth::Eight
        || info.interlaced
        || info.animation_control.is_some()
        || size.iter().any(|&n| n > MAP_SIDE)
    {
        return Ok(false);
    }
    let (color, _) = png.output_color_type();
    let channels = color.samples();
    if color == ColorType::Indexed {
        return Ok(false);
    }
    let mut rows = Rows::new(layers, size, out)?;
    for _ in 0..size[1] {
        let row = png.next_row()?.ok_or("GLB 源贴图不完整")?;
        rows.write(size[0], channels, row.data())?;
    }
    while png.next_row()?.is_some() {}
    png.finish()?;
    rows.finish()?;
    Ok(true)
}

/// JPEG, WebP and uncommon PNG encodings keep their image decoders.
/// Packed CMYK and 16-bit JPEG require Image::pixel's colour conversion.
pub(super) fn write_image(image: &Image, layers: &[Layer], out: &Path) -> Result<()> {
    let mut rows = Rows::new(layers, image.size, out)?;
    let channels = image.color_type().samples();
    let [width, height] = image.size;
    for y in 0..height {
        if let Some(bytes) = image.direct_row(y) {
            rows.write(width, channels, bytes)?;
        } else {
            for (direct, writer) in &mut rows.0 {
                direct.row((0..width).map(|x| image.pixel(x, y)), &mut writer.row)?;
                writer.flush_row()?;
            }
        }
    }
    rows.finish()
}

struct Rows(Vec<(Direct, MapWriter)>);

impl Rows {
    fn new(layers: &[Layer], size: [usize; 2], out: &Path) -> Result<Self> {
        std::fs::create_dir_all(out)?;
        let writers = layers
            .iter()
            .map(|&layer| -> Result<_> {
                Ok((Direct::new(layer)?, MapWriter::new(layer, size, out)?))
            })
            .collect::<Result<Vec<_>>>()?;
        Ok(Self(writers))
    }

    fn write(&mut self, width: usize, channels: usize, bytes: &[u8]) -> Result<()> {
        if bytes.len() != width * channels {
            return Err("GLB 源贴图扫描线无效".into());
        }
        for (direct, writer) in &mut self.0 {
            match channels {
                1 => direct.row((0..width).map(|x| rgba8::<1>(bytes, x)), &mut writer.row)?,
                2 => direct.row((0..width).map(|x| rgba8::<2>(bytes, x)), &mut writer.row)?,
                3 => direct.row((0..width).map(|x| rgba8::<3>(bytes, x)), &mut writer.row)?,
                4 => direct.row((0..width).map(|x| rgba8::<4>(bytes, x)), &mut writer.row)?,
                _ => return Err("GLB 源贴图像素格式无效".into()),
            }
            writer.flush_row()?;
        }
        Ok(())
    }

    fn finish(self) -> Result<()> {
        for (_, writer) in self.0 {
            writer.png.finish()?;
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn byte_lookup_matches_scalar_conversion_for_all_channels() {
        let samples = (0u8..=255).map(|i| [i, i.wrapping_mul(23), !i, i.wrapping_add(192)]);
        for layer in [
            Layer::Color([1., 0.205, 0.72]),
            Layer::Emission([0.003, 0.2, 0.6], 1.5),
            Layer::Metallic(0.25),
            Layer::Roughness(0.92),
            Layer::Alpha(0.5),
            Layer::Ao(0.76),
            Layer::Normal(0.65),
        ] {
            let mut expected = Vec::new();
            for pixel in samples.clone() {
                let mut input = pixel.map(|v| f32::from(v) / 255.);
                if matches!(layer, Layer::Color(_) | Layer::Emission(..)) {
                    for value in &mut input[..3] {
                        *value = decode32(*value);
                    }
                }
                let output = layer.direct(input).unwrap();
                expected.extend_from_slice(&output[..if layer.rgb() { 3 } else { 1 }]);
            }
            let mut actual = Vec::new();
            Direct::new(layer)
                .unwrap()
                .row(samples.clone(), &mut actual)
                .unwrap();
            assert_eq!(expected, actual, "{}", layer.name());
        }
    }

    #[test]
    fn a_truncated_embedded_texture_never_yields_a_valid_result() {
        let mut info = png::Info::with_size(2, 3);
        info.color_type = ColorType::Rgb;
        let mut source = crate::document_png::encode(info, false, |_| &[64; 6]).unwrap();
        source.truncate(source.len() - 12);
        assert!(write_png(&source, &[], Path::new(".")).is_err());
    }
}
