//! Clone and repair source selection and stroke parameters.

use serde::Deserialize;
use serde_json::{json, Value};

type Point = [f64; 2];

#[derive(Deserialize, PartialEq)]
#[serde(rename_all = "lowercase")]
enum Tool {
    Clone,
    Heal,
    Spot,
}

#[derive(Deserialize)]
struct Source {
    key: Option<String>,
    point: Point,
    offset: Option<Point>,
    asset: Option<String>,
}

#[derive(Deserialize)]
struct Backdrop {
    owner: String,
    asset: Option<String>,
}

#[derive(Deserialize)]
#[serde(
    tag = "action",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
enum Request {
    Scope {
        tool: Option<Tool>,
        project_id: Option<String>,
        document_id: Option<String>,
        layer_id: Option<String>,
        revision: Option<u64>,
        mode: String,
        enabled: bool,
        pixel_layer: bool,
        locked: bool,
        mask_target: bool,
    },
    Pick {
        tool: Option<Tool>,
        mode: String,
        key: Option<String>,
        point: Point,
    },
    Stroke {
        tool: Option<Tool>,
        key: Option<String>,
        owner: String,
        point: Option<Point>,
        aligned: bool,
        mask_target: bool,
        source: Option<Source>,
        backdrop: Option<Backdrop>,
    },
}

pub(super) fn process(bytes: &[u8]) -> Value {
    let Ok(request) = serde_json::from_slice(bytes) else {
        return json!({"error": "仿制或修复取样参数无效"});
    };
    match request {
        Request::Scope {
            tool,
            project_id,
            document_id,
            layer_id,
            revision,
            mode,
            enabled,
            pixel_layer,
            locked,
            mask_target,
        } => {
            let key = document_id
                .as_ref()
                .filter(|value| !value.is_empty())
                .map(|_| json!([project_id, document_id, layer_id]).to_string());
            let tool_name = match tool {
                Some(Tool::Clone) => "clone",
                Some(Tool::Heal) => "heal",
                Some(Tool::Spot) => "spot",
                None => "",
            };
            let owner = json!([tool_name, key, revision, mode]).to_string();
            let repair = matches!(tool, Some(Tool::Heal | Tool::Spot))
                && enabled
                && pixel_layer
                && !locked
                && !mask_target;
            let capture = match (project_id, document_id, layer_id, revision) {
                (Some(project), Some(document), Some(layer), Some(revision)) => json!({
                    "project": project, "body": {
                        "documentId": document, "layerId": layer,
                        "revision": revision, "mode": mode,
                    }
                }),
                _ => Value::Null,
            };
            json!({"key": key, "owner": owner, "repair": repair, "capture": capture})
        }
        Request::Pick {
            tool,
            mode,
            key,
            point,
        } => {
            let instant = match tool {
                Some(Tool::Clone) => mode == "current",
                Some(Tool::Heal) => false,
                _ => return Value::Null,
            };
            json!({"instant": instant, "source": {"key": key, "point": point, "offset": null}})
        }
        Request::Stroke {
            tool,
            key,
            owner,
            point,
            aligned,
            mask_target,
            source,
            backdrop,
        } => {
            if mask_target {
                return Value::Null;
            }
            let backdrop = backdrop
                .filter(|data| data.owner == owner)
                .and_then(|data| data.asset);
            if matches!(tool, Some(Tool::Heal | Tool::Spot)) && backdrop.is_none() {
                return json!({"capture": true});
            }
            if tool == Some(Tool::Spot) {
                return json!({"stroke": {"offset": [0, 0], "kind": "spot", "asset": backdrop}});
            }
            let (Some(point), Some(source)) = (point, source.filter(|source| source.key == key))
            else {
                return Value::Null;
            };
            let offset = aligned
                .then_some(source.offset)
                .flatten()
                .unwrap_or_else(|| [source.point[0] - point[0], source.point[1] - point[1]]);
            let mut stroke = json!({"offset": offset});
            if let Some(asset) = source.asset {
                stroke["asset"] = json!(asset);
            }
            if tool == Some(Tool::Heal) {
                stroke["kind"] = json!("heal");
                stroke["backdrop"] = json!(backdrop);
            }
            json!({"stroke": stroke})
        }
    }
}

#[no_mangle]
pub extern "C" fn clone_image_marker(values: &mut [Point; 3], follow: bool, scale: f64, angle: f64) -> bool {
    let [source, target, offset] = *values;
    let position = if follow {
        let (s,c) = angle.to_radians().sin_cos();
        let dx = (target[0] + offset[0] - source[0]) / scale;
        let dy = (target[1] + offset[1] - source[1]) / scale;
        [source[0] + c*dx + s*dy, source[1] - s*dx + c*dy]
    } else {
        source
    };
    values[0] = position;
    position.iter().all(|value| (0.0..=1.0).contains(value))
}
