//! Save the temporary hard-edged mask from UV face picks. General stroke replay
//! stores an ID, alpha and ink per covered pixel. A union of white shapes on
//! black needs none of these histories. Use the same scan converter per strip.
use super::Result;
use crate::{bicubic_resize::PreviewFrame, document_png, document_raster::drawing_canvas};
use crate::{document_dimensions::EDITING_SIDE, uv_selection::SelectionShape};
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
fn parts(image: &Value, compact: bool) -> Option<Vec<Part>> {
    let [layer] = image["layers"].as_array()?.as_slice() else {
        return None;
    };
    if layer["id"] != "uvSelectionMask" || layer["maskBase"].as_f64()? != 0. {
        return None;
    }
    if compact {
        if layer.as_object()?.len() != 3 {
            return None;
        }
    } else if layer["kind"] != "pixel"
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

fn union_band<const N: usize>(
    parts: &[Part],
    [width, n, side, left, bottom]: [usize; 5],
    strip: &mut [u8],
) -> std::io::Result<()> {
    for part in parts {
        let tile = part
            .shape
            .selection([width, n, side, side, left, bottom], part.rect, None)
            .map_err(|e| std::io::Error::new(std::io::ErrorKind::InvalidData, e.to_string()))?;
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
            let start = N * ((n - 1 - y0 - i) * width + x0);
            for (v, dst) in row.iter().zip(strip[start..].chunks_exact_mut(N)) {
                if *v != 0 {
                    dst.fill(255);
                }
            }
        }
    }

    Ok(())
}

// The selection request passes only mask fields. Its result is clipped and
// combined in finish_raster_reply exactly as for the general compositor.
pub(super) fn proxy(image: &Value, side: usize) -> Result<Option<Vec<u8>>> {
    if side == 0 || side > EDITING_SIDE {
        return Ok(None);
    }
    let Some(parts) = parts(image, true) else {
        return Ok(None);
    };
    let mut pixels = vec![0; side * side];
    let step = (65536 / side).min(side);
    for (i, strip) in pixels.chunks_mut(side * step).enumerate() {
        let n = strip.len() / side;
        let bottom = side - i * step - n;
        union_band::<1>(&parts, [side, n, side, 0, bottom], strip)?;
    }
    Ok(Some(pixels))
}

// At 8K a one-pixel UV region can run between *every* center on the 4K
// editing grid. Before rejecting an empty pick, sample the same strips as
// the native PNG and reduce exactly as reloading that PNG would.
pub(super) fn recover(
    image: &Value,
    size: usize,
    frame: [f64; 4],
    dimensions: [usize; 2],
) -> Result<Option<super::SelectionRaster>> {
    if size != EDITING_SIDE
        || frame[2] * 2. != dimensions[0] as f64
        || frame[3] * 2. != dimensions[1] as f64
        || frame.iter().any(|v| (v * 2.).fract() != 0.)
    {
        return Ok(None);
    }
    let Some(parts) = parts(image, true) else {
        return Ok(None);
    };
    super::native_coverage(size, frame, |grid, put| {
        let [left, top, right, bottom] = grid.bounds;
        if right <= left || bottom <= top || [grid.width(), grid.height()] != dimensions {
            return Ok(false);
        }
        let width = grid.width();
        let step = (65536 / width).min(grid.height());
        let mut pixels = vec![0; step * width];
        for y in (top..bottom).step_by(step) {
            let n = step.min(bottom - y);
            let strip = &mut pixels[..n * width];
            strip.fill(0);
            union_band::<1>(
                &parts,
                [width, n, grid.size, left, grid.size - y - n],
                strip,
            )?;
            for (i, row) in strip.chunks_exact(width).enumerate() {
                for (x, &v) in row.iter().enumerate() {
                    if v != 0 {
                        put(left + x, y + i, 1.);
                    }
                }
            }
        }
        Ok(true)
    })
}

pub(crate) fn write(image: &Value, out: impl Write) -> Result<bool> {
    let Some(parts) = parts(image, false) else {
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
            union_band::<2>(&parts, [width, n, side, left, bottom], strip)?;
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
    fn preview_matches_snapshot_before_clipping() -> Result<()> {
        let mut image = board();
        let layer = &mut image["layers"][0];
        layer.as_object_mut().unwrap().remove("kind");
        layer.as_object_mut().unwrap().remove("maskEnabled");
        let expected = proxy(&image, EDITING_SIDE)?.unwrap();
        let mut png = Vec::new();
        assert!(write(&board(), &mut png)?);
        let mut reader = document_png::open_png(std::io::Cursor::new(png))?;
        let mut bytes = vec![0; reader.output_buffer_size().unwrap()];
        reader.next_frame(&mut bytes)?;
        let left = (EDITING_SIDE - 503) / 2;
        let top = (EDITING_SIDE - 389) / 2;
        for (i, code) in bytes.chunks_exact(2).enumerate() {
            let byte = expected[(i / 503 + top) * EDITING_SIDE + left + i % 503];
            assert_eq!(code, [byte, byte]);
        }
        image["layers"][0]["maskFeather"] = json!(1);
        assert!(proxy(&image, EDITING_SIDE)?.is_none());
        Ok(())
    }

    #[test]
    fn single_pixel_8k_uv_between_all_editing_centers_can_still_be_saved() -> Result<()> {
        let l = 14. / 8192.;
        let r = 15. / 8192.;
        let shape = json!({"uv":true,"rect":[l,0.25,r,0.75],"opacity":1,"value":1,
            "regions":[[[[l,0.25],[r,0.25],[r,0.75],[l,0.75]]]]});
        let image = json!({"layers":[{"id":"uvSelectionMask","maskBase":0,"maskStrokes":[shape]}]});
        let side = EDITING_SIDE;
        assert!(proxy(&image, side)?.unwrap().iter().all(|&p| p == 0));
        let gate = [0., 0., 4096., 4096.];
        let selection = recover(&image, side, gate, [8192, 8192])?.unwrap();
        assert_eq!(selection.native_origin, Some([14, 2048]));
        assert_eq!(selection.native_size, Some([1, 4096]));
        assert_eq!(selection.pixels[1024 * side + 7], 128);
        assert_eq!(selection.pixels.iter().filter(|&&p| p != 0).count(), 2048);
        assert!(recover(&image, side, gate, [4096, 4096])?.is_none());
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
