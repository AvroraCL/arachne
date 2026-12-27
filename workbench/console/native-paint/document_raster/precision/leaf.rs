//! Conservative native-pixel bounds for isolated layered-file exports.
//! A missing region means that the original full-frame path must be used.
use super::*;

pub(crate) fn region(
    [width, height]: [usize; 2],
    frame: [f64; 4],
    layer: &Value,
) -> Result<Option<[usize; 4]>> {
    if !layer["raster"].is_null()
        || !layer["warp"].is_null()
        || !layer["edgeDecontaminate"].is_null()
        || !layer["styles"].is_null()
    {
        return Ok(None);
    }
    let density = if width.max(height) > EDITING_SIDE {
        2.
    } else {
        1.
    };
    let res = EDITING_SIDE as f64 * density;
    let [ox, oy, w, h] = frame.map(|v| v * density);
    // Resized canvases may sample across the proposed cut. Preserve their
    // original filters by requiring an exact 1:1 frame on the sampling grid.
    if w != width as f64
        || h != height as f64
        || ox.fract() != 0.
        || oy.fract() != 0.
        || ox < 0.
        || oy < 0.
        || ox + w > res
        || oy + h > res
    {
        return Ok(None);
    }
    let uv = match layer["kind"].as_str() {
        Some("image") if layer["asset"].is_string() => placed(layer)?,
        Some("shape") if layer["shape"]["kind"] != "path" => placed(layer)?,
        Some("pixel") => {
            let mut bounds = [1_f64, 1., 0., 0.];
            for s in pixel_strokes(layer) {
                if !s["rect"].is_array()
                    || !s["flood"].is_null()
                    || !s["clone"].is_null()
                    || !s["transformUV"].is_null()
                    || !s["clearUV"].is_null()
                {
                    return Ok(None);
                }
                let Some([l, t, r, b]) = UvStroke::deserialize(s)?.plain_rectangle() else {
                    return Ok(None);
                };
                bounds = [
                    bounds[0].min(l),
                    bounds[1].min(t),
                    bounds[2].max(r),
                    bounds[3].max(b),
                ];
            }
            bounds
        }
        _ => return Ok(None),
    };
    // Include the outer antialias sample and a pixel of rounding tolerance.
    let [l, t, r, b] = uv.map(|v| v * res);
    let x = (l - ox - 2.).floor().clamp(0., w) as usize;
    let y = (t - oy - 2.).floor().clamp(0., h) as usize;
    let right = (r - ox + 2.).ceil().clamp(0., w) as usize;
    let bottom = (b - oy + 2.).ceil().clamp(0., h) as usize;
    if x >= right || y >= bottom {
        // A transparent placeholder keeps empty layers in their group.
        return Ok(Some([0, 0, 1, 1]));
    }
    Ok(Some([x, y, right - x, bottom - y]))
}

