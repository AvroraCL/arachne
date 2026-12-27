//! Independent UDIM data maps read R even when source alpha is zero.
//! Preserve the source precision and avoid an RGBA canvas round-trip.
use super::{ChannelPng, LiveFiles, Path, Result, Value, Write, SIDE};
use crate::bicubic_resize::{windows, Kernel, Window};
use crate::document_png::{encode_scanlines, open_raster, RasterReader};
use png::{BitDepth, ColorType};
use std::{collections::VecDeque, io};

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

fn invalid() -> io::Error {
    io::Error::new(io::ErrorKind::InvalidData, "瓦片贴图行不完整")
}

fn filter(window: &Window<f64>, value: impl Fn(usize) -> f64) -> f64 {
    window
        .weights
        .iter()
        .enumerate()
        .map(|(i, w)| w * value(window.start + i))
        .sum()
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
    let (color, depth) = reader.output_color_type();
    let bytes = match depth {
        BitDepth::Eight => 1,
        BitDepth::Sixteen => 2,
        _ => return Err("瓦片贴图位深无效".into()),
    };
    let stride = bytes * color.samples();
    // Adam7 rows are not ordered. Only that case needs a complete frame.
    let mut frame = Vec::new();
    if src.interlaced {
        let len = reader.output_buffer_size().ok_or_else(invalid)?;
        frame.try_reserve_exact(len)?;
        frame.resize(len, 0);
        let info = reader.next_frame(&mut frame)?;
        if info.buffer_size() != w * h * stride {
            return Err(invalid().into());
        }
    }
    let mut info = map.info(side as u32, side as u32);
    info.bit_depth = depth;
    encode_scanlines(info, output, |stream| {
        let mut y = 0;
        let mut read = |consume: &mut dyn FnMut(&[u8])| -> io::Result<()> {
            if frame.is_empty() {
                let row = reader
                    .next_row()
                    .map_err(io::Error::other)?
                    .ok_or_else(invalid)?;
                if row.data().len() != w * stride {
                    return Err(invalid());
                }
                consume(row.data());
            } else {
                consume(
                    frame
                        .get(y * w * stride..(y + 1) * w * stride)
                        .ok_or_else(invalid)?,
                );
            }
            y += 1;
            Ok(())
        };
        let mut out = vec![0; side * bytes];
        if w == side && h == side {
            for _ in 0..side {
                read(&mut |row| {
                    for (dest, src) in out.chunks_exact_mut(bytes).zip(row.chunks_exact(stride)) {
                        dest.copy_from_slice(&src[..bytes]);
                    }
                })?;
                stream.write_all(&out)?;
            }
            return Ok(());
        }
        // Only hold horizontal rows still needed by the vertical filter.
        let axis = |n| windows(n, side, 0.0, n as f32, Kernel::Lanczos, |v| v);
        let xs = axis(w);
        let mut band = VecDeque::<Vec<f64>>::new();
        let mut top = 0;
        for window in axis(h) {
            while top < window.start {
                band.pop_front();
                top += 1;
            }
            while band.len() < window.weights.len() {
                read(&mut |row| {
                    let red = |i: usize| {
                        let j = i * stride;
                        if bytes == 1 {
                            row[j] as f64
                        } else {
                            u16::from_be_bytes([row[j], row[j + 1]]) as f64
                        }
                    };
                    band.push_back(xs.iter().map(|x| filter(x, red)).collect());
                })?;
            }
            for (x, dest) in out.chunks_exact_mut(bytes).enumerate() {
                let n = filter(&window, |j| band[j - top][x]).round();
                if bytes == 1 {
                    dest[0] = n as u8;
                } else {
                    dest.copy_from_slice(&(n as u16).to_be_bytes());
                }
            }
            stream.write_all(&out)?;
        }
        Ok(())
    })?;
    reader.finish()?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{document_png::open_png, drawing_scratch::temporary_file};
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
