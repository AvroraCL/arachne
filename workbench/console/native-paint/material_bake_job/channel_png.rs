//! One channel extraction path for preview crops and paged 8K exports.
use super::{Result, PREVIEW_SIDES};
use crate::bicubic_resize::Window;
use crate::document_png::{document_png_info, encode_scanlines};
use crate::material_channels::{channel, Channel, LIVE_STRIDE};
use png::ColorType;

pub(super) struct ChannelPng {
    source: &'static Channel,
    alpha: Option<usize>,
    pub format: ColorType,
}

impl ChannelPng {
    pub fn new(name: &str) -> Option<Self> {
        let source = channel(name)?;
        let alpha = if name == "color" {
            Some(channel("alpha")?.live_start)
        } else {
            None
        };
        let format = match (source.samples, alpha) {
            (3, Some(_)) => ColorType::Rgba,
            (3, None) => ColorType::Rgb,
            _ => ColorType::Grayscale,
        };
        Some(Self {
            source,
            alpha,
            format,
        })
    }

    pub fn info(&self, width: u32, height: u32) -> png::Info<'static> {
        document_png_info(width, height, self.format, self.source.png_tag(), &[])
    }

    pub fn append(&self, pixels: &[[u8; LIVE_STRIDE]], out: &mut Vec<u8>) {
        let start = self.source.live_start;
        if self.source.samples == 1 {
            out.extend(pixels.iter().map(|p| p[start]));
        } else if let Some(alpha) = self.alpha {
            let len = out.len();
            out.resize(len + 4 * pixels.len(), 0);
            for (dst, p) in out[len..].as_chunks_mut::<4>().0.iter_mut().zip(pixels) {
                *dst = [p[start], p[start + 1], p[start + 2], p[alpha]];
            }
        } else {
            let len = out.len();
            out.resize(len + 3 * pixels.len(), 0);
            for (dst, p) in out[len..].as_chunks_mut::<3>().0.iter_mut().zip(pixels) {
                *dst = [p[start], p[start + 1], p[start + 2]];
            }
        }
    }
}

/// Convert a complete PBR preview frame to a channel proof.
pub fn preview_channel_png(side: u32, packed: &[u8], channel: &str) -> Result<Vec<u8>> {
    preview_region_png(side, packed, channel, [0, 0, side, side])
}

/// Encode only the requested rectangle, in the live frame's original row order.
pub fn preview_region_png(
    side: u32,
    packed: &[u8],
    channel: &str,
    [left, top, right, bottom]: [u32; 4],
) -> Result<Vec<u8>> {
    if left >= right || top >= bottom || right > side || bottom > side {
        return Err("预览区域无效".into());
    }
    let side = side as usize;
    let (pixels, tail) = packed.as_chunks::<LIVE_STRIDE>();
    if !PREVIEW_SIDES.contains(&side) || !tail.is_empty() || pixels.len() != side * side {
        return Err("预览像素不完整".into());
    }
    let map = ChannelPng::new(channel).ok_or("未知预览通道")?;
    let width = right - left;
    let mut png = Vec::new();
    encode_scanlines(map.info(width, bottom - top), &mut png, |stream| {
        let mut row = Vec::with_capacity(width as usize * map.format.samples());
        for line in pixels[top as usize * side..bottom as usize * side].chunks_exact(side) {
            row.clear();
            map.append(&line[left as usize..right as usize], &mut row);
            stream.write_all(&row)?;
        }
        Ok(())
    })?;
    Ok(png)
}

