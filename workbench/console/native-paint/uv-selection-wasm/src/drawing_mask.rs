//! Plan edits to a drawing layer's mask without copying its stroke buffers.
use super::placement::{prepare_image_placement, transform_image_space};
use serde::Deserialize;
use serde_json::{json, Value};
use std::collections::HashSet;

const MASK_FIELDS: &[&str] = &[
    "maskStrokes",
    "maskGradient",
    "maskDensity",
    "maskFeather",
    "maskLinked",
    "maskTransform",
    "maskWarpSteps",
];
const IDENTITY: [f64; 6] = [1.0, 0.0, 0.0, 1.0, 0.0, 0.0];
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

#[derive(Deserialize)]
struct Placement {
    size: [f64; 2],
    stretch: [f64; 2],
    x: f64,
    y: f64,
    scale: f64,
    rotation: f64,
}

#[derive(Deserialize)]
struct WarpChange {
    #[serde(default)]
    from: Value,
    #[serde(default)]
    to: Value,
    placement: Option<Placement>,
}

#[derive(Default, Deserialize)]
#[serde(default, rename_all = "camelCase")]
struct Source {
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
    selection: bool,
    base: Option<f64>,
    colors: Vec<String>,
    inks: Vec<Ink>,
    unlinked: bool,
    space: Option<[f64; 6]>,
    transform: Value,
    source: Option<Source>,
    copy: Value,
    selection_sources: Vec<String>,
    brush_sources: Vec<String>,
    warp: Option<WarpChange>,
    gradient: Option<Value>,
    warp_count: usize,
}

fn author_geometry(mut request: Request) -> Result<Value, &'static str> {
    let mut step = None;
    if let Some(warp) = request.warp {
        if !warp.to.is_null() && !super::warp::valid_saved_warp(&warp.to) {
            return Err("变形网格发生折叠或退化");
        }
        if !request.unlinked && warp.from != warp.to {
            let Placement {
                size: [width, height],
                stretch: [sx, sy],
                x,
                y,
                scale,
                rotation,
            } = warp.placement.ok_or("图像素材无效")?;
            let mut placement = [[0.0; 6]; 2];
            prepare_image_placement(&mut placement, width, height, scale, sx, sy, rotation, x, y);
            step = Some(json!({"from": warp.from, "to": warp.to,
                "space": request.space.unwrap_or(IDENTITY), "placement": placement[1]}));
        }
    }
    if let Some(gradient) = request.gradient.as_mut() {
        if let Some(space) = request.space {
            if gradient["maskSpace"].is_null() {
                gradient["maskSpace"] = json!(space);
            }
        }
        let count = request.warp_count + usize::from(step.is_some());
        if count != 0 && gradient["maskWarpIndex"].is_null() {
            gradient["maskWarpIndex"] = json!(count);
        }
    }
    Ok(json!({"step": step, "gradient": request.gradient}))
}

fn reset() -> Value {
    json!({"clear": MASK_FIELDS, "patch": {"maskEnabled": false, "maskBase": 1}})
}

fn invert(request: Request) -> Result<Value, &'static str> {
    if !request.exists {
        return Err(MISSING);
    }
    let colors = request
        .colors
        .iter()
        .map(|color| {
            let gray = color
                .get(1..3)
                .and_then(|hex| u8::from_str_radix(hex, 16).ok())
                .ok_or("渐变方向或颜色无效")?;
            let reversed = format!("{:02x}", 255 - gray);
            Ok(format!("#{}", reversed.repeat(3)))
        })
        .collect::<Result<Vec<_>, &str>>()?;
    let inks = request
        .inks
        .into_iter()
        .map(|ink| match ink {
            Ink::Value(value) => json!(1.0 - value),
            Ink::Block(inverted) => json!(!inverted),
        })
        .collect::<Vec<_>>();
    Ok(
        json!({"patch": {"maskBase": 1.0 - request.base.ok_or(INVALID)?}, "colors": colors, "inks": inks}),
    )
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
    Ok(json!({"patch": {"maskTransform": space}}))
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
    let source = request.source.ok_or(SELECT_SOURCE)?;
    if source.locked && !copy {
        return Ok(json!({"error": "源图层或上级组已锁定", "status": 423}));
    }
    let fields = ["maskEnabled", "maskBase"]
        .into_iter()
        .chain(MASK_FIELDS.iter().copied())
        .filter(|key| source.fields.iter().any(|field| field == key))
        .collect::<Vec<_>>();
    let mut plan = reset();
    plan["fields"] = json!(fields);
    plan["move"] = json!(!copy);
    plan["selectionSources"] = json!(merge(request.selection_sources, source.selection_sources));
    plan["brushSources"] = json!(merge(request.brush_sources, source.brush_sources));
    Ok(plan)
}

fn edit(request: Request) -> Result<Value, &'static str> {
    match request.action.as_str() {
        "createMask" => {
            if request.exists {
                return Err("图像图层已有蒙版");
            }
            let reveal = request.reveal.as_bool().ok_or("请选择显示或隐藏蒙版")?;
            Ok(json!({
                "patch": {"maskEnabled": true, "maskBase": u8::from(reveal ^ request.selection)},
                "strokeValue": request.selection.then_some(u8::from(reveal))
            }))
        }
        "transferMask" => transfer(request),
        "authorGeometry" => author_geometry(request),
        "invertMask" => invert(request),
        "transformMask" => transform(request),
        "removeMask" if !request.exists => Err(MISSING),
        "removeMask" | "clearMask" => Ok(reset()),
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
#[no_mangle]
pub extern "C" fn retain_linked_mask_transform(data: &mut [[f64; 6]; 3]) -> bool {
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
