//! Independent UDIM data maps read R even when source alpha is zero.
//! Preserve the source precision and avoid an RGBA canvas round-trip.
use super::{ChannelPng, LiveFiles, Path, Result, Value, Write, SIDE};
use crate::bicubic_resize as filter;
#[path = "../../scalar_rows.rs"]
mod scanlines;
use crate::document_png::{encode_scanlines, open_raster, RasterReader};
use png::ColorType;

pub(super) fn export(config: &Value, map: &ChannelPng, output: impl Write) -> Result<()> {
    let tile = &config["scalarTile"];
    let side = tile["size"].as_u64().ok_or("无效瓦片尺寸")?;
    if !matches!(side, 512 | 1024 | 2048 | 4096 | 8192)
        || map.format != ColorType::Grayscale
        || config.get("inspectionPixels").is_some()
    {
        return Err("需要单通道瓦片".into());
    }
    let path = Path::new(tile["file"].as_str().ok_or("缺少瓦片贴图")?);
    LiveFiles::default().check(path, tile["id"].as_str().ok_or("缺少瓦片指纹")?)?;
    write(open_raster(path)?, map, side as usize, output)
}

fn write(
    mut reader: RasterReader,
    map: &ChannelPng,
    side: usize,
    output: impl Write,
) -> Result<()> {
    let src = reader.info();
    let (w, h) = (src.width as usize, src.height as usize);
    if w.max(h) > SIDE || w.min(h) == 0 {
        return Err("瓦片尺寸无效".into());
    }
    let mut info = map.info(side as u32, side as u32);
    info.bit_depth = reader.output_color_type().1;
    encode_scanlines(info, output, |stream| {
        scanlines::write(&mut reader, side, false, stream)
    })?;
    reader.finish()?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{document_png::open_png, drawing_scratch::temporary_file};
    use png::BitDepth;
    use std::io::{BufReader, Cursor, Seek};

    #[test]
    fn data_tiles_ignore_alpha_and_retain_low_bytes() -> Result<()> {
        for (w, h, side) in [(2u32, 2u32, 2usize), (1, 2, 7), (37, 61, 2), (33, 13, 17)] {
            let mut file = temporary_file(&std::env::temp_dir())?;
            let mut enc = png::Encoder::new(&mut file, w, h);
            enc.set_color(ColorType::Rgba);
            enc.set_depth(BitDepth::Sixteen);
            let red = [0x16, 0xe7];
            let mut input = [red[0], red[1], 0x00, 0x01, 0xfa, 0xbe, 0, 0].repeat((w * h) as usize);
            if w == 2 {
                input[8] = 0x16;
                input[9] = 0xe8;
            }
            let mut writer = enc.write_header()?;
            writer.write_image_data(&input)?;
            writer.finish()?;
            file.rewind()?;
            let mut compressed = Vec::new();
            write(
                open_png(BufReader::new(file))?,
                &ChannelPng::new("height").unwrap(),
                side,
                &mut compressed,
            )?;
            let mut decoder = open_png(Cursor::new(compressed))?;
            let mut values = vec![0; side * side * 2];
            let frame = decoder.next_frame(&mut values)?;
            assert_eq!(
                (frame.color_type, frame.bit_depth),
                (ColorType::Grayscale, BitDepth::Sixteen)
            );
            let mut expected = red.repeat(side * side);
            if w == 2 {
                expected[3] = 0xe8;
            }
            assert_eq!(values, expected);
        }
        Ok(())
    }
}