// Scale refers to the longest source edge. Its enclosing square is safe for
// any aspect ratio and needs neither an additional decode nor an asset read.
fn placed(layer: &Value) -> Result<[f64; 4]> {
    let [cx, cy, scale, angle, sx, sy] = Placement::deserialize(layer)?.values();
    let (sin, cos) = angle.to_radians().sin_cos();
    let dx = scale.abs() * 0.5 * ((cos * sx).abs() + (sin * sy).abs());
    let dy = scale.abs() * 0.5 * ((sin * sx).abs() + (cos * sy).abs());
    Ok([cx - dx, cy - dy, cx + dx, cy + dy])
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::document_png::{open_png, read_png_rgba};
    use serde_json::json;
    use std::io::Cursor;

    #[test]
    fn preserve_crossing_layers_empty_layers_and_unknown_effects() -> Result<()> {
        let grid = [4096; 2];
        let frame = default_frame(4096., 4096.);
        let mut leaf = json!({"kind":"image","asset":"tile","x":0.,"y":1.,
            "scale":0.125,"rotation":0,"stretch":[-0.5,1.]});
        assert_eq!(region(grid, frame, &leaf)?, Some([0, 3838, 130, 258]));
        assert_eq!(region(grid, [0., 0., 2048., 2048.], &leaf)?, None);
        leaf["styles"] = json!({"shadow":{}});
        assert_eq!(region(grid, frame, &leaf)?, None);
        let pixels = json!({"kind":"pixel","strokes":[]});
        assert_eq!(region(grid, frame, &pixels)?, Some([0, 0, 1, 1]));
        let pixels = json!({"kind":"pixel","strokes":[{"rect":[0.5,0.25,0.75,0.5],"opacity":1}]});
        assert_eq!(
            region(grid, frame, &pixels)?,
            Some([2046, 1022, 1028, 1028])
        );
        Ok(())
    }

    #[test]
    fn converted_8k_leaf_matches_legacy_icc_rows_across_a_tile_boundary() -> Result<()> {
        // Two green and two clear columns straddle the center of the 8K grid.
        // Alpha 0.3 encodes to 76.5 before the old framed quantizer rounds.
        let mut input: DocumentInput = serde_json::from_value(json!({
            "imageDocumentId":"board","assets":{},
            "paint":{"imageDocuments":{"board":{"width":8192,"height":128,"colorSpace":"display-p3",
            "layers":[{"id":"ink","kind":"pixel","visible":true,"opacity":1,"blend":"normal",
                "maskEnabled":false,"maskBase":1,
                "strokes":[{"uv":true,"rect":[0.48,0.49,0.5,0.51],"color":"#00ff00",
                    "opacity":0.3,"erase":false}]}]}}}
        }))?;
        input.merge_documents();
        let mut actual = Vec::new();
        assert!(write_png_region(
            &input,
            false,
            Some("srgb"),
            Some([4094, 62, 4, 3]),
            &mut actual
        )?);
        let expected =
            crate::document_png::encode_working_png([4, 3], "display-p3", "srgb", |write| {
                for _ in 0..3 {
                    write(&mut [[0, 255, 0, 76], [0, 255, 0, 76], [0; 4], [0; 4]])?;
                }
                Ok(())
            })
            .map_err(|_| "ICC encoding failed")?;
        assert_eq!(actual, expected);
        Ok(())
    }

    #[test]
    fn crossing_tile_edges_uses_identical_native_pixels() -> Result<()> {
        // A short wide board exercises the 8K path without allocating an 8K test image.
        let (width, height) = (4101, 123);
        let frame = default_frame(width as f64, height as f64);
        let layer = json!({"kind":"shape","id":"s","maskEnabled":false,"maskBase":1,"visible":true,"opacity":1,"blend":"normal",
            "x":0.5,"y":0.5,"scale":0.008,"rotation":31,"stretch":[-1.3,0.7],
            "shape":{"kind":"rectangle","width":100,"height":60,"cornerRadius":4,"strokeWidth":3,
                     "fill":"#19adac","stroke":"#462811"}});
        let rect = region([width, height], frame, &layer)?.unwrap();
        let mut input: DocumentInput =
            serde_json::from_value(json!({"imageDocumentId":"board","assets":{},
            "paint":{"imageDocuments":{"board":{"width":width,"height":height,"colorSpace":"srgb",
              "layers":[layer]}}}}))?;
        input.merge_documents();
        let render = |region| -> Result<_> {
            let mut bytes = Vec::new();
            assert!(write_png_region(
                &input,
                false,
                Some("srgb"),
                region,
                &mut bytes
            )?);
            Ok(read_png_rgba(&mut open_png(Cursor::new(bytes))?, false)?)
        };
        let full = render(None)?;
        let crop = render(Some(rect))?;
        assert!(crop.iter().any(|p| p[3] > 0));
        let [x, y, w, h] = rect;
        let mut restored = vec![[0; 4]; width * height];
        for row in 0..h {
            let dst = (y + row) * width + x;
            restored[dst..dst + w].copy_from_slice(&crop[row * w..row * w + w]);
        }
        assert!(restored == full);
        Ok(())
    }
}
