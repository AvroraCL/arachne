//! Export a separate monochrome PSD channel. Unedited imported masks keep
//! their original bounds, including any pixels beyond the artboard.
use super::{Mask, Result};
use crate::document_raster::{
    drawing_canvas, render_mask_preview, with_layer_mask, DocumentInput, OutputFrame,
};
use crate::{document_png, framed_document};
use serde::Deserialize;
use serde_json::Value;
use std::{
    fs::File,
    io::{BufWriter, Write},
    path::Path,
};

type Plane<const N: usize> = (i32, i32, Vec<[u8; N]>, [u32; 2]);

fn original<const N: usize>(
    input: &DocumentInput,
    raw: &Value,
    frame: [f64; 4],
    size: [usize; 2],
) -> Result<Option<Plane<N>>> {
    let raster = &raw["maskRaster"];
    if raster.is_null()
        || raw["maskStrokes"].as_array().is_some_and(|s| !s.is_empty())
        || !raw["maskGradient"].is_null()
        || !raw["maskTransform"].is_null()
        || !raw["maskWarpSteps"].is_null()
    {
        return Ok(None);
    }
    let id = raster["asset"].as_str().ok_or("缺少蒙版底图")?;
    let mut reader = document_png::open_raster(input.assets.get(id).ok_or("蒙版素材不存在")?)?;
    let (width, height) = reader.info().size();
    super::check_size(width, height)?;
    let [l, t, r, b] = <[f64; 4]>::deserialize(&raster["rect"])?;
    let x = |u: f64| (u * 4096. - frame[0]) * size[0] as f64 / frame[2];
    let y = |v: f64| (v * 4096. - frame[1]) * size[1] as f64 / frame[3];
    let exact = |a: f64, b: f64| (a - b).abs() < 1e-6;
    if !exact(x(l), x(l).round())
        || !exact(y(t), y(t).round())
        || !exact(x(r) - x(l), f64::from(width))
        || !exact(y(b) - y(t), f64::from(height))
    {
        return Ok(None);
    }
    let bytes = crate::feather_mask::Bitmap::original_samples(&mut reader, raster)?;
    Ok(Some((
        x(l).round() as i32,
        y(t).round() as i32,
        bytes,
        [width, height],
    )))
}

fn coverage<const N: usize>(
    input: &DocumentInput,
    image: &Value,
    raw: &Value,
    [x, y, w, h]: [f64; 4],
    size: [usize; 2],
) -> Result<Vec<[u8; N]>> {
    let [width, height] = size;
    let density = if width.max(height) > 4096 { 2.0 } else { 1.0 };
    let (x, y) = (x * density, y * density);
    if w * density == width as f64
        && h * density == height as f64
        && x.fract() == 0.
        && y.fract() == 0.
    {
        let side = 4096 * density as usize;
        if x >= 0. && y >= 0. && x as usize + width <= side && y as usize + height <= side {
            return with_layer_mask(raw, &input.assets, side, |mask| {
                let mut bytes = vec![[255; N]; width * height];
                if let Some(mask) = mask {
                    framed_document::sample_mask(
                        mask,
                        side,
                        size,
                        [x as usize, y as usize],
                        &mut bytes,
                        |p, v| {
                            if N == 2 {
                                let value = (v.clamp(0., 1.) * 65535.).round_ties_even() as u16;
                                p.copy_from_slice(&value.to_be_bytes());
                            } else {
                                p[0] = crate::color_pixels::unit_byte(v);
                            }
                        },
                    );
                }
                Ok(bytes)
            });
        }
    }
    // A previously cropped / resampled document uses the same frame plan as F.
    let id = raw["id"].as_str().ok_or("缺少图层标识")?;
    let mut single = serde_json::json!({"width":width,"height":height,"colorSpace":image["colorSpace"],"layers":[raw]});
    if let Some(frame) = image.get("frame") {
        single["frame"] = frame.clone();
    }
    let pixels = render_mask_preview(&single, &input.assets, OutputFrame::Canvas, id)?;
    Ok(pixels.into_iter().map(|pixel| [pixel[0]; N]).collect())
}

fn has_mask(raw: &Value) -> bool {
    raw["maskEnabled"] == true
        || raw["maskStrokes"].is_array()
        || raw["maskGradient"].is_object()
        || raw["maskRaster"].is_object()
}

