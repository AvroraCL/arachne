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

pub(super) fn has_mask(raw: &Value) -> bool {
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

pub(super) fn separate(
    dir: &Path,
    index: usize,
    input: &DocumentInput,
    raw: &mut Value,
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
        None => (
            0,
            0,
            coverage(input, image, raw, frame, size)?,
            size.map(|d| d as u32),
        ),
    };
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
