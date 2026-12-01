//! Live guide geometry and image commands for a shape drawn on the canvas.

use super::draft::{shape_drag_bounds, shape_drag_placement};
use crate::document_dimensions::GRID;
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
enum Kind {
    Rectangle,
    Ellipse,
}

#[derive(Deserialize)]
struct Palette {
    foreground: String,
    background: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Style {
    kind: Kind,
    fill: bool,
    stroke: bool,
    stroke_width: u32,
    corner_radius: u32,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Target {
    document_id: String,
    layer_id: String,
    insertion: Map<String, Value>,
}

#[derive(Deserialize)]
struct Request {
    start: [f64; 2],
    name: String,
    style: Style,
    colors: Palette,
    target: Target,
}

pub(super) struct ShapeDraft {
    request: Request,
    placement: Option<[f64; 5]>,
}

#[no_mangle]
pub extern "C" fn image_shape_has_ink(fill: bool, stroke: bool, stroke_width: f64) -> bool {
    fill || stroke && stroke_width > 0.0
}

impl ShapeDraft {
    pub(super) fn start(bytes: &[u8]) -> Option<Self> {
        let request = serde_json::from_slice::<Request>(bytes).ok()?;
        let style = &request.style;
        if !request
            .start
            .iter()
            .all(|value| (0.0..=1.0).contains(value))
            || style.stroke_width > 512
            || style.corner_radius > 2048
            || !image_shape_has_ink(style.fill, style.stroke, f64::from(style.stroke_width))
        {
            return None;
        }
        Some(Self {
            request,
            placement: None,
        })
    }

    pub(super) fn operation(&self) -> Option<Value> {
        let [width, height, x, y, scale] = self.placement?;
        let Request {
            name,
            style,
            colors,
            target,
            ..
        } = &self.request;
        let mut result = json!({
            "op": "image", "action": "addLayer", "kind": "shape",
            "documentId": target.document_id, "layerId": target.layer_id,
        });
        result
            .as_object_mut()
            .unwrap()
            .extend(target.insertion.clone());
        result["patch"] = json!({
            "name": name, "x": x, "y": y, "scale": scale,
            "shape": {
                "kind": style.kind, "width": width as u32, "height": height as u32,
                "fill": style.fill.then_some(&colors.foreground),
                "stroke": style.stroke.then_some(&colors.background),
                "strokeWidth": style.stroke_width, "cornerRadius": style.corner_radius,
            }
        });
        Some(result)
    }
}

#[no_mangle]
pub extern "C" fn drag_image_shape(
    state: &mut ShapeDraft,
    end_x: f64,
    end_y: f64,
    centered: bool,
    square: bool,
    guide: &mut [f64; 9],
) {
    let [x, y] = state.request.start;
    let mut bounds = [x, y, end_x, end_y];
    shape_drag_bounds(&mut bounds, centered, square);
    let [left, right, top, bottom] = bounds;
    let mut placement = [left, right, top, bottom, 0.0];
    shape_drag_placement(&mut placement);
    state.placement = (placement[0] >= 1.0 && placement[1] >= 1.0).then_some(placement);

    let [x, y, width, height] = [left, top, right - left, bottom - top].map(|value| value * GRID);
    let [rx, ry] = [width / 2.0, height / 2.0];
    let radius = f64::from(state.request.style.corner_radius).min(rx).min(ry);
    *guide = [x, y, width, height, radius, x + rx, y + ry, rx, ry];
}
