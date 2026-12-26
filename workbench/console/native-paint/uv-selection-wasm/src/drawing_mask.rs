//! Plan edits to a drawing layer's mask without copying its stroke buffers.
use super::placement::{
    prepare_image_placement, transform_image_space, IDENTITY_IMAGE_SPACE as IDENTITY,
};
use super::selection_command::SHAPE_FIELDS;
use serde::Deserialize;
use serde_json::{json, Value};
use std::collections::HashSet;

pub(super) const MASK_FIELDS: &[&str] = &[
    "maskStrokes",
    "maskGradient",
    "maskRaster",
    "maskDensity",
    "maskFeather",
    "maskLinked",
    "maskTransform",
    "maskWarpSteps",
];
const INVALID: &str = "图像蒙版命令无效";
const MISSING: &str = "图像图层没有蒙版";

#[derive(Deserialize)]
#[serde(untagged)]
enum Ink {
    Value(f64),
    Block(bool),
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Transform {
    pivot: [f64; 2],
    offset: [f64; 2],
    scale: [f64; 2],
    angle: f64,
}

#[derive(Default, Deserialize)]
#[serde(default, rename_all = "camelCase")]
struct Source {
    is_target: bool,
    exists: bool,
    fields: Vec<String>,
    selection_sources: Vec<String>,
    brush_sources: Vec<String>,
    locked: bool,
}

#[derive(Default, Deserialize)]
#[serde(default, rename_all = "camelCase")]
struct Request {
    action: String,
    exists: bool,
    reveal: Value,
    selection_fields: Vec<String>,
    base: Option<f64>,
    raster_inverted: Option<bool>,
    colors: Option<Vec<String>>,
    inks: Vec<Ink>,
    unlinked: bool,
    space: Option<[f64; 6]>,
    transform: Value,
    source: Option<Source>,
    copy: Value,
    selection_sources: Vec<String>,
    brush_sources: Vec<String>,
}

fn layer_pose(layer: &Value) -> Option<[f64; 6]> {
    let [sx, sy] = super::drawing_validation::vector(&layer["stretch"])?;
    Some([
        layer["x"].as_f64()?,
        layer["y"].as_f64()?,
        layer["scale"].as_f64()?,
        sx,
        sy,
        layer["rotation"].as_f64()?,
    ])
}

pub(super) fn apply_layer_geometry(
    previous: &Value,
    layer: &Value,
    patch: &mut serde_json::Map<String, Value>,
    dimensions: &Value,
) -> Result<Option<Value>, &'static str> {
    use super::drawing_validation::vector;
    let linked =
        layer["maskLinked"] != false && matches!(layer["kind"].as_str(), Some("image" | "shape"));
    let has_mask = layer["maskEnabled"] == true
        || previous["hasMaskStrokes"] == true
        || layer["maskGradient"].is_object()
        || layer["maskRaster"].is_object();
    let mut space = vector(&layer["maskTransform"]);
    if linked && has_mask {
        if let (Some(before), Some(after)) = (layer_pose(previous), layer_pose(layer)) {
            let mut frames = [space.unwrap_or(IDENTITY), before, after];
            if retain_linked_mask_transform(&mut frames) {
                space = Some(frames[0]);
                patch.insert("maskTransform".into(), json!(frames[0]));
            }
        }
    }
    let has_strokes = previous["maskStrokeCount"].as_u64().unwrap_or(0) != 0;
    let capture_warp = patch.contains_key("warp")
        && (has_strokes
            || previous["maskGradient"].is_object()
            || previous["maskRaster"].is_object());
    let mut step = None;
    if capture_warp {
        let (from, to) = (&previous["warp"], &layer["warp"]);
        if !to.is_null() && !super::warp::valid_saved_warp(to) {
            return Err("变形网格发生折叠或退化");
        }
        if linked && from != to {
            let [x, y, scale, sx, sy, rotation] = layer_pose(layer).ok_or("图像素材无效")?;
            let width = dimensions["width"].as_f64().ok_or("图像素材无效")?;
            let height = dimensions["height"].as_f64().ok_or("图像素材无效")?;
            let mut placement = [[0.0; 6]; 2];
            prepare_image_placement(&mut placement, width, height, scale, sx, sy, rotation, x, y);
            step = Some(json!({"from": from, "to": to,
                "space": space.unwrap_or(IDENTITY), "placement": placement[1]}));
        }
    }
    if let Some(gradient) = patch
        .get_mut("maskGradient")
        .filter(|value| value.is_object())
    {
        if let Some(space) = space.filter(|_| gradient["maskSpace"].is_null()) {
            gradient["maskSpace"] = json!(space);
        }
        let count = previous["maskWarpCount"].as_u64().unwrap_or(0) + u64::from(step.is_some());
        if count != 0 && gradient["maskWarpIndex"].is_null() {
            gradient["maskWarpIndex"] = json!(count);
        }
    }
    Ok(step)
}

pub(super) fn reset() -> Value {
    json!({"clear": MASK_FIELDS, "patch": {"maskEnabled": false, "maskBase": 1}})
}

