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

fn original(
    input: &DocumentInput,
    raw: &Value,
    frame: [f64; 4],
    size: [usize; 2],
) -> Result<Option<(i32, i32, Vec<u8>, [u32; 2])>> {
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
    let bytes = crate::feather_mask::Bitmap::original(&mut reader, raster)?;
    Ok(Some((
        x(l).round() as i32,
        y(t).round() as i32,
        bytes,
        [width, height],
    )))
}

fn coverage(
    input: &DocumentInput,
    image: &Value,
    raw: &Value,
    [x, y, w, h]: [f64; 4],
    size: [usize; 2],
) -> Result<Vec<u8>> {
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
                let mut bytes = vec![255; width * height];
                if let Some(mask) = mask {
                    framed_document::quantize_mask(
                        mask,
                        side,
                        size,
                        [x as usize, y as usize],
                        &mut bytes,
                        |p, v| *p = v,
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
    Ok(pixels.into_iter().map(|pixel| pixel[0]).collect())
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
    let pixels = coverage(input, image, raw, frame, size)?;
    let [w, h] = size.map(|d| d as u32);
    let info = document_png::document_png_info(w, h, png::ColorType::Grayscale, 0, &[]);
    document_png::encode_scanlines(info, &mut out, |stream| stream.write_all(&pixels))?;
    Ok(out.flush()?)
}

// PSD defines the area outside a mask by its default byte. Only generated
// masks may omit that constant border. Imported coverage retains its authored
// position and dimensions, even if transparent or beyond the artboard.
fn compact(
    mut pixels: Vec<u8>,
    [width, height]: [usize; 2],
    base: f64,
) -> (i32, i32, Vec<u8>, [u32; 2]) {
    let default = if base < 0.5 { 0 } else { 255 };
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
    let (size, frame) = drawing_canvas(image)?;
    let enabled = raw["maskEnabled"] == true;
    let base = raw["maskBase"].as_f64().unwrap_or(1.0);
    let density = raw["maskDensity"].as_f64().unwrap_or(1.0);
    let feather = raw["maskFeather"].as_f64().unwrap_or(0.) * size[0] as f64 / frame[2];
    raw["maskDensity"] = Value::from(1.);
    raw["maskFeather"] = Value::from(0.);
    let (x, y, pixels, [w, h]) = match original(input, raw, frame, size)? {
        Some(direct) => direct,
        None => compact(coverage(input, image, raw, frame, size)?, size, base),
    };
    // Match the PSD reader's combined mask and color pixel budget before
    // the encoder expands grayscale inputs into per-layer RGBA buffers.
    *remaining = remaining
        .checked_sub(u64::from(w) * u64::from(h))
        .ok_or("分层图像及蒙版占用过大，请减少导出图层或缩小副本尺寸")?;
    let file = format!("mask-{index:04}.png");
    let mut out = BufWriter::new(File::create_new(dir.join(&file))?);
    let info = document_png::document_png_info(w, h, png::ColorType::Grayscale, 0, &[]);
    document_png::encode_scanlines(info, &mut out, |stream| stream.write_all(&pixels))?;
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
    use super::compact;

    #[test]
    fn compact_preserves_both_default_colors_and_fractional_samples() {
        for default in [0_u8, 255] {
            let base = f64::from(default) / 255.;
            let mut full = vec![default; 90];
            assert_eq!(
                compact(full.clone(), [10, 9], base),
                (0, 0, vec![default], [1, 1])
            );
            full[43] = 193;
            full[65] = 27;
            full[75] = 255 - default;
            let (x, y, pixels, [w, h]) = compact(full.clone(), [10, 9], base);
            assert_eq!((x, y, w, h), (2, 3, 5, 6));
            let mut restored = vec![default; 90];
            for (i, row) in pixels.chunks_exact(w as usize).enumerate() {
                let index = (y as usize + i) * 10 + x as usize;
                restored[index..index + row.len()].copy_from_slice(row);
            }
            assert_eq!(full, restored);
            full[0] = 255 - default;
            full[89] = 255 - default;
            assert_eq!(compact(full.clone(), [10, 9], base), (0, 0, full, [10, 9]));
        }
    }
}
