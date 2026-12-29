//! Decode immutable project PNG assets into small, aspect-correct previews.

use crate::bicubic_resize::{fit_square, lanczos_rgba, premultiply, unpremultiply, windows, Kernel, Window};
use crate::document_png::{encode, encode_scanlines, open_png_with_alpha, open_raster, rgba8, RasterReader};
use png::{BitDepth, ColorType, DecodingError, Info};
use std::borrow::Cow;
use std::fs::File;
use std::io::{BufReader, Error, ErrorKind};
use std::path::Path;

const SIDE: usize = 128;
type Pixel = [u8; 4];

pub(crate) fn rows(
    png: &mut RasterReader, height: usize,
    mut row: impl FnMut(usize, &[u8]) -> Result<(), DecodingError>,
) -> Result<(), DecodingError> {
    let missing = || Error::new(ErrorKind::UnexpectedEof, "素材 PNG 像素数据不完整");
    if png.info().interlaced {
        let mut frame = vec![0; png.output_buffer_size().ok_or_else(missing)?];
        let stride = png.next_frame(&mut frame)?.line_size;
        for (y, bytes) in frame.chunks_exact(stride).enumerate() {
            row(y, bytes)?;
        }
    } else {
        for y in 0..height {
            row(y, png.next_row()?.ok_or_else(missing)?.data())?;
        }
    }
    png.finish()
}

// Preserve the existing post-resize color key convention for 8-bit assets.
// Other depths need the decoder's alpha before their samples lose precision.
fn byte_key(info: &Info<'_>) -> Option<[u8; 3]> {
    let key = info.trns.as_deref()?;
    match (info.color_type, info.bit_depth, key) {
        (ColorType::Rgb, BitDepth::Eight, [r, g, b]) => Some([*r, *g, *b]),
        (ColorType::Grayscale, BitDepth::Eight, [gray]) => Some([*gray; 3]),
        _ => None,
    }
}

fn pixel(format: (ColorType, BitDepth), row: &[u8], x: usize) -> Pixel {
    match format {
        (ColorType::Rgba, BitDepth::Eight) => rgba8::<4>(row, x),
        (ColorType::Rgb, BitDepth::Eight) => rgba8::<3>(row, x),
        (ColorType::GrayscaleAlpha, BitDepth::Eight) => rgba8::<2>(row, x),
        (ColorType::Grayscale, BitDepth::Eight) => rgba8::<1>(row, x),
        (ColorType::Grayscale, BitDepth::Sixteen) => [row[2 * x], row[2 * x], row[2 * x], 255],
        (ColorType::Rgba, BitDepth::Sixteen) => [row[8 * x], row[8 * x + 2], row[8 * x + 4], row[8 * x + 6]],
        (ColorType::Rgb, BitDepth::Sixteen) => [row[6 * x], row[6 * x + 2], row[6 * x + 4], 255],
        (ColorType::GrayscaleAlpha, BitDepth::Sixteen) => [row[4 * x], row[4 * x], row[4 * x], row[4 * x + 2]],
        _ => unreachable!("the PNG decoder expands palette and packed rows"),
    }
}

fn sample_axis(length: usize, target: usize) -> impl Iterator<Item = usize> {
    let scale = length as f64 / target as f64;
    (0..target).scan(-scale / 2.0, move |center, _| {
        *center += scale;
        Some((*center as usize).min(length - 1))
    })
}

fn nearest(
    png: &mut RasterReader, [width, height]: [usize; 2], [out_w, out_h]: [usize; 2],
) -> Result<Vec<Pixel>, DecodingError> {
    let format = png.output_color_type();
    let xs: Vec<_> = sample_axis(width, out_w).collect();
    let mut ys = sample_axis(height, out_h).peekable();
    let mut pixels = Vec::with_capacity(out_w * out_h);
    rows(png, height, |y, data| {
        if ys.next_if_eq(&y).is_some() {
            pixels.extend(xs.iter().map(|&x| pixel(format, data, x)));
        }
        Ok(())
    })?;
    Ok(pixels)
}

