//! Save the temporary hard-edged mask from UV face picks. General stroke replay
//! stores an ID, alpha and ink per covered pixel. A union of white shapes on
//! black needs none of these histories. Use the same scan converter per strip.
use super::{Result, SelectionShape, EDITING_SIDE};
use crate::{bicubic_resize::PreviewFrame, document_png, document_raster::drawing_canvas};
use serde::Deserialize;
use serde_json::Value;
use std::io::Write;

#[derive(Deserialize)]
struct Part {
    rect: [f64; 4],
    #[serde(flatten)]
    shape: SelectionShape,
}

// Do not absorb authored masks, partial strokes, changed blend/density, brush
// tips, bitmap masks or future fields with different semantics.
fn parts(image: &Value) -> Option<Vec<Part>> {
    let [layer] = image["layers"].as_array()?.as_slice() else {
        return None;
    };
    if layer["id"] != "uvSelectionMask"
        || layer["kind"] != "pixel"
        || layer["maskBase"].as_f64()? != 0.
        || layer["maskEnabled"] != true
        || layer.as_object()?.keys().any(|key| {
            !matches!(
                key.as_str(),
                "id" | "kind"
                    | "name"
                    | "visible"
                    | "locked"
                    | "opacity"
                    | "blend"
                    | "maskEnabled"
                    | "maskBase"
                    | "maskStrokes"
            )
        })
    {
        return None;
    }
    let strokes = layer["maskStrokes"].as_array()?;
    if strokes.is_empty() || strokes.len() > 128 {
        return None;
    }
    strokes
        .iter()
        .map(|raw| {
            if raw.as_object()?.len() != 5
                || raw["uv"] != true
                || raw["value"].as_f64()? != 1.
                || raw["opacity"].as_f64()? != 1.
                || raw["regions"].as_array()?.is_empty()
            {
                return None;
            }
            Part::deserialize(raw).ok()
        })
        .collect()
}

pub(super) fn write(image: &Value, out: impl Write) -> Result<bool> {
    let Some(parts) = parts(image) else {
        return Ok(false);
    };
    let (size, bounds) = drawing_canvas(image)?;
    let [width, height] = size;
    let side = if width.max(height) > EDITING_SIDE {
        8192
    } else {
        EDITING_SIDE
    };
    let plan = PreviewFrame::for_document([side; 2], size, bounds, EDITING_SIDE, Some(size), None)
        .ok_or("蒙版输出范围无效")?;
    // Fractional crops and resampling use the ordinary floating-point path.
    if plan.resize {
        return Ok(false);
    }
    let [left, top] = plan.origin;
    let mut info = document_png::document_png_info(
        width as u32,
        height as u32,
        png::ColorType::Grayscale,
        0,
        &[],
    );
    info.bit_depth = png::BitDepth::Sixteen;
    // Match the normal gray writer's row grouping, including the final band.
    let step = (65536 / width).min(height);
    let mut pixels = vec![0u8; 2 * step * width];
    document_png::encode_scanlines(info, out, |stream| {
        for y in (0..height).step_by(step) {
            let n = step.min(height - y);
            let bottom = side - top - y - n;
            let strip = &mut pixels[..2 * n * width];
            strip.fill(0);
            for part in &parts {
                let tile = part
                    .shape
                    .selection([width, n, side, side, left, bottom], part.rect, None)
                    .map_err(|e| {
                        std::io::Error::new(std::io::ErrorKind::InvalidData, e.to_string())
                    })?;
                let [x0, x1, y0, y1] = tile.window();
                if x0 == x1 || y0 == y1 {
                    continue;
                }
                // UV samples run bottom up while PNG rows run top down.
                let rows = tile
                    .bytes()
                    .ok_or(std::io::ErrorKind::InvalidData)?
                    .chunks_exact(x1 - x0);
                for (i, row) in rows.enumerate() {
                    let start = 2 * ((n - 1 - y0 - i) * width + x0);
                    for (v, dst) in row.iter().zip(strip[start..].chunks_exact_mut(2)) {
                        if *v != 0 {
                            dst.fill(255);
                        }
                    }
                }
            }
            stream.write_all(strip)?;
        }
        Ok(())
    })?;
    Ok(true)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::document_raster::DocumentInput;
    use serde_json::json;

    fn board() -> Value {
        let first = json!({
            "uv":true,"value":1,"opacity":1,"rect":[0.449,0.46,0.53,0.55],
            "regions":[[
                [[0.449,0.46],[0.53,0.46],[0.52,0.53],[0.449,0.55]],
                [[0.46,0.5],[0.48,0.5],[0.47,0.51]]
            ]]
        });
        let second = json!({
            "uv":true,"value":1,"opacity":1,"rect":[0.5,0.477,0.55,0.52],
            "regions":[[[[0.5,0.477],[0.55,0.52],[0.54,0.477]]]]
        });
        json!({"width":503,"height":389,"bitDepth":16,"colorSpace":"srgb",
            "layers":[{"id":"uvSelectionMask","kind":"pixel","maskEnabled":true,"maskBase":0,
            "maskStrokes":[first,second]}]})
    }

    #[test]
    fn stripes_equal_general_replay_for_holes_overlaps_and_offset_crop() -> Result<()> {
        for frame in [None, Some([1887, 1853, 503, 389])] {
            let mut image = board();
            if let Some(frame) = frame {
                image["frame"] = json!(frame);
            }
            let mut bytes = Vec::new();
            assert!(write(&image, &mut bytes)?);
            let input: DocumentInput = serde_json::from_value(json!({
                "imageDocumentId":"board","assets":{},"paint":{"imageDocuments":{}},
                "embeddedDocuments":{"board":image}
            }))?;
            let mut reference = Vec::new();
            crate::layered::write_mask_export(&input, "uvSelectionMask", &mut reference)?;
            assert!(bytes == reference);
        }
        Ok(())
    }

    #[test]
    fn soft_transformed_mixed_and_resized_masks_fall_back_without_writing() -> Result<()> {
        for (path, field) in [
            ("/frame", json!([1800, 1813, 505, 400])),
            ("/layers/0/maskFeather", json!(0.9)),
            ("/layers/0/maskTransform", json!([1, 0, 0, 1, 1, 1])),
            ("/layers/0/maskBase", json!(1)),
            ("/layers/0/maskStrokes/0/opacity", json!(0.5)),
            ("/layers/0/maskStrokes/1/coverage", json!("raster")),
        ] {
            let mut image = board();
            let (target, key) = path.rsplit_once('/').unwrap();
            image.pointer_mut(target).unwrap()[key] = field;
            let mut bytes = Vec::new();
            assert!(!write(&image, &mut bytes)?);
            assert!(bytes.is_empty());
        }
        Ok(())
    }
}
