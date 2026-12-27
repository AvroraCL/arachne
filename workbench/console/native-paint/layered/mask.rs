//! Export a separate monochrome PSD channel. Unedited imported masks keep
//! their original bounds, including any pixels beyond the artboard.
use super::{Mask, Result};
use crate::bicubic_resize::PreviewFrame;
use crate::document_raster::{
    drawing_canvas, render_mask_preview, with_layer_mask, DocumentInput, OutputFrame,
};
use crate::feather_mask::DrawingMask;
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

fn gray<const N: usize>(v: f32) -> [u8; N] {
    let mut pixel = [0; N];
    if N == 2 {
        // Same final quantization as document_raster::precision::Encoder.
        let value = (f64::from(v.clamp(0., 1.)) * 65535.).round() as u16;
        pixel.copy_from_slice(&value.to_be_bytes());
    } else {
        pixel[0] = crate::color_pixels::unit_byte(v);
    }
    pixel
}

fn mask_frame(bounds: [f64; 4], size: [usize; 2]) -> Result<(usize, PreviewFrame)> {
    let side = if size[0].max(size[1]) > 4096 {
        8192
    } else {
        4096
    };
    let frame = PreviewFrame::for_document([side; 2], size, bounds, 4096, Some(size), None)
        .ok_or("蒙版输出范围无效")?;
    Ok((side, frame))
}

// Like precision::encode_region, interpolate on the floating-point editing
// grid before encoding. Avoid an extra 8K coverage raster for PNG export.
fn rows<const N: usize>(
    mask: Option<&DrawingMask>,
    side: usize,
    frame: &PreviewFrame,
    mut emit: impl FnMut(&[[u8; N]]) -> std::io::Result<()>,
) -> std::io::Result<()> {
    let [width, height] = frame.target;
    let [left, top] = frame.origin;
    if !frame.resize || mask.is_none() {
        let count = (65536 / width).min(height);
        let mut buffer = vec![[255; N]; width * count];
        for y in (0..height).step_by(count) {
            let n = count.min(height - y);
            let tile = &mut buffer[..width * n];
            if let Some(mask) = mask {
                framed_document::sample_mask(
                    mask,
                    side,
                    [width, n],
                    [left, top + y],
                    tile,
                    |p, v| *p = gray(v),
                );
            }
            emit(tile)?;
        }
        return Ok(());
    }
    let [sw, sh] = frame.shape;
    let [a, b, c, d] = frame.region;
    let axis = |i: usize, n: usize, dim: usize, start: f32, end: f32| {
        let x =
            ((i as f32 + 0.5) * (end - start) / n as f32 + start - 0.5).clamp(0., (dim - 1) as f32);
        (x as usize, (x as usize + 1).min(dim - 1), x.fract())
    };
    let xs: Vec<_> = (0..width).map(|x| axis(x, width, sw, a, c)).collect();
    let mut cache = [vec![0.; sw], vec![0.; sw]];
    let mut tags = [usize::MAX; 2];
    let mut encoded = vec![[0; N]; width];
    for y in 0..height {
        let (lo, hi, fy) = axis(y, height, sh, b, d);
        for sy in [lo, hi] {
            let slot = sy % 2;
            if tags[slot] != sy {
                framed_document::sample_mask(
                    mask.unwrap(),
                    side,
                    [sw, 1],
                    [left, top + sy],
                    &mut cache[slot],
                    |p, v| *p = v,
                );
                tags[slot] = sy;
            }
        }
        for (out, &(x0, x1, fx)) in encoded.iter_mut().zip(&xs) {
            let at = |r: usize| cache[r % 2][x0] * (1. - fx) + cache[r % 2][x1] * fx;
            *out = gray(at(lo) * (1. - fy) + at(hi) * fy);
        }
        emit(&encoded)?;
    }
    Ok(())
}