fn reduce(
    png: &mut RasterReader, [width, height]: [usize; 2], [out_w, out_h]: [usize; 2],
    [step_x, step_y]: [usize; 2], alpha: bool,
) -> Result<Vec<Pixel>, DecodingError> {
    let format = png.output_color_type();
    let mut output = Vec::with_capacity(out_w * out_h);
    let mut sums = vec![[0_u32; 4]; out_w];
    let read = if alpha {
        |format, data: &[u8], x| premultiply(pixel(format, data, x))
    } else {
        |format, data: &[u8], x| {
            let [r, g, b, _] = pixel(format, data, x);
            [r, g, b, 255]
        }
    };
    rows(png, height, |y, data| {
        for (i, sum) in sums.iter_mut().enumerate() {
            for x in i * step_x..width.min((i + 1) * step_x) {
                let sample = read(format, data, x);
                for channel in 0..4 {
                    sum[channel] += u32::from(sample[channel]);
                }
            }
        }
        let end = y + 1;
        if end % step_y == 0 || end == height {
            let block_height = (y % step_y + 1) as u32;
            output.extend(sums.iter_mut().enumerate().map(|(i, sum)| {
                let count = block_height * step_x.min(width - i * step_x) as u32;
                let multiplier = ((1_u32 << 24) as f32 / count as f32) as u64;
                std::mem::take(sum).map(|total| ((u64::from(total + count / 2) * multiplier) >> 24) as u8)
            }));
        }
        Ok(())
    })?;
    Ok(output)
}

fn gray16(png: &mut RasterReader, [width, height]: [usize; 2], target: [usize; 2]) -> Result<Vec<Pixel>, DecodingError> {
    fn apply(window: &Window<f64>, row: &[u16]) -> u16 {
        window.weights.iter().zip(&row[window.start..])
            .map(|(&weight, &value)| f64::from(value) * weight)
            .sum::<f64>().round() as u16
    }
    let [out_w, out_h] = target;
    let x = windows(width, out_w, 0.0, width as f32, Kernel::Lanczos, |w| w);
    let y = windows(height, out_h, 0.0, height as f32, Kernel::Lanczos, |w| w);
    // Preserve the two pass order and u16 rounding. Accumulate each vertical
    // window in scanline order without retaining a full 8K plane.
    let vertical_first = height - out_h > 2 * (width - out_w);
    let stride = if vertical_first { width } else { out_w };
    let mut sums = vec![vec![0_f64; stride]; out_h];
    let mut line = vec![0_u16; width];
    let mut reduced = Vec::with_capacity(out_w);
    let mut first = 0;
    rows(png, height, |row, data| {
        for (v, bytes) in line.iter_mut().zip(data.chunks_exact(2)) {
            *v = u16::from_be_bytes([bytes[0], bytes[1]]);
        }
        let source = if vertical_first {
            &line
        } else {
            reduced.clear();
            reduced.extend(x.iter().map(|window| apply(window, &line)));
            &reduced
        };
        for (window, sum) in y[first..].iter().zip(&mut sums[first..]) {
            if window.start > row { break; }
            let Some(&weight) = window.weights.get(row - window.start) else {
                first += 1;
                continue;
            };
            for (total, &v) in sum.iter_mut().zip(source) {
                *total += f64::from(v) * weight;
            }
        }
        Ok(())
    })?;
    let gray = |v: u16| {
        let v = v.min(255) as u8;
        [v, v, v, 255]
    };
    let mut scaled = Vec::with_capacity(out_w * out_h);
    for sum in sums {
        let rounded = sum.into_iter().map(|v| v.round() as u16);
        if vertical_first {
            line.clear();
            line.extend(rounded);
            scaled.extend(x.iter().map(|window| gray(apply(window, &line))));
        } else {
            scaled.extend(rounded.map(gray));
        }
    }
    Ok(scaled)
}

// Color and emissive pages use the same sRGB transfer and fractional
// texel footprints as GLB delivery. Reading one source row at a time only
// requires one output scanline of floating-point accumulators.
pub fn asset_color_page(path: &Path, side: usize) -> Result<Vec<u8>, Box<dyn std::error::Error>> {
    use crate::color_pixels::{texture_footprint, SRGB_BYTES, SRGB_QUANTIZATION};
    let mut png = open_raster(path)?;
    let [width, height] = crate::glb_image::checked_size(png.info().width, png.info().height)?;
    if !(1..=4096).contains(&side) {
        return Err("无效的材质预览尺寸".into());
    }
    let [w, h] = [width.min(side), height.min(side)];
    let format = png.output_color_type();
    let mut output = Vec::new();
    let mut info = Info::with_size(w as u32, h as u32);
    info.color_type = ColorType::Rgb;
    encode_scanlines(info, &mut output, |stream| {
        let mut line = vec![[0_u8; 3]; w];
        if [w, h] == [width, height] {
            // No averaging: keep the original RGB, including fully hidden color.
            return rows(&mut png, height, |_, row| {
                if format == (ColorType::Rgb, BitDepth::Eight) {
                    stream.write_all(row)?;
                } else {
                    for (x, rgb) in line.iter_mut().enumerate() {
                        let [r, g, b, _] = pixel(format, row, x);
                        *rgb = [r, g, b];
                    }
                    stream.write_all(line.as_flattened())?;
                }
                Ok(())
            }).map_err(Error::other);
        }
        let mut sums = vec![[0.; 3]; w];
        let table = &*SRGB_BYTES;
        let total = (width * height) as f64 * 255.;
        // The horizontal coverage is identical on every row.
        let columns: Vec<_> = (0..w).map(|ox| texture_footprint(ox, width, w).collect::<Vec<_>>()).collect();
        rows(&mut png, height, |y, row| {
            // A scanline can contribute to two output rows.
            for (oy, wy) in texture_footprint(y, h, height) {
                for (column, sum) in columns.iter().zip(&mut sums) {
                    for &(x, wx) in column {
                        let sample = pixel(format, row, x);
                        let weight = wx * wy * 255.;
                        for c in 0..3 {
                            sum[c] += f64::from(table[sample[c] as usize]) * weight;
                        }
                    }
                }
                if (oy + 1) * height <= (y + 1) * h {
                    for (rgb, sum) in line.iter_mut().zip(&mut sums) {
                        *rgb = std::mem::take(sum).map(|v| SRGB_QUANTIZATION.byte((v / total) as f32));
                    }
                    stream.write_all(line.as_flattened())?;
                }
            }
            Ok(())
        }).map_err(Error::other)
    })?;
    Ok(output)
}

