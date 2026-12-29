//! Opt-in document exchange. The ordinary export clips to the board so it
//! never starts sharing source pixels outside the crop without consent.
use super::*;
use crate::document_dimensions::default_frame;
use serde_json::json;

pub(super) struct Placement {
    pub origin: [i32; 2],
    pub size: [usize; 2],
}

// Work at native sample positions only. Resized, transformed or styled
// layers must still be drawn in board coordinates to preserve their filters.
pub(super) fn plan(
    input: &DocumentInput,
    board: [usize; 2],
    frame: [f64; 4],
    layer: &Value,
    format: &str,
) -> Result<Option<Placement>> {
    if layer["kind"] != "image"
        || [
            "text",
            "embedded",
            "styles",
            "writeChannel",
            "warp",
            "edgeDecontaminate",
        ]
        .iter()
        .any(|&key| !layer[key].is_null())
        || layer["rotation"].as_f64() != Some(0.)
        || (format == "ora" && layer["maskEnabled"] == true)
    {
        return Ok(None);
    }
    let Some(file) = layer["asset"].as_str().and_then(|id| input.assets.get(id)) else {
        return Ok(None);
    };
    let png = crate::document_png::open_raster(file)?;
    let (w, h) = png.info().size();
    crate::layered::check_size(w, h)?;
    let size = [w as usize, h as usize];
    let density = if board[0].max(board[1]) > 4096 {
        2.
    } else {
        1.
    };
    let mut origin = [0; 2];
    let Some(scale) = layer["scale"].as_f64() else {
        return Ok(None);
    };
    for (i, coordinate) in ["x", "y"].into_iter().enumerate() {
        let (Some(center), Some(stretch)) =
            (layer[coordinate].as_f64(), layer["stretch"][i].as_f64())
        else {
            return Ok(None);
        };
        let edge = (center * 4096. - frame[i]) * density - size[i] as f64 / 2.;
        if frame[i + 2] * density != board[i] as f64
            || (frame[i] * density).fract() != 0.
            || (scale * stretch * 4096. * density - f64::from(w.max(h))).abs() > 1e-7
            || (edge - edge.round()).abs() > 1e-7
            || edge.abs() > 8192. * 8.
        {
            return Ok(None);
        }
        origin[i] = edge.round() as i32;
    }
    Ok(Some(Placement { origin, size }))
}