/// Keep the PNG stream on the calling thread. Each worker owns at most
/// one band and hands it over before it starts computing its next band.
fn write_preview_rows(
    stream: &mut dyn std::io::Write,
    ys: &[Window<f32>],
    row_bytes: usize,
    workers: usize,
    render: impl Fn(&[Window<f32>], &mut [u8]) + Sync,
) -> std::io::Result<()> {
    let mut write = |bytes: &[u8]| -> std::io::Result<()> {
        for row in bytes.chunks_exact(row_bytes) {
            stream.write_all(row)?;
        }
        Ok(())
    };
    let rows_per_band = (128 * 1024 / row_bytes).max(1).min(ys.len());
    if workers <= 1 {
        let mut bytes = vec![0; rows_per_band * row_bytes];
        for windows in ys.chunks(rows_per_band) {
            let part = &mut bytes[..windows.len() * row_bytes];
            render(windows, part);
            write(part)?;
        }
        return Ok(());
    }
    let batch = rows_per_band.min(ys.len().div_ceil(workers));
    let render = &render;
    std::thread::scope(|scope| {
        let mut readers = Vec::with_capacity(workers);
        for index in 0..workers {
            // With a rendezvous channel there is no queue of completed rows.
            // A failed stream write drops the receivers and wakes all senders.
            let (send, recv) = std::sync::mpsc::sync_channel(0);
            readers.push(recv);
            scope.spawn(move || {
                for windows in ys.chunks(batch).skip(index).step_by(workers) {
                    let mut bytes = vec![0; windows.len() * row_bytes];
                    render(windows, &mut bytes);
                    if send.send(bytes).is_err() {
                        break;
                    }
                }
            });
        }
        for recv in readers.iter().cycle().take(ys.len().div_ceil(batch)) {
            let bytes = recv.recv().map_err(std::io::Error::other)?;
            write(&bytes)?;
        }
        Ok(())
    })
}

// Keep premultiplication in linear floats until the final PNG quantization.
// A byte-sized intermediate can turn a faint, uniform swatch into a primary color.
fn resized_color_png(
    pixels: &[[u8; LIVE_STRIDE]],
    side: usize,
    [w, h]: [usize; 2],
    [left, top, right, bottom]: [u32; 4],
    map: &ChannelPng,
) -> Result<Vec<u8>> {
    use crate::bicubic_resize::{axis, Kernel};
    use crate::color_pixels::{unit_byte, ColorEncoding, DecodeRgba, LINEAR_BYTES, SRGB_BYTES};
    let weights = |size, start: u32, end: u32| {
        axis(side, size, 0., side as f32, Kernel::Bilinear, |v| v as f32)
            .skip(start as usize).take((end - start) as usize)
    };
    let xs: Vec<_> = weights(w, left, right).collect();
    let decode = DecodeRgba {
        color: &SRGB_BYTES,
        alpha: &LINEAR_BYTES,
    };
    let encode = ColorEncoding::working("srgb");
    let offset = map.source.live_start;
    // A separate alpha export must use exactly the same filter and rounding
    // as the fourth byte of the color export, including fractional reductions.
    let alpha_only = map.source.name == "alpha";
    let stride = map.format.samples();
    let ys: Vec<_> = weights(h, top, bottom).collect();
    let row_bytes = xs.len() * stride;
    // A small crop may still cover millions of source taps when scaled down.
    let work_x: usize = xs.iter().map(|x| x.weights.len()).sum();
    let work_y: usize = ys.iter().map(|y| y.weights.len()).sum();
    // Reserve one core for PNG compression and limit the number of buffers.
    let tasks = (work_x.saturating_mul(work_y) / (256 * 1024)).min(6).min(ys.len());
    let workers = if tasks > 1 && !cfg!(target_arch = "wasm32") {
        std::thread::available_parallelism().map_or(1, |n| n.get().saturating_sub(1).clamp(1, tasks))
    } else {
        1
    };
    let render = |windows: &[Window<f32>], bytes: &mut [u8]| {
        let mut row = vec![[0.; 4]; xs.len()];
        for (y, dst) in windows.iter().zip(bytes.chunks_exact_mut(row_bytes)) {
            row.fill([0.; 4]);
            for (sy, wy) in (y.start..).zip(&y.weights) {
                let source = &pixels[sy * side..];
                for (acc, x) in row.iter_mut().zip(&xs) {
                    for (p, wx) in source[x.start..].iter().zip(&x.weights) {
                        let weight = wx * wy;
                        if alpha_only {
                            acc[3] += LINEAR_BYTES[p[offset] as usize] * weight;
                            continue;
                        }
                        let a = map.alpha.map_or(255, |i| p[i]);
                        let rgba =
                            decode.pixel::<false>([p[offset], p[offset + 1], p[offset + 2], a]);
                        for i in 0..4 {
                            acc[i] += rgba[i] * weight;
                        }
                    }
                }
            }
            if alpha_only {
                for (byte, rgba) in dst.iter_mut().zip(&row) {
                    *byte = unit_byte(rgba[3]);
                }
            } else if stride == 4 {
                encode.write(&row, dst.as_chunks_mut::<4>().0, |dst, rgba| *dst = rgba);
            } else {
                encode.write(&row, dst.as_chunks_mut::<3>().0, |dst, [r, g, b, _]| *dst = [r, g, b]);
            }
        }
    };
    let mut png = Vec::new();
    encode_scanlines(map.info(right - left, bottom - top), &mut png, |stream| {
        write_preview_rows(stream, &ys, row_bytes, workers, render)
    })?;
    Ok(png)
}

