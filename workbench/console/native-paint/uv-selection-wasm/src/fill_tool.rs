//! Drawing bucket commands and source checks for sampling a displayed image.

use serde::Deserialize;
use serde_json::{json, Map, Value};

type Point = [f64; 2];

#[derive(Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
struct ImageTarget {
    id: Option<String>,
    revision: Option<u64>,
    document_id: Option<String>,
    layer_id: Option<String>,
    target: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct SampleFrame {
    id: Option<String>,
    revision: Option<u64>,
    document_id: Option<String>,
    inspect_mask: bool,
    draft: bool,
}

#[derive(Deserialize)]
#[serde(
    tag = "action",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
enum Request {
    Pointer {
        origin: ImageTarget,
        layer_id: String,
        point: Point,
        sample: bool,
        color: String,
        opacity: Option<u8>,
        tolerance: Option<u8>,
        contiguous: bool,
        selection: Option<Map<String, Value>>,
    },
    Commit {
        original: ImageTarget,
        current: ImageTarget,
    },
    SampleFrame {
        frame: SampleFrame,
        target: ImageTarget,
    },
}

pub(super) fn process(bytes: &[u8]) -> Value {
    let Ok(request) = serde_json::from_slice(bytes) else {
        return json!({"error": "颜色取样或填充参数无效"});
    };
    match request {
        Request::Pointer {
            origin,
            layer_id,
            point,
            sample,
            color,
            opacity,
            tolerance,
            contiguous,
            selection,
        } => {
            let (Some(opacity), Some(tolerance)) =
                (opacity.filter(|&value| value <= 100), tolerance)
            else {
                return Value::Null;
            };
            if !point.iter().all(|value| (0.0..=1.0).contains(value)) {
                return Value::Null;
            }
            if sample {
                return json!({"action": "sample"});
            }
            if opacity == 0 {
                return json!({"action": "ignore"});
            }
            let mut stroke = json!({
                "uv": true, "color": color, "erase": false, "opacity": f64::from(opacity) / 100.0,
                "flood": {"point": point, "tolerance": tolerance, "contiguous": contiguous},
            });
            stroke
                .as_object_mut()
                .unwrap()
                .extend(selection.unwrap_or_default());
            json!({"action": "fill", "operation": {
                "op": "image", "action": "stroke", "documentId": origin.document_id,
                "layerId": layer_id, "target": "pixels", "stroke": stroke,
            }})
        }
        Request::Commit { original, current } => json!(original == current),
        Request::SampleFrame { frame, target } => json!(
            !frame.inspect_mask
                && !frame.draft
                && frame.id == target.id
                && frame.revision == target.revision
                && frame.document_id == target.document_id
        ),
    }
}

#[no_mangle]
pub extern "C" fn image_sample_pixel_offset(
    bounds: &[f64; 4],
    width: u32,
    height: u32,
    u: f64,
    v: f64,
) -> i32 {
    if width == 0 || height == 0 || !u.is_finite() || !v.is_finite() {
        return -1;
    }
    let [left, top, right, bottom] = *bounds;
    let coordinate = |point: f64, min: f64, max: f64, size: u32| {
        ((point - min) * f64::from(size) / (max - min))
            .floor()
            .clamp(0., f64::from(size - 1)) as usize
    };
    let x = coordinate(u, left, right, width);
    let y = coordinate(v, top, bottom, height);
    ((y * width as usize + x) * 4) as i32
}