fn invert(request: Request) -> Result<Value, &'static str> {
    if !request.exists {
        return Err(MISSING);
    }
    let mut plan = json!({"target": {
        "patch": {"maskBase": 1.0 - request.base.ok_or(INVALID)?}
    }});
    if let Some(inverted) = request.raster_inverted {
        plan["raster"] = if inverted {
            json!({"clear": ["inverted"]})
        } else {
            json!({"patch": {"inverted": true}})
        };
    }
    if let Some(colors) = request.colors {
        let reversed = colors
            .iter()
            .map(|color| {
                let gray = color
                    .get(1..3)
                    .and_then(|hex| u8::from_str_radix(hex, 16).ok())
                    .ok_or("渐变方向或颜色无效")?;
                Ok(format!("#{}", format!("{:02x}", 255 - gray).repeat(3)))
            })
            .collect::<Result<Vec<_>, &str>>()?;
        plan["gradient"] = json!({"patch": {"colors": reversed}});
    }
    let strokes = request
        .inks
        .into_iter()
        .map(|ink| match ink {
            Ink::Value(value) => json!({"patch": {"value": 1.0 - value}}),
            Ink::Block(false) => json!({"patch": {"inverted": true}}),
            Ink::Block(true) => json!({"clear": ["inverted"]}),
        })
        .collect::<Vec<_>>();
    plan["strokes"] = json!(strokes);
    Ok(plan)
}

fn transform(request: Request) -> Result<Value, &'static str> {
    const TRANSFORM: &str = "蒙版变换参数无效";
    if !request.exists || !request.unlinked {
        return Err("请先解除蒙版与图层的链接");
    }
    let edit: Transform = serde_json::from_value(request.transform).map_err(|_| TRANSFORM)?;
    if !edit.pivot.iter().all(|n| (0.0..=1.0).contains(n))
        || !edit.offset.iter().all(|n| n.abs() <= 2.0)
        || !edit.scale.iter().all(|n| (0.05..=8.0).contains(&n.abs()))
        || edit.angle.abs() > 360.0
    {
        return Err(TRANSFORM);
    }
    let mut space = request.space.unwrap_or(IDENTITY);
    let [x, y] = edit.pivot;
    let [dx, dy] = edit.offset;
    let [sx, sy] = edit.scale;
    transform_image_space(&mut space, x, y, dx, dy, sx, sy, edit.angle);
    Ok(json!({"target": {"patch": {"maskTransform": space}}}))
}

fn merge(current: Vec<String>, source: Vec<String>) -> Option<Vec<String>> {
    if source.is_empty() {
        return None;
    }
    let mut seen = HashSet::new();
    Some(
        current
            .into_iter()
            .chain(source)
            .filter(|id| seen.insert(id.clone()))
            .collect(),
    )
}

fn transfer(request: Request) -> Result<Value, &'static str> {
    const SELECT_SOURCE: &str = "请选择另一个图层的蒙版";
    let copy = request.copy.as_bool().ok_or(SELECT_SOURCE)?;
    let source = request
        .source
        .filter(|source| source.exists && !source.is_target)
        .ok_or(SELECT_SOURCE)?;
    if source.locked && !copy {
        return Ok(json!({"error": "源图层或上级组已锁定", "status": 423}));
    }
    let fields = ["maskEnabled", "maskBase"]
        .into_iter()
        .chain(MASK_FIELDS.iter().copied())
        .filter(|key| source.fields.iter().any(|field| field == key))
        .collect::<Vec<_>>();
    let mut plan = json!({"target": reset(), "copyFields": fields});
    for (key, contents) in [
        (
            "selectionSources",
            merge(request.selection_sources, source.selection_sources),
        ),
        (
            "brushSources",
            merge(request.brush_sources, source.brush_sources),
        ),
    ] {
        if let Some(contents) = contents {
            plan["target"]["patch"][key] = json!(contents);
        }
    }
    if !copy {
        plan["source"] = reset();
    }
    Ok(plan)
}

fn edit(request: Request) -> Result<Value, &'static str> {
    match request.action.as_str() {
        "createMask" => {
            if request.exists {
                return Err("图像图层已有蒙版");
            }
            let reveal = request.reveal.as_bool().ok_or("请选择显示或隐藏蒙版")?;
            let selection = request
                .selection_fields
                .iter()
                .any(|key| key == "rect" || SHAPE_FIELDS.contains(&key.as_str()));
            let mut plan = json!({"target": {
                "patch": {"maskEnabled": true, "maskBase": u8::from(reveal ^ selection)}
            }});
            if selection {
                plan["createStroke"] = json!({"uv": true, "opacity": 1, "value": u8::from(reveal)});
            }
            Ok(plan)
        }
        "transferMask" => transfer(request),
        "invertMask" => invert(request),
        "transformMask" => transform(request),
        "removeMask" if !request.exists => Err(MISSING),
        "removeMask" => Ok(json!({"target": reset()})),
        _ => Err(INVALID),
    }
}

pub(super) fn process(bytes: &[u8]) -> Value {
    serde_json::from_slice(bytes)
        .map_err(|_| INVALID)
        .and_then(edit)
        .unwrap_or_else(|error| json!({"error": error}))
}

/// Apply geometry changes to a linked mask using the layer's original axes.
fn retain_linked_mask_transform(data: &mut [[f64; 6]; 3]) -> bool {
    let [space, previous, current] = data;
    if previous == current {
        return false;
    }
    let [px, py, p_scale, p_sx, p_sy, p_angle] = *previous;
    let [x, y, scale, sx, sy, angle] = *current;
    let sx = sx * scale / (p_sx * p_scale);
    let sy = sy * scale / (p_sy * p_scale);
    let (dx, dy) = (x - px, y - py);
    if sx == sy {
        transform_image_space(space, px, py, dx, dy, sx, sy, angle - p_angle);
    } else {
        transform_image_space(space, px, py, 0.0, 0.0, 1.0, 1.0, -p_angle);
        transform_image_space(space, px, py, dx, dy, sx, sy, angle);
    }
    true
}