#[test]
fn preview_bands_preserve_scanline_order_and_stop_on_write_failure() {
    const ROW: usize = 4096;
    let ys: Vec<_> = (0..205)
        .map(|start| Window { start, weights: vec![1.] })
        .collect();
    let render = |windows: &[Window<f32>], bytes: &mut [u8]| {
        for (window, row) in windows.iter().zip(bytes.chunks_exact_mut(ROW)) {
            row.fill(window.start as u8);
        }
    };
    let expected: Vec<_> = (0..ys.len() * ROW).map(|i| (i / ROW) as u8).collect();
    for workers in [1, 3] {
        let mut actual = Vec::new();
        write_preview_rows(&mut actual, &ys, ROW, workers, render).unwrap();
        assert!(actual == expected);
        let mut short = [0; ROW + 7];
        let error = write_preview_rows(&mut short.as_mut_slice(), &ys, ROW, workers, render)
            .unwrap_err();
        assert_eq!(error.kind(), std::io::ErrorKind::WriteZero);
    }
}

fn data_crop<const N: usize>(
    pixels: &[[u8; LIVE_STRIDE]], side: usize, offset: usize, target: [usize; 2], crop: [u32; 4],
) -> Vec<[u8; N]> {
    let rect = crop.map(|x| x as usize);
    let [left, top, right, bottom] = rect;
    let width = right - left;
    let height = bottom - top;
    let extract = |p: &[u8; LIVE_STRIDE]| std::array::from_fn(|k| p[offset + k]);
    // For large crops the full-size thumbnail has faster half-scale passes.
    if width * height * 2 <= target[0] * target[1] {
        return crate::bicubic_resize::bilinear_crop([side; 2], target, rect,
            |x, y| extract(&pixels[y * side + x]));
    }
    let src = pixels.iter().map(extract).collect();
    let mut result = crate::bicubic_resize::bilinear_thumbnail(src, [side; 2], target);
    if [width, height] != target {
        for y in top..bottom {
            let start = y * target[0] + left;
            result.copy_within(start..start + width, (y - top) * width);
        }
        result.truncate(width * height);
    }
    result
}

