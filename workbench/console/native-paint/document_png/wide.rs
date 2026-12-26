//! Decode straight 16-bit placed PNGs before blending into working pixels.
//! Keep color conversion at original depth, including when only a source
//! window of an existing (unconverted) project asset is required.
use super::*;
use crate::drawing_scratch::Pixel;
use crate::icc_pixels::png16_transform;
use crate::transfer::WorkingTransfer;

pub(super) fn transform(
    info: &Info<'_>,
    space: &str,
    authored: bool,
    input: ColorType,
    color: &RasterColor<'_, '_>,
) -> Result<Option<(ColorType, crate::icc::Transform8)>, Box<dyn std::error::Error>> {
    let gray = matches!(input, ColorType::Grayscale | ColorType::GrayscaleAlpha);
    // Respect the strip decoder's unchanged path for aligned inputs. When a
    // transform is required, select a Gray source, just as Open Image does.
    let source = if gray
        && color.conversion.is_some()
        && !authored
        && info.icc_profile.is_none()
        && info.coding_independent_code_points.is_none()
    {
        let name =
            if info.gama_chunk.is_some_and(|g| g.into_scaled() == 100_000) && info.srgb.is_none() {
                "gray-linear"
            } else {
                "gray-g22"
            };
        (name != space).then_some(profile_bytes(name)?)
    } else {
        color.conversion.map(|(source, _)| source)
    };
    source
        .map(|profile| png16_transform(profile, space, input))
        .transpose()
}

pub(super) fn plane(
    mut reader: RasterReader,
    space: &str,
    authored: bool,
    crop: [u32; 4],
    bottom_up: bool,
) -> Result<([usize; 2], Vec<Pixel>), Box<dyn std::error::Error>> {
    let info = reader.info();
    let [width, height] = crate::glb_image::checked_size(info.width, info.height)?;
    let [x, y, w, h] = crop.map(|n| n as usize);
    let (input, depth) = reader.output_color_type();
    let color = raster_color(info, space, authored)?;
    let transform = transform(info, space, authored, input, &color)?;
    let decode = WorkingTransfer::new(if transform.is_some() {
        space
    } else {
        color.transfer
    });
    let step = input.samples() * 2;
    let output = transform
        .as_ref()
        .map_or(step, |(format, _)| format.samples() * 2);
    let mut converted = transform.as_ref().map(|_| vec![0; output * w]);
    let key = if matches!(input, ColorType::Rgb | ColorType::Grayscale) {
        info.trns.as_deref().map(ToOwned::to_owned)
    } else {
        None
    };
    if depth != BitDepth::Sixteen || x + w > width || y + h > height {
        return Err("16 位 PNG 取样范围无效".into());
    }
    let mut pixels = Vec::new();
    pixels.try_reserve_exact(w * h)?;
    let mut append = |row: &[u8]| {
        let row = &row[x * step..(x + w) * step];
        let result = if let (Some((_, cms)), Some(out)) = (&transform, &mut converted) {
            cms.transform_pixels(row, out);
            &out[..]
        } else {
            row
        };
        for (i, p) in result.chunks_exact(output).enumerate() {
            pixels.push(if key.as_deref() == Some(&row[i * step..(i + 1) * step]) {
                [0.; 4]
            } else {
                strips::wide_pixel(p, &decode)
            });
        }
    };
    if info.interlaced {
        let mut frame = Vec::new();
        let len = width * height * step;
        frame.try_reserve_exact(len)?;
        frame.resize(len, 0);
        reader.next_frame(&mut frame)?;
        for row in frame.chunks_exact(width * step).skip(y).take(h) {
            append(row);
        }
    } else {
        for line in 0..height {
            let row = reader.next_row()?.ok_or("16 位 PNG 不完整")?;
            if (y..y + h).contains(&line) {
                append(row.data());
            }
        }
    }
    reader.finish()?;
    if pixels.len() != w * h {
        return Err("16 位 PNG 无效".into());
    }
    if bottom_up {
        for row in 0..h / 2 {
            let (top, bottom) = pixels.split_at_mut((h - 1 - row) * w);
            top[row * w..(row + 1) * w].swap_with_slice(&mut bottom[..w]);
        }
    }
    Ok(([w, h], pixels))
}