// Reuse the drawing renderer, including its working profile and alpha
// handling. A temporary board with the source dimensions lets a layer
// extend beyond all four edges, even beyond the original editing grid.
pub(super) fn render(
    input: &mut DocumentInput,
    mut layer: Value,
    [w, h]: [usize; 2],
    file: &Path,
    wide: bool,
    target: &str,
) -> Result<()> {
    // Compositing premultiplies RGB and irreversibly clears it at zero alpha.
    // For a pixel-aligned original in the same profile and depth, stream the
    // straight samples into a clean PNG, without copying source metadata.
    if input.embedded_documents[&input.image_document_id]["colorSpace"] == target {
        let source = layer["asset"]
            .as_str()
            .and_then(|id| input.assets.get(id))
            .ok_or("图像素材缺失")?;
        let mut png = crate::document_png::open_raster(source)?;
        let info = png.info();
        let matches_profile = match info.icc_profile.as_deref() {
            Some(profile) => profile == crate::icc::profile_bytes(target)?,
            None => target == "srgb" && (info.srgb.is_some() || info.gama_chunk.is_none()),
        };
        let depth = if wide {
            png::BitDepth::Sixteen
        } else {
            png::BitDepth::Eight
        };
        if matches_profile
            && info.coding_independent_code_points.is_none()
            && info.animation_control.is_none()
            && !info.interlaced
            && info.size() == (w as u32, h as u32)
            && png.output_color_type() == (png::ColorType::Rgba, depth)
        {
            return crate::document_photo::write_png_samples(&mut png, file, 1, target, None);
        }
    }
    let [x, y, width, height] = default_frame(w as f64, h as f64);
    let longest = width.max(height);
    layer["x"] = json!((x + width / 2.) / 4096.);
    layer["y"] = json!((y + height / 2.) / 4096.);
    layer["scale"] = json!(longest / 4096.);
    layer["stretch"] = json!([1., 1.]);
    let image = input
        .embedded_documents
        .get_mut(&input.image_document_id)
        .unwrap();
    let tmp =
        json!({"width": w, "height": h, "colorSpace": image["colorSpace"], "layers": [layer]});
    let board = std::mem::replace(image, tmp);
    let result = super::render(input, file, None, wide, target);
    input
        .embedded_documents
        .insert(input.image_document_id.clone(), board);
    result
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{document_png, glb_surface_cache::StageDir, layered};
    use std::fs;

    #[test]
    fn failed_export_can_retry_without_replacing_caller_files() -> Result<()> {
        for format in ["psd", "ora"] {
            let tmp = StageDir::create(&std::env::temp_dir(), "layer-retry-")?;
            let source = tmp.0.join("0000.png");
            let info = document_png::document_png_info(1, 1, png::ColorType::Rgba, 1, &[]);
            let pixels = document_png::encode(info, false, |_| &[110, 22, 55, 255])?;
            fs::write(&source, &pixels)?;
            let request = |blend| {
                json!({
                    "imageDocumentId":"board","assets":{"placed":source},
                    "paint":{"imageDocuments":{"board":{
                        "colorSpace":"srgb","width":2,"height":2,"layers":[{
                            "id":"ink","kind":"image","asset":"placed","maskEnabled":false,
                            "x":0.5,"y":0.5,"scale":1./4096.,"rotation":0.,
                            "stretch":[1.,1.],"visible":true,"opacity":1.,"blend":blend
                        }]
                    }}}
                })
                .to_string()
            };
            let export = |mode| layered::export(&tmp.0, format, request(mode).as_bytes());
            let preview = tmp.0.join("merged.png");
            let output = tmp.0.join("output");
            assert!(export("invalid").is_err());
            assert_eq!(fs::read_dir(&tmp.0)?.count(), 1);
            fs::write(&output, b"old")?;
            assert!(export("normal").is_err());
            assert_eq!(fs::read(&output)?, b"old");
            assert!(!preview.exists());
            fs::remove_file(&output)?;
            export("normal")?;
            assert_eq!(fs::read(&source)?, pixels);
            assert!(preview.exists() && output.exists());
            assert_eq!(fs::read_dir(&tmp.0)?.count(), 3);
        }
        Ok(())
    }

    #[test]
    fn original_extent_roundtrip_keeps_rgb_beneath_zero_alpha() -> Result<()> {
        for format in ["psd", "ora"] {
            for bits in [8, 16] {
                let tmp = StageDir::create(&std::env::temp_dir(), "original-layer-")?;
                let source = tmp.0.join("asset.png");
                let mut info = document_png::document_png_info(3, 1, png::ColorType::Rgba, 1, &[]);
                let samples = [
                    0xd456u16, 0xa217, 0x6980, 0, 0x739a, 0x77b7, 0x1113, 0x0111, 0x4321, 0x9821,
                    0x6543, 0xffff,
                ];
                let row = if bits == 16 {
                    info.bit_depth = png::BitDepth::Sixteen;
                    samples.map(u16::to_be_bytes).as_flattened().to_vec()
                } else {
                    samples.map(|n| (n >> 8) as u8).to_vec()
                };
                fs::write(&source, document_png::encode(info, false, |_| &row)?)?;
                let request = json!({
                    "imageDocumentId":"board","assets":{"placed":source},
                    "paint":{"imageDocuments":{"board":{
                        "colorSpace":"srgb","width":2,"height":1,"bitDepth":bits,"layers":[{
                            "id":"line","kind":"image","asset":"placed","maskEnabled":false,
                            "x":2047.5/4096.,"y":2047.5/4096.,"scale":3./4096.,"rotation":0.,
                            "stretch":[1.,1.],"visible":true,"opacity":1.
                        }]
                    }}}
                });
                let kept = layered::export_copy(
                    &tmp.0,
                    format,
                    request.to_string().as_bytes(),
                    "srgb",
                    true,
                )?;
                assert_eq!(kept, 1);
                let reopened = StageDir::create(&tmp.0, "reopened-")?;
                let path = tmp.0.join("output");
                let stack = if format == "psd" {
                    layered::psd::open_in_space(&path, &reopened.0, &mut Vec::new(), false, "srgb")?
                } else {
                    layered::ora::open_in_space(&path, &reopened.0, false, "srgb", None)?
                };
                let layer = &stack.layers[0];
                assert_eq!(layer.x, -1);
                let mut reader =
                    document_png::open_raster(reopened.0.join(layer.file.as_deref().unwrap()))?;
                assert_eq!(reader.next_row()?.unwrap().data(), row, "{format} {bits}");
            }
        }
        Ok(())
    }
}
