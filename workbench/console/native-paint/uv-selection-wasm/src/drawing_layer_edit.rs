//! Author drawing-layer metadata without passing existing strokes through WASM.
use super::drawing_mask::apply_layer_geometry;
use super::drawing_stroke::clip_paint;
use super::drawing_validation::LAYER_FIELDS;
use super::layer_batch::identifier;
use serde::Deserialize;
use serde_json::{json, Map, Value};

const INVALID: &str = "图像图层参数无效";

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Request {
    action: String,
    patch: Option<Value>,
    size: [f64; 2],
    frame: Option<[f64; 4]>,
    layer_id: Option<Value>,
    kind: Option<Value>,
    #[serde(default)]
    id_in_use: bool,
    #[serde(default)]
    names: Vec<String>,
    #[serde(default)]
    previous: Value,
    #[serde(default)]
    asset: Value,
}

fn fields(
    patch: &Value,
    allowed: &[&str],
    error: &'static str,
) -> Result<Map<String, Value>, &'static str> {
    patch
        .as_object()
        .filter(|map| map.keys().all(|key| allowed.contains(&key.as_str())))
        .cloned()
        .ok_or(error)
}

fn clip_gradient(layer: &mut Map<String, Value>, request: &Request) {
    let Some(gradient) = layer.get_mut("gradient").and_then(Value::as_object_mut) else {
        return;
    };
    let clip = clip_paint(
        request.frame,
        Some(request.size),
        gradient.get("rect").unwrap_or(&Value::Null),
        gradient
            .get("clip")
            .is_some_and(|clip| !(clip.is_null() || *clip == false || *clip == 0 || *clip == "")),
    );
    gradient.extend(clip.as_object().unwrap().clone());
}

pub(super) fn defaults() -> Value {
    json!({"visible":true,"locked":false,"opacity":1,"blend":"normal","maskEnabled":false,"maskBase":1})
}

fn new_layer(request: Request) -> Result<Value, &'static str> {
    let group = request.action == "groupLayers";
    let invalid = if group {
        "新图层组参数无效"
    } else {
        INVALID
    };
    let id = request
        .layer_id
        .as_ref()
        .and_then(Value::as_str)
        .filter(|id| !request.id_in_use && identifier(id))
        .ok_or(invalid)?;
    let kind = if group {
        "group"
    } else {
        request
            .kind
            .as_ref()
            .and_then(Value::as_str)
            .ok_or(invalid)?
    };
    let patch = request
        .patch
        .as_ref()
        .map(|patch| fields(patch, if group { &["name"] } else { LAYER_FIELDS }, invalid))
        .transpose()?
        .unwrap_or_default();
    let title = match kind {
        "pixel" => "像素层",
        "image" => "图像层",
        "gradient" => "渐变填充",
        "adjustment" => "调整图层",
        "shape" => "形状层",
        "group" => "图层组",
        _ => return Err(invalid),
    };
    let mut layer = defaults();
    layer["id"] = json!(id);
    layer["kind"] = json!(kind);
    layer["name"] = if kind == "group" {
        let mut name = title.to_owned();
        let mut count = 1;
        while request.names.contains(&name) {
            count += 1;
            name = format!("{title} {count}");
        }
        layer["blend"] = json!("passThrough");
        json!(name)
    } else {
        json!(title)
    };
    match kind {
        "image" | "shape" => layer.as_object_mut().unwrap().extend([
            ("x".into(), json!(0.5)),
            ("y".into(), json!(0.5)),
            ("scale".into(), json!(1)),
            ("rotation".into(), json!(0)),
            ("stretch".into(), json!([1, 1])),
        ]),
        "adjustment" => layer["maskEnabled"] = json!(true),
        _ => {}
    }
    // The caller inserts the layer at the index computed by the tree planner.
    // Keep the patch separate so explicit clipping overrides its insertion default.
    let mut patch = patch;
    clip_gradient(&mut patch, &request);
    Ok(json!({"layer":layer,"patch":patch}))
}

fn update_layer(request: Request) -> Result<Value, &'static str> {
    let mut patch = fields(
        request.patch.as_ref().ok_or(INVALID)?,
        LAYER_FIELDS,
        INVALID,
    )?;
    if patch.contains_key("clipped") {
        return Err(INVALID);
    }
    clip_gradient(&mut patch, &request);
    let mut clear = Vec::new();
    if patch
        .get("asset")
        .is_some_and(|asset| Some(asset) != request.previous.get("asset"))
    {
        clear.extend(["text", "textOrigin", "textBaseline", "renderLink"]);
    }
    for key in [
        "maskGradient",
        "warp",
        "styles",
        "edgeDecontaminate",
        "blendIf",
    ] {
        if patch.get(key).is_some_and(Value::is_null) {
            clear.push(key);
        }
    }
    let mut previous = request.previous;
    let empty_mask = previous["maskEnabled"] == true
        && patch.get("maskEnabled") == Some(&Value::Bool(false))
        && !previous["maskRaster"].is_object()
        && previous["hasMaskStrokes"] != true;
    if empty_mask {
        previous["hasMaskStrokes"] = json!(true);
    }
    let mut current = previous.clone();
    current
        .as_object_mut()
        .ok_or(INVALID)?
        .extend(patch.clone());
    let dimensions = if current["kind"] == "shape" {
        &current["shape"]
    } else {
        &request.asset
    };
    let warp_step = apply_layer_geometry(&previous, &current, &mut patch, dimensions)?;
    Ok(json!({"patch":patch,"clear":clear,"emptyMask":empty_mask,"warpStep":warp_step}))
}

pub(super) fn process(bytes: &[u8]) -> Value {
    serde_json::from_slice::<Request>(bytes)
        .map_err(|_| INVALID)
        .and_then(|request| match request.action.as_str() {
            "addLayer" | "groupLayers" => new_layer(request),
            "updateLayer" => update_layer(request),
            _ => Err(INVALID),
        })
        .unwrap_or_else(|error| json!({"error":error}))
}
