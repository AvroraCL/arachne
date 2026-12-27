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
