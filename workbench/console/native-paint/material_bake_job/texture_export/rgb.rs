//! Independent UDIM pages use straight RGB. Alpha is a separate channel, so
//! covered and hidden texels carry the same weight, including at zero opacity.
use super::{ChannelPng, Result, Write, SIDE};
use crate::asset_thumbnail::rows;
use crate::bicubic_resize::{windows, Kernel, Window};
use crate::color_pixels::{texture_decode_table, texture_footprint, SRGB_QUANTIZATION};
use crate::document_png::{encode_scanlines, RasterReader};
use crate::transfer::{decode_srgb64, encode_srgb};
use png::BitDepth;
use std::collections::VecDeque;
use std::io;

fn axis(source: usize, side: usize) -> Vec<Window<f64>> {
    if source < side {
        return windows(source, side, 0., source as f32, Kernel::Bilinear, |x| x);
    }
    // Use the same fractional pixel footprints as the viewport and GLB.
    (0..side)
        .map(|i| Window {
            start: i * source / side,
            weights: texture_footprint(i, source, side)
                .map(|(_, w)| w / source as f64)
                .collect(),
        })
        .collect()
}

type Pixel = [f64; 4];

fn sample(window: &Window<f64>, get: impl Fn(usize) -> Pixel) -> Pixel {
    let mut sum = [0.; 4];
    for (i, weight) in window.weights.iter().enumerate() {
        let pixel = get(window.start + i);
        for c in 0..4 {
            sum[c] += pixel[c] * weight;
        }
    }
    sum
}

pub(super) fn write(
    mut png: RasterReader,
    map: &ChannelPng,
    side: usize,
    output: impl Write,
) -> Result<()> {
    let [w, h] = [png.info().width as usize, png.info().height as usize];
    if w.max(h) > SIDE || w.min(h) == 0 {
        return Err("瓦片尺寸无效".into());
    }
    let (color, depth) = png.output_color_type();
    let bytes = match depth {
        BitDepth::Eight => 1,
        BitDepth::Sixteen => 2,
        _ => return Err("瓦片位深无效".into()),
    };
    let src = color.samples();
    let stride = src * bytes;
    let channels = map.format.samples();
    let mut info = map.info(side as u32, side as u32);
    let srgb = info.srgb.is_some();
    let table = texture_decode_table(srgb);
    info.bit_depth = depth;
    let xs = axis(w, side);
    let ys = axis(h, side);
    encode_scanlines(info, output, |stream| {
        let mut band = VecDeque::<Vec<Pixel>>::new();
        let mut input = vec![[0.; 4]; w];
        let mut out = vec![0; side * channels * bytes];
        let mut top = 0;
        let mut next = 0;
        rows(&mut png, h, |y, row| {
            for (pixel, raw) in input.iter_mut().zip(row.chunks_exact(stride)) {
                let value = |c: usize, alpha: bool| {
                    if bytes == 1 {
                        if alpha {
                            f64::from(raw[c]) / 255.
                        } else {
                            f64::from(table[raw[c] as usize])
                        }
                    } else {
                        let v =
                            f64::from(u16::from_be_bytes([raw[c * 2], raw[c * 2 + 1]])) / 65535.;
                        if srgb && !alpha {
                            decode_srgb64(v)
                        } else {
                            v
                        }
                    }
                };
                for (c, component) in pixel[..3].iter_mut().enumerate() {
                    *component = value(if src < 3 { 0 } else { c }, false);
                }
                pixel[3] = if src % 2 == 0 {
                    value(src - 1, true)
                } else {
                    1.
                };
            }
            // Retain just the horizontal scanlines needed for one output row.
            band.push_back(xs.iter().map(|x| sample(x, |i| input[i])).collect());
            while next < side && ys[next].start + ys[next].weights.len() <= y + 1 {
                for (x, dest) in out.chunks_exact_mut(channels * bytes).enumerate() {
                    let pixel = sample(&ys[next], |j| band[j - top][x]);
                    for (c, sample) in dest.chunks_exact_mut(bytes).enumerate() {
                        let v = pixel[c];
                        if bytes == 1 {
                            sample[0] = if srgb && c < 3 {
                                SRGB_QUANTIZATION.byte(v as f32)
                            } else {
                                (v * 255.).round() as u8
                            };
                        } else {
                            let v = if srgb && c < 3 {
                                f64::from(encode_srgb(v as f32))
                            } else {
                                v
                            };
                            sample.copy_from_slice(&((v * 65535.).round() as u16).to_be_bytes());
                        }
                    }
                }
                stream.write_all(&out)?;
                next += 1;
            }
            while next < side && top < ys[next].start {
                band.pop_front();
                top += 1;
            }
            Ok(())
        })
        .map_err(io::Error::other)
    })?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{document_png::open_png, drawing_scratch::temporary_file};
    use png::{ColorType, Encoder};
    use std::io::{BufReader, Cursor, Seek};

    fn scaled(
        w: u32,
        h: u32,
        depth: BitDepth,
        data: &[u8],
        channel: &str,
        side: usize,
    ) -> Result<Vec<u8>> {
        let mut file = temporary_file(&std::env::temp_dir())?;
        let mut enc = Encoder::new(&mut file, w, h);
        enc.set_color(ColorType::Rgba);
        enc.set_depth(depth);
        let mut writer = enc.write_header()?;
        writer.write_image_data(data)?;
        writer.finish()?;
        file.rewind()?;
        let mut png = Vec::new();
        let map = ChannelPng::new(channel).unwrap();
        write(open_png(BufReader::new(file))?, &map, side, &mut png)?;
        let mut reader = open_png(Cursor::new(png))?;
        assert_eq!(reader.output_color_type(), (map.format, depth));
        assert_eq!(reader.info().srgb.is_some(), channel != "normal");
        let mut pixels = vec![0; reader.output_buffer_size().unwrap()];
        reader.next_frame(&mut pixels)?;
        Ok(pixels)
    }

    #[test]
    fn resize_preserves_16_bit_hidden_components() -> Result<()> {
        let pixel = [0x45, 0x67, 0x18, 0xae, 0xfe, 0x11, 0, 0];
        for (width, height, side) in [(1, 3, 17), (41, 33, 7), (17, 19, 18)] {
            for channel in ["normal", "emission", "color"] {
                let raw = scaled(
                    width,
                    height,
                    BitDepth::Sixteen,
                    &pixel.repeat((width * height) as usize),
                    channel,
                    side,
                )?;
                assert_eq!(
                    raw,
                    pixel[..if channel == "color" { 8 } else { 6 }].repeat(side * side)
                );
            }
        }
        Ok(())
    }

    #[test]
    fn color_and_emission_are_linear_light_but_normal_is_data() -> Result<()> {
        let bars = [0, 0, 0, 255, 255, 255, 255, 0];
        for (name, expected) in [
            ("color", vec![188, 188, 188, 128]),
            ("normal", vec![128; 3]),
            ("emission", vec![188; 3]),
        ] {
            let raw = scaled(2, 1, BitDepth::Eight, &bars, name, 1)?;
            assert_eq!(raw, expected);
        }
        Ok(())
    }
}
