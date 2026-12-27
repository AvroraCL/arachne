//! A saved 16-bit mask reopens at its original size and position. Stream
//! directly into native_coverage so bounds still come from actual samples,
//! including hairlines which fall between editing-grid centers.
use super::{DocumentInput, Result, SelectionRows};
use crate::document_png;
use serde::Deserialize;
use serde_json::Value;

pub(super) fn stream(
    layer: &Value,
    drawing: &DocumentInput,
    grid: &SelectionRows,
    put: &mut dyn FnMut(usize, usize, f32),
) -> Result<bool> {
    let raw = &layer["maskRaster"];
    if layer["id"] != "nativeSelection"
        || layer.as_object().is_none_or(|x| x.len() != 3)
        || layer["maskBase"].as_f64() != Some(0.)
        || raw.as_object().is_none_or(|x| x.len() != 3)
        || raw["channel"] != "gray"
    {
        return Ok(false);
    }
    let [left, top, right, bottom] = grid.bounds;
    let rect = <[f64; 4]>::deserialize(&raw["rect"])?;
    if [left, top, right, bottom].map(|v| v as f64 / grid.size as f64) != rect {
        return Ok(false);
    }
    let path = raw["asset"]
        .as_str()
        .and_then(|id| drawing.assets.get(id))
        .ok_or("图层缺少蒙版底图")?;
    let mut reader = document_png::open_raster(path)?;
    let info = reader.info();
    if info.size() != (grid.width() as u32, grid.height() as u32)
        || info.interlaced
        || info.animation_control.is_some()
        || info.trns.is_some()
        || reader.output_color_type() != (png::ColorType::Grayscale, png::BitDepth::Sixteen)
    {
        return Ok(false);
    }
    // No interpolation, transforms, inversion, profile conversion or alpha
    // remains. Keep the exact floating-point normalization of Bitmap::sample.
    for y in top..bottom {
        let row = reader.next_row()?.ok_or("16 位蒙版缺少像素行")?;
        if row.data().len() != grid.width() * 2 {
            return Err("16 位蒙版像素数不正确".into());
        }
        for (i, p) in row.data().chunks_exact(2).enumerate() {
            let code = u16::from_be_bytes([p[0], p[1]]);
            if code != 0 {
                put(left + i, y, f32::from(code) / 65535.);
            }
        }
    }
    reader.finish()?;
    Ok(true)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::selection_request::{native_coverage, with_layer_mask};
    use serde_json::json;

    #[test]
    fn exact_gray_snapshot_matches_general_sampling_including_subpixel_edges() -> Result<()> {
        // Native rows 1..6 and columns 1..6. Preserve a one-code edge
        // outside the editing-grid centers, zero rows and a partial pixel.
        let frame = [768., 768., 2304., 2304.];
        let mut samples = [0u16; 25];
        samples[0] = 1;
        samples[7] = 32769;
        samples[18] = 65535;
        samples[24] = 257;
        let file = std::env::temp_dir().join(format!("mask-{}.png", uuid::Uuid::new_v4()));
        let mut info = document_png::document_png_info(5, 5, png::ColorType::Grayscale, 0, &[]);
        info.bit_depth = png::BitDepth::Sixteen;
        document_png::encode_scanlines(info, std::fs::File::create_new(&file)?, |w| {
            w.write_all(samples.map(u16::to_be_bytes).as_flattened())
        })?;
        let drawing: DocumentInput = serde_json::from_value(json!({
            "paint":{"imageDocuments":{}},"imageDocumentId":"board","assets":{"mask":file}
        }))?;
        let layer = json!({"id":"nativeSelection","maskBase":0,"maskRaster":{
            "asset":"mask","channel":"gray","rect":[0.125,0.125,0.75,0.75]
        }});
        let fast =
            native_coverage(4, frame, |grid, put| stream(&layer, &drawing, &grid, put))?.unwrap();
        let slow = native_coverage(4, frame, |grid, put| {
            with_layer_mask(&layer, &drawing.assets, grid.size, |mask| {
                grid.read_mask(mask.unwrap(), |offset, values| {
                    let y = grid.bounds[1] + offset / grid.width();
                    for (i, &v) in values.iter().enumerate() {
                        put(grid.bounds[0] + i, y, v);
                    }
                });
                Ok(true)
            })
        })?
        .unwrap();
        assert_eq!(fast.pixels, slow.pixels);
        assert_eq!(fast.native_origin, Some([1, 1]));
        assert_eq!(fast.native_size, Some([5, 5]));
        for (object, key, value) in [
            ("", "maskTransform", json!([1, 0, 0, 1, 0, 0])),
            ("/maskRaster", "channel", json!("alpha")),
            ("/maskRaster", "inverted", json!(true)),
            ("/maskRaster", "rect", json!([0.125, 0.125, 0.75, 0.749])),
        ] {
            let mut changed = layer.clone();
            changed.pointer_mut(object).unwrap()[key] = value;
            assert!(
                native_coverage(4, frame, |grid, put| stream(&changed, &drawing, &grid, put))?
                    .is_none()
            );
        }
        std::fs::remove_file(file)?;
        Ok(())
    }
}