/// Export the same coverage seen in the mask view. Visibility of the layer
/// and temporary disabling of its mask do not change the editable data.
pub(crate) fn write_mask_export(
    input: &DocumentInput,
    layer_id: &str,
    mut out: impl Write,
) -> Result<()> {
    let image = input
        .embedded_documents
        .get(&input.image_document_id)
        .ok_or("找不到图像文档")?;
    let raw = image["layers"]
        .as_array()
        .and_then(|layers| {
            layers
                .iter()
                .find(|layer| layer["id"] == layer_id && has_mask(layer))
        })
        .ok_or("请选择带蒙版的图层")?;
    let (size, frame) = drawing_canvas(image)?;
    let extent = size.map(|d| d as u32);
    if image["bitDepth"] == 16 {
        let direct = raw["maskFeather"].as_f64().unwrap_or(0.) == 0.
            && raw["maskDensity"].as_f64().unwrap_or(1.) == 1.;
        if let Some(plane) = if direct {
            original::<2>(input, raw, frame, size)?
        } else {
            None
        } {
            let default = raw["maskBase"].as_f64().unwrap_or(1.);
            write_original(&mut out, extent, plane, default)?;
        } else {
            write_grayscale(
                &mut out,
                extent,
                &coverage::<2>(input, image, raw, frame, size)?,
            )?;
        }
    } else {
        write_grayscale(
            &mut out,
            extent,
            &coverage::<1>(input, image, raw, frame, size)?,
        )?;
    }
    Ok(out.flush()?)
}

// Imported masks can be offset or extend outside a cropped board. Emit
// clipped native rows directly, without a second 128 MiB plane for 8K.
fn write_original(
    out: impl Write,
    [w, h]: [u32; 2],
    (x, y, samples, [sw, sh]): Plane<2>,
    base: f64,
) -> Result<()> {
    let mut info = document_png::document_png_info(w, h, png::ColorType::Grayscale, 0, &[]);
    info.bit_depth = png::BitDepth::Sixteen;
    let default = ((base.clamp(0., 1.) * 65535.).round_ties_even() as u16).to_be_bytes();
    let mut row = vec![default; w as usize];
    let left = x.clamp(0, w as i32) as usize;
    let right = x.saturating_add(sw as i32).clamp(0, w as i32) as usize;
    document_png::encode_scanlines(info, out, |stream| {
        for j in 0..h {
            let sy = (j as i32).saturating_sub(y);
            if left < right && (0..sh as i32).contains(&sy) {
                let start = sy as usize * sw as usize + (left as i32 - x) as usize;
                row[left..right].copy_from_slice(&samples[start..start + right - left]);
            } else if sy == sh as i32 {
                row.fill(default);
            }
            stream.write_all(row.as_flattened())?;
        }
        Ok(())
    })?;
    Ok(())
}

fn write_grayscale<const N: usize>(
    out: impl Write,
    [w, h]: [u32; 2],
    pixels: &[[u8; N]],
) -> Result<()> {
    let mut info = document_png::document_png_info(w, h, png::ColorType::Grayscale, 0, &[]);
    if N == 2 {
        info.bit_depth = png::BitDepth::Sixteen;
    }
    document_png::encode_scanlines(info, out, |stream| stream.write_all(pixels.as_flattened()))?;
    Ok(())
}

// PSD defines the area outside a mask by its default byte. Only generated
// masks may omit that constant border. Imported coverage retains its authored
// position and dimensions, even if transparent or beyond the artboard.
fn compact<T: Copy + PartialEq>(
    mut pixels: Vec<T>,
    [width, height]: [usize; 2],
    default: T,
) -> (i32, i32, Vec<T>, [u32; 2]) {
    let (mut left, mut top, mut right, mut bottom) = (width, height, 0, 0);
    for (y, row) in pixels.chunks_exact(width).enumerate() {
        if let Some(first) = row.iter().position(|&p| p != default) {
            left = left.min(first);
            top = top.min(y);
            right = right.max(row.iter().rposition(|&p| p != default).unwrap() + 1);
            bottom = y + 1;
        }
    }
    if right == 0 {
        return (0, 0, vec![default], [1, 1]);
    }
    // Keep a one-sample border for bilinear mask transforms on re-import.
    let x = left.saturating_sub(1);
    let y = top.saturating_sub(1);
    let w = (right + 1).min(width) - x;
    let h = (bottom + 1).min(height) - y;
    if w != width || h != height {
        for row in 0..h {
            let start = (row + y) * width + x;
            pixels.copy_within(start..start + w, row * w);
        }
        pixels.truncate(w * h);
    }
    (x as i32, y as i32, pixels, [w as u32, h as u32])
}

pub(super) fn separate(
    dir: &Path,
    index: usize,
    input: &DocumentInput,
    raw: &mut Value,
    remaining: &mut u64,
) -> Result<Option<Mask>> {
    if !has_mask(raw) {
        return Ok(None);
    }
    let image = &input.embedded_documents[&input.image_document_id];
    if image["bitDepth"] == 16 {
        separate_depth::<2>(dir, index, input, raw, remaining)
    } else {
        separate_depth::<1>(dir, index, input, raw, remaining)
    }
}