pub fn asset_thumbnail(path: &Path) -> Result<Vec<u8>, Box<dyn std::error::Error>> {
    thumbnail(path, Preview::Artwork)
}

// Independent material maps store opacity separately. Drop A before
// filtering so hidden RGB does not disappear in the distant tile sheet.
pub fn asset_rgb_thumbnail(path: &Path) -> Result<Vec<u8>, Box<dyn std::error::Error>> {
    thumbnail(path, Preview::Rgb)
}

pub fn asset_red_thumbnail(path: &Path) -> Result<Vec<u8>, Box<dyn std::error::Error>> {
    thumbnail(path, Preview::Red)
}

enum Preview { Artwork, Rgb, Red }

fn thumbnail(path: &Path, preview: Preview) -> Result<Vec<u8>, Box<dyn std::error::Error>> {
    let rgb = !matches!(preview, Preview::Artwork);
    let mut png = open_png_with_alpha(BufReader::new(File::open(path)?), !rgb)?;
    let info = png.info();
    // Project PNGs are limited by asset import to 8192 pixels on either axis.
    if info.width == 0 || info.height == 0 || info.width > 8192 || info.height > 8192 {
        return Err("素材 PNG 尺寸无效".into());
    }
    let size = [info.width as usize, info.height as usize];
    let target = fit_square(size, SIDE);
    let key = byte_key(info);
    let gray = info.color_type == ColorType::Grayscale;
    let format = png.output_color_type();
    let has_alpha = !rgb && key.is_none() && matches!(format.0, ColorType::Rgba | ColorType::GrayscaleAlpha);
    let palette = info.color_type == ColorType::Indexed;
    let gray_16 = format == (ColorType::Grayscale, BitDepth::Sixteen);
    let nearest_only = palette || gray && info.bit_depth == BitDepth::One;
    let mut pixels = if gray_16 && !rgb {
        gray16(&mut png, size, target)?
    } else if target == size || nearest_only {
        nearest(&mut png, size, target)?
    } else {
        // Average whole blocks first, then resample the fractional extent.
        // Only the reduced image is kept for ordinary non-interlaced assets.
        let steps = std::array::from_fn(|i| (size[i] / (2 * target[i])).max(1));
        let reduced = std::array::from_fn(|i| size[i].div_ceil(steps[i]));
        let source = reduce(&mut png, size, reduced, steps, has_alpha)?;
        let extent = [0., 0., size[0] as f32 / steps[0] as f32, size[1] as f32 / steps[1] as f32];
        let mut preview = lanczos_rgba(&source, reduced, target, extent);
        if has_alpha {
            for pixel in &mut preview {
                *pixel = unpremultiply(*pixel);
            }
        }
        preview
    };
    if matches!(preview, Preview::Red) {
        pixels.iter_mut().for_each(|p| *p = [p[0], p[0], p[0], 255]);
    } else if rgb {
        pixels.iter_mut().for_each(|pixel| pixel[3] = 255);
    } else if let Some(key) = key {
        for [r, g, b, a] in &mut pixels {
            *a = if key == [*r, *g, *b] { 0 } else { 255 };
        }
    }
    let [width, height] = target;
    let mut info = Info::with_size(width as u32, height as u32);
    info.color_type = ColorType::Rgba;
    if !rgb {
        info.icc_profile = png.info().icc_profile.as_deref().map(Cow::Borrowed);
    }
    let bytes = pixels.as_flattened();
    Ok(encode(info, false, |y| &bytes[y * width * 4..(y + 1) * width * 4])?)
}