fn coverage<const N: usize>(
    input: &DocumentInput,
    image: &Value,
    raw: &Value,
    bounds: [f64; 4],
    size: [usize; 2],
) -> Result<Vec<[u8; N]>> {
    let [width, height] = size;
    let (side, frame) = mask_frame(bounds, size)?;
    if N == 1 && frame.resize {
        // Preserve the original 8-bit preview's bicubic reconstruction.
        let id = raw["id"].as_str().ok_or("缺少图层标识")?;
        let mut single = serde_json::json!({"width":width,"height":height,"colorSpace":image["colorSpace"],"layers":[raw]});
        if let Some(frame) = image.get("frame") {
            single["frame"] = frame.clone();
        }
        let pixels = render_mask_preview(&single, &input.assets, OutputFrame::Canvas, id)?;
        return Ok(pixels.into_iter().map(|p| [p[0]; N]).collect());
    }
    with_layer_mask(raw, &input.assets, side, |mask| {
        let mut pixels = Vec::with_capacity(width * height);
        rows(mask, side, &frame, |data| {
            pixels.extend_from_slice(data);
            Ok(())
        })?;
        Ok(pixels)
    })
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
            let outside = ((default.clamp(0., 1.) * 65535.).round_ties_even() as u16).to_be_bytes();
            write_original(&mut out, extent, plane, outside)?;
        } else {
            let (side, plan) = mask_frame(frame, size)?;
            let mut info = document_png::document_png_info(
                extent[0],
                extent[1],
                png::ColorType::Grayscale,
                0,
                &[],
            );
            info.bit_depth = png::BitDepth::Sixteen;
            with_layer_mask(raw, &input.assets, side, |mask| {
                document_png::encode_scanlines(info, &mut out, |stream| {
                    rows::<2>(mask, side, &plan, |pixels| {
                        stream.write_all(pixels.as_flattened())
                    })
                })?;
                Ok(())
            })?;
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
fn write_original<const N: usize>(
    out: impl Write,
    [w, h]: [u32; 2],
    (x, y, samples, [sw, sh]): Plane<N>,
    default: [u8; N],
) -> Result<()> {
    let mut info = document_png::document_png_info(w, h, png::ColorType::Grayscale, 0, &[]);
    if N == 2 {
        info.bit_depth = png::BitDepth::Sixteen;
    }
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
    let (x, y, pixels, [pw, ph]) = match original::<N>(input, raw, frame, size)? {
        Some(direct) => direct,
        None => compact(
            coverage(input, image, raw, frame, size)?,
            size,
            [if base < 0.5 { 0 } else { 255 }; N],
        ),
    };
    // PSD has a black or white exterior. If a local bitmap sits on a
    // fractional base, explicitly store the exposed gray rows, including
    // the feather neighborhood. Keep off-board source samples editable.
    let margin = if feather > 0. {
        (3 * (crate::filters::gaussian_box(feather.min(8192.)).0 + 1)) as i32
    } else {
        0
    };
    let bounds = |pos: i32, len: u32, board: usize| {
        if base <= 0. || base >= 1. {
            return (pos, len);
        }
        let pad = margin.min((8192 - board as i32) / 2);
        let start = pos.min(-pad);
        let end = pos.saturating_add(len as i32).max(board as i32 + pad);
        (start, end.saturating_sub(start) as u32)
    };
    let (left, w) = bounds(x, pw, size[0]);
    let (top, h) = bounds(y, ph, size[1]);
    if w > 8192 || h > 8192 {
        return Err(
            "灰色蒙版底色与画板外的蒙版合计超出 8192 像素，请在副本上应用蒙版后再导出".into(),
        );
    }
    // Match the PSD reader's combined mask and color pixel budget before
    // the encoder expands grayscale inputs into per-layer RGBA buffers.
    *remaining = remaining
        .checked_sub(u64::from(w) * u64::from(h))
        .ok_or("分层图像及蒙版占用过大，请减少导出图层或缩小副本尺寸")?;
    let file = format!("mask-{index:04}.png");
    let mut out = BufWriter::new(File::create_new(dir.join(&file))?);
    if [w, h] == [pw, ph] {
        write_grayscale(&mut out, [w, h], &pixels)?;
    } else {
        write_original(
            &mut out,
            [w, h],
            (x - left, y - top, pixels, [pw, ph]),
            gray(base as f32),
        )?;
    }
    out.flush()?;
    // Mask remains attached to the exported layer, never multiplied twice.
    raw["maskEnabled"] = Value::Bool(false);
    Ok(Some(Mask {
        file,
        x: left,
        y: top,
        enabled,
        unlinked: raw["maskLinked"] == false,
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
        write_original(&mut bytes, [3, 4], (-1, 1, samples, [3, 2]), [255; 2])?;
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
    fn partial_gray_mask_keeps_off_board_samples_and_fills_exposed_rows() -> Result<()> {
        let dir = std::env::temp_dir().join(format!("mask-{}", uuid::Uuid::new_v4()));
        fs::create_dir(&dir)?;
        let path = dir.join("source.png");
        let samples = [0x4321u16, 0x1234].map(u16::to_be_bytes);
        write_grayscale(File::create_new(&path)?, [2, 1], &samples)?;
        let mut raw = json!({"id":"ink","kind":"pixel","maskEnabled":true,"maskBase":0.35,
            "maskRaster":{"asset":"mask","rect":[2045./4096.,2047./4096.,2047./4096.,2048./4096.]}});
        let input: DocumentInput = serde_json::from_value(json!({
            "imageDocumentId":"board","assets":{"mask":path},"paint":{"imageDocuments":{}},
            "embeddedDocuments":{"board":{"width":4,"height":2,"bitDepth":16,"colorSpace":"srgb","layers":[raw]}}
        }))?;
        let mut budget = 10;
        let mask = separate(&dir, 0, &input, &mut raw, &mut budget)?.unwrap();
        assert_eq!((mask.x, mask.y, budget), (-1, 0, 0));
        let separated = fs::read(dir.join(mask.file))?;
        fs::remove_dir_all(dir)?;
        let mut expected = [22937u16; 10];
        expected[0] = 0x4321;
        expected[1] = 0x1234;
        assert_eq!(
            decode(separated)?,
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
        let resized = coverage::<2>(&input, image, &raw, frame, [128, 128])?;
        for (i, code) in resized.into_iter().enumerate() {
            let expected = ((i / 128) * 512 + (i % 128) * 2 + 128) as u16;
            let actual = u16::from_be_bytes(code);
            assert!(actual == expected || actual == expected + 1);
        }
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