fn separate_depth<const N: usize>(
    dir: &Path,
    index: usize,
    input: &DocumentInput,
    raw: &mut Value,
    remaining: &mut u64,
) -> Result<Option<Mask>> {
    let image = &input.embedded_documents[&input.image_document_id];
    let (size, frame) = drawing_canvas(image)?;
    let enabled = raw["maskEnabled"] == true;
    let base = raw["maskBase"].as_f64().unwrap_or(1.0);
    let density = raw["maskDensity"].as_f64().unwrap_or(1.0);
    let feather = raw["maskFeather"].as_f64().unwrap_or(0.) * size[0] as f64 / frame[2];
    raw["maskDensity"] = Value::from(1.);
    raw["maskFeather"] = Value::from(0.);
    let (x, y, pixels, [w, h]) = match original::<N>(input, raw, frame, size)? {
        Some(direct) => direct,
        None => compact(
            coverage(input, image, raw, frame, size)?,
            size,
            [if base < 0.5 { 0 } else { 255 }; N],
        ),
    };
    // Match the PSD reader's combined mask and color pixel budget before
    // the encoder expands grayscale inputs into per-layer RGBA buffers.
    *remaining = remaining
        .checked_sub(u64::from(w) * u64::from(h))
        .ok_or("分层图像及蒙版占用过大，请减少导出图层或缩小副本尺寸")?;
    let file = format!("mask-{index:04}.png");
    let mut out = BufWriter::new(File::create_new(dir.join(&file))?);
    write_grayscale(&mut out, [w, h], &pixels)?;
    out.flush()?;
    // Mask remains attached to the exported layer, never multiplied twice.
    raw["maskEnabled"] = Value::Bool(false);
    Ok(Some(Mask {
        file,
        x,
        y,
        enabled,
        base,
        density,
        feather,
    }))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::{fs, io::Cursor};

    fn decode(bytes: Vec<u8>) -> Result<Vec<u8>> {
        let mut reader = document_png::open_png(Cursor::new(bytes))?;
        assert_eq!(
            reader.output_color_type(),
            (png::ColorType::Grayscale, png::BitDepth::Sixteen)
        );
        let mut pixels = vec![0; reader.output_buffer_size().unwrap()];
        reader.next_frame(&mut pixels)?;
        Ok(pixels)
    }

    #[test]
    fn clipped_rows_preserve_native_codes_and_restore_default() -> Result<()> {
        let mut bytes = Vec::new();
        let samples = (1u16..=6).map(u16::to_be_bytes).collect();
        write_original(&mut bytes, [3, 4], (-1, 1, samples, [3, 2]), 1.)?;
        let expected = [
            65535u16, 65535, 65535, 2, 3, 65535, 5, 6, 65535, 65535, 65535, 65535,
        ];
        assert_eq!(
            decode(bytes)?,
            expected.map(u16::to_be_bytes).as_flattened()
        );
        Ok(())
    }

    #[test]
    fn editable_and_original_masks_retain_every_gray_code() -> Result<()> {
        let dir = std::env::temp_dir().join(format!("mask-{}", uuid::Uuid::new_v4()));
        fs::create_dir(&dir)?;
        let path = dir.join("source.png");
        let samples = (0u16..=u16::MAX).map(u16::to_be_bytes).collect::<Vec<_>>();
        write_grayscale(File::create_new(&path)?, [256, 256], &samples)?;
        let mut raw = json!({"id":"ink","kind":"pixel","maskEnabled":false,"maskBase":0,
            "maskRaster":{"asset":"mask","rect":[0.46875,0.46875,0.53125,0.53125]}});
        let input: DocumentInput = serde_json::from_value(json!({
            "imageDocumentId":"board","assets":{"mask":path},"paint":{"imageDocuments":{}},
            "embeddedDocuments":{"board":{"width":256,"height":256,"bitDepth":16,"colorSpace":"srgb","layers":[raw]}}
        }))?;
        let mut bytes = Vec::new();
        write_mask_export(&input, "ink", &mut bytes)?;
        let image = &input.embedded_documents["board"];
        let (size, frame) = drawing_canvas(image)?;
        let composited = coverage::<2>(&input, image, &raw, frame, size)?;
        let mut budget = 65536;
        let mask = separate(&dir, 0, &input, &mut raw, &mut budget)?.unwrap();
        let separated = fs::read(dir.join(mask.file))?;
        fs::remove_dir_all(dir)?;
        assert!(decode(bytes)? == samples.as_flattened());
        assert!(decode(separated)? == samples.as_flattened());
        assert!(composited == samples);
        assert_eq!(budget, 0);
        Ok(())
    }

    #[test]
    fn compact_preserves_both_default_colors_and_fractional_samples() {
        for default in [0_u8, 255] {
            let mut full = vec![default; 90];
            assert_eq!(
                compact(full.clone(), [10, 9], default),
                (0, 0, vec![default], [1, 1])
            );
            full[43] = 193;
            full[65] = 27;
            full[75] = 255 - default;
            let (x, y, pixels, [w, h]) = compact(full.clone(), [10, 9], default);
            assert_eq!((x, y, w, h), (2, 3, 5, 6));
            let mut restored = vec![default; 90];
            for (i, row) in pixels.chunks_exact(w as usize).enumerate() {
                let index = (y as usize + i) * 10 + x as usize;
                restored[index..index + row.len()].copy_from_slice(row);
            }
            assert_eq!(full, restored);
            full[0] = 255 - default;
            full[89] = 255 - default;
            assert_eq!(
                compact(full.clone(), [10, 9], default),
                (0, 0, full, [10, 9])
            );
        }
    }
}