/// Keep UV coverage when changing aspect. A crop is expressed in output pixels.
pub fn preview_sized_png(
    side: u32,
    packed: &[u8],
    channel: &str,
    size: [u32; 2],
    crop: [u32; 4],
) -> Result<Vec<u8>> {
    if size == [side, side] {
        return preview_region_png(side, packed, channel, crop);
    }
    let [left, top, right, bottom] = crop;
    if !size.iter().all(|&n| (1..=side).contains(&n))
        || left >= right
        || top >= bottom
        || right > size[0]
        || bottom > size[1]
    {
        return Err("预览尺寸或区域无效".into());
    }
    let n = side as usize;
    let (pixels, tail) = packed.as_chunks::<LIVE_STRIDE>();
    if !PREVIEW_SIDES.contains(&n) || !tail.is_empty() || pixels.len() != n * n {
        return Err("预览像素不完整".into());
    }
    let map = ChannelPng::new(channel).ok_or("未知预览通道")?;
    let offset = map.source.live_start;
    let target = size.map(|v| v as usize);
    if map.source.srgb || channel == "alpha" {
        return resized_color_png(pixels, n, target, crop, &map);
    }
    let data = match map.format {
        ColorType::Rgb => {
            let mut result = data_crop::<3>(pixels, n, offset, target, crop);
            if channel == "normal" {
                for p in &mut result {
                    let [x, y, z] = p.map(|c| f32::from(c) * 2. - 255.);
                    let len = (x * x + y * y + z * z).sqrt();
                    *p = if len < 2. {
                        [128, 128, 255]
                    } else {
                        [x, y, z].map(|v| ((v / len + 1.) * 127.5).round() as u8)
                    };
                }
            }
            result.into_flattened()
        }
        _ => data_crop::<1>(pixels, n, offset, target, crop).into_flattened(),
    };
    let stride = map.format.samples();
    let mut png = Vec::new();
    encode_scanlines(map.info(right - left, bottom - top), &mut png, |stream| {
        for row in data.chunks_exact((right - left) as usize * stride) {
            stream.write_all(row)?;
        }
        Ok(())
    })?;
    Ok(png)
}

#[test]
fn preview_channels_skip_status_and_preserve_color_space_and_alpha() {
    use png::ColorType::{Grayscale, Rgb, Rgba};
    let pixel = [
        10, 20, 30, 40, 50, 7, 60, 70, 80, 90, 100, 110, 120, 130, 140,
    ];
    let frame = pixel.repeat(256 * 256);
    for (channel, kind, samples, srgb) in [
        ("color", Rgba, &[10, 20, 30, 130][..], true),
        ("metallic", Grayscale, &[40], false),
        ("roughness", Grayscale, &[50], false),
        ("normal", Rgb, &[60, 70, 80], false),
        ("height", Grayscale, &[90], false),
        ("emission", Rgb, &[100, 110, 120], true),
        ("alpha", Grayscale, &[130], false),
        ("ao", Grayscale, &[140], false),
    ] {
        let bytes = preview_channel_png(256, &frame, channel).unwrap();
        let mut reader = png::Decoder::new(std::io::Cursor::new(bytes))
            .read_info()
            .unwrap();
        assert_eq!(reader.info().srgb.is_some(), srgb, "{channel}");
        assert_eq!(reader.info().gama_chunk.map(|g| g.into_scaled()), (!srgb).then_some(100_000), "{channel}");
        let mut decoded = vec![0; reader.output_buffer_size().unwrap()];
        let info = reader.next_frame(&mut decoded).unwrap();
        assert_eq!(info.color_type, kind);
        assert_eq!(decoded, samples.repeat(256 * 256), "{channel}");
    }
    assert!(preview_channel_png(256, &frame, "invalid").is_err());
    assert!(preview_channel_png(512, &frame, "color").is_err());
    assert!(preview_channel_png(256, &frame[1..], "color").is_err());
}

#[test]
fn crop_uses_only_requested_texels_and_preserves_row_order() {
    let mut pixels = vec![[0; LIVE_STRIDE]; 256 * 256];
    for (i, pixel) in pixels.iter_mut().enumerate() {
        pixel[0] = (i % 256) as u8;
        pixel[1] = (i / 256) as u8;
        pixel[13] = 177;
    }
    let raw = pixels.as_flattened();
    let bytes = preview_region_png(256, raw, "color", [254, 1, 256, 3]).unwrap();
    let mut reader = png::Decoder::new(std::io::Cursor::new(bytes))
        .read_info()
        .unwrap();
    let mut out = [0; 16];
    let info = reader.next_frame(&mut out).unwrap();
    assert_eq!((info.width, info.height), (2, 2));
    assert_eq!(
        out,
        [254, 1, 0, 177, 255, 1, 0, 177, 254, 2, 0, 177, 255, 2, 0, 177]
    );
    for rect in [[0, 1, 0, 2], [0, 0, 1, 257], [4, 2, 1, 3]] {
        assert!(preview_region_png(256, raw, "alpha", rect).is_err());
    }
}

