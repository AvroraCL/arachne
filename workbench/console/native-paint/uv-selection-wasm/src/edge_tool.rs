//! Capture local edge strokes and prepare selection inspection requests.

use crate::document_dimensions::GRID;
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};

type Point = [f64; 2];
pub(super) const MAX_POINTS: usize = 2048;

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct Guided {
    layer_id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    foreground: Option<Point>,
    #[serde(skip_serializing_if = "Option::is_none")]
    background: Option<Point>,
}

#[derive(Deserialize)]
struct Start {
    point: Point,
    radius: f64,
    amount: f64,
    guided: Option<Guided>,
}

#[derive(Serialize)]
pub(super) struct EdgeStroke {
    pub(super) points: Vec<Point>,
    radius: f64,
    amount: f64,
    #[serde(flatten, skip_serializing_if = "Option::is_none")]
    guided: Option<Guided>,
}

#[no_mangle]
pub extern "C" fn image_edge_contains(x: f64, y: f64) -> bool {
    [x, y].into_iter().all(|value| (0.0..=1.0).contains(&value))
}

impl EdgeStroke {
    pub(super) fn start(bytes: &[u8]) -> Option<Self> {
        let Start {
            point: [x, y],
            radius,
            amount,
            guided,
        } = serde_json::from_slice(bytes).ok()?;
        image_edge_contains(x, y).then(|| Self {
            points: vec![[x, y]],
            radius,
            amount,
            guided,
        })
    }
}

#[no_mangle]
pub extern "C" fn extend_image_edge(state: &mut EdgeStroke, x: f64, y: f64) {
    let [x, y] = [x, y].map(|value| value.clamp(0.0, 1.0));
    let [previous_x, previous_y] = *state.points.last().unwrap();
    if !((x - previous_x).hypot(y - previous_y) * GRID >= 2.0) {
        return;
    }
    if state.points.len() == MAX_POINTS {
        // Keep every other sample, preserving the original stroke order.
        for index in 1..MAX_POINTS / 2 {
            state.points[index] = state.points[index * 2];
        }
        state.points.truncate(MAX_POINTS / 2);
    }
    state.points.push([x, y]);
}

#[no_mangle]
pub extern "C" fn image_edge_points(state: &EdgeStroke) -> *const Point {
    state.points.as_ptr()
}

#[no_mangle]
pub extern "C" fn image_edge_point_count(state: &EdgeStroke) -> usize {
    state.points.len()
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Inspection {
    id: String,
    revision: u64,
    document_id: String,
    layer_id: Option<String>,
    display: String,
    selection: Option<Map<String, Value>>,
}

pub(super) fn inspection(bytes: &[u8]) -> Value {
    let Ok(mut request) = serde_json::from_slice::<Inspection>(bytes) else {
        return json!({"error": "边缘检查请求无效"});
    };
    if let Some(region) = &mut request.selection {
        region.shift_remove("outline");
    }
    let key = json!([
        request.id,
        request.revision,
        request.document_id,
        request.layer_id,
        request.display,
        request.selection,
    ])
    .to_string();
    let mut body = json!({
        "revision": request.revision, "documentId": request.document_id,
        "view": request.display, "selection": request.selection,
    });
    if let Some(layer) = request.layer_id {
        body["layerId"] = json!(layer);
    }
    json!({"key": key, "body": body})
}