#[test]
fn resized_preview_preserves_faint_colors_and_filters_srgb_in_linear_light() {
    let sample = |pixels: &[[u8; LIVE_STRIDE]], channel| {
        let png = preview_sized_png(
            256,
            pixels.as_flattened(),
            channel,
            [128, 256],
            [60, 100, 61, 101],
        )
        .unwrap();
        let mut reader = png::Decoder::new(std::io::Cursor::new(png))
            .read_info()
            .unwrap();
        reader.next_row().unwrap().unwrap().data().to_vec()
    };
    let mut pixels = vec![[0; LIVE_STRIDE]; 256 * 256];
    for p in &mut pixels {
        p[..3].copy_from_slice(&[128, 32, 64]);
        p[13] = 1;
    }
    assert_eq!(sample(&pixels, "color"), [128, 32, 64, 1]);
    for (i, p) in pixels.iter_mut().enumerate() {
        let v = if i % 2 == 0 { 0 } else { 255 };
        p[..3].fill(v);
        p[10..13].fill(v);
        p[13] = 255;
    }
    assert_eq!(sample(&pixels, "color"), [188, 188, 188, 255]);
    assert_eq!(sample(&pixels, "emission"), [188, 188, 188]);
    for p in pixels.iter_mut().step_by(2) {
        p[13] = 0;
    }
    assert_eq!(sample(&pixels, "color"), [255, 255, 255, 128]);
}

#[test]
fn resized_color_crop_matches_the_full_preview_and_the_standalone_alpha() {
    let mut pixels = vec![[0; LIVE_STRIDE]; 256 * 256];
    for (i, p) in pixels.iter_mut().enumerate() {
        p[..3].copy_from_slice(&[40, 110, 189]);
        p[13] = ((i % 256 * 23 + i / 256 * 119) % 251) as u8;
    }
    let crop = [11, 3, 34, 4];
    let sample = |channel, rect| {
        let png = preview_sized_png(256, pixels.as_flattened(), channel, [77, 41], rect).unwrap();
        let mut reader = png::Decoder::new(std::io::Cursor::new(png)).read_info().unwrap();
        let mut result = vec![0; reader.output_buffer_size().unwrap()];
        reader.next_frame(&mut result).unwrap();
        result
    };
    let color = sample("color", crop);
    let full = sample("color", [0, 0, 77, 41]);
    assert_eq!(color, full[(3 * 77 + 11) * 4..(3 * 77 + 34) * 4]);
    let alpha: Vec<_> = color.chunks_exact(4).map(|pixel| pixel[3]).collect();
    assert_eq!(alpha, sample("alpha", crop));
}

#[test]
fn data_and_color_crops_keep_full_filter_coordinates() {
    let mut seed = 31u32;
    let pixels: Vec<_> = (0..256 * 256 * LIVE_STRIDE).map(|_| {
        seed = seed.wrapping_mul(1664525).wrapping_add(1013904223);
        (seed >> 24) as u8
    }).collect();
    for [w, h] in [[128, 128], [64, 256], [256, 64], [47, 29], [16, 119]] {
        for name in ["height", "normal", "color", "alpha", "emission"] {
            let sample = |rect| {
                let data = preview_sized_png(256, &pixels, name, [w, h], rect).unwrap();
                let mut reader = png::Decoder::new(std::io::Cursor::new(data)).read_info().unwrap();
                let mut bytes = vec![0; reader.output_buffer_size().unwrap()];
                reader.next_frame(&mut bytes).unwrap();
                bytes
            };
            let full = sample([0, 0, w, h]);
            let stride = ChannelPng::new(name).unwrap().format.samples();
            for crop in [[0, 0, 1, 1], [3, 4, 16, 11], [w - 9, h - 4, w, h], [1, 2, w, h]] {
                let [left, top, right, bottom] = crop.map(|n| n as usize);
                let expected: Vec<_> = full.chunks_exact(w as usize * stride)
                    .take(bottom).skip(top)
                    .flat_map(|row| &row[left * stride..right * stride])
                    .copied().collect();
                assert!(sample(crop) == expected, "{name} {w}x{h} {crop:?}");
            }
        }
    }
}
