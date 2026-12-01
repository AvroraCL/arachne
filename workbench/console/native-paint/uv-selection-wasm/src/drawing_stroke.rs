//! Prepare drawing commands while keeping stamp and selection arrays with the caller.
use super::document::document_frame_clip;
use super::document_dimensions::{default_frame, GRID};
use super::placement::{transform_image_space, IDENTITY_IMAGE_SPACE as IDENTITY};
use super::selection_command::{checked_transform, clear_stroke, vector};
use serde::Deserialize;
use serde_json::{json, Value};

const INVALID: &str = "图像笔触参数无效";
const FULL: [f64; 4] = [0.0, 0.0, 1.0, 1.0];

#[derive(Default, Deserialize)]
#[serde(default, rename_all = "camelCase")]
struct Request {
    action: String,
    kind: String,
    target: Value,
    alpha_locked: bool,
    mask_linked: bool,
    mask_space: Option<[f64; 6]>,
    mask_warp_index: usize,
    size: Option<[f64; 2]>,
    frame: Option<[f64; 4]>,
    rect: Value,
    explicit_clip: bool,
    stroke_keys: Option<Vec<String>>,
    erase: bool,
    clone_sources: Vec<Value>,
    brush_sources: Vec<(Value, bool)>,
    selection: Value,
}

fn clip(request: &Request) -> Value {
    clip_paint(
        request.frame,
        request.size,
        &request.rect,
        request.explicit_clip,
    )
}

pub(super) fn clip_paint(
    frame: Option<[f64; 4]>,
    size: Option<[f64; 2]>,
    rect: &Value,
    explicit_clip: bool,
) -> Value {
    if explicit_clip {
        return json!({});
    }
    let [width, height] = size.unwrap_or([GRID; 2]);
    let mut bounds = frame.unwrap_or_else(|| default_frame(width, height));
    document_frame_clip(&mut bounds);
    if bounds == FULL {
        return json!({});
    }
    let [left, top, right, bottom] = bounds;
    if let Some([l, t, r, b]) = rectangle(rect) {
        json!({"rect": [l.max(left), t.max(top), r.min(right), b.min(bottom)]})
    } else {
        json!({"clip": bounds})
    }
}

fn rectangle(value: &Value) -> Option<[f64; 4]> {
    let values = value.as_array()?;
    let [a, b, c, d] = <&[Value; 4]>::try_from(values.as_slice()).ok()?;
    Some([a.as_f64()?, b.as_f64()?, c.as_f64()?, d.as_f64()?])
}

pub(super) fn asset_id(value: &Value) -> Option<&str> {
    value.as_str().filter(|id| {
        id.len() == 64
            && id
                .bytes()
                .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
    })
}

fn brush(request: Request) -> Result<Value, &'static str> {
    let mask = match request.target.as_str() {
        Some("mask") => true,
        Some("pixels") if request.kind == "pixel" => false,
        _ => return Err("请在像素层或蒙版上绘制"),
    };
    if !request.stroke_keys.as_ref().is_some_and(|keys| {
        !keys.iter().any(|key| {
            matches!(
                key.as_str(),
                "strokeBlock" | "preserveAlpha" | "maskSpace" | "maskWarpIndex"
            )
        })
    }) {
        return Err(INVALID);
    }
    if !mask && request.alpha_locked && request.erase {
        return Err("请先解锁透明像素再擦除");
    }
    let clone_sources = request
        .clone_sources
        .iter()
        .map(|source| asset_id(source).ok_or("像素取样源无效"))
        .collect::<Result<Vec<_>, _>>()?;
    let brush_sources = request
        .brush_sources
        .iter()
        .map(|(source, valid)| {
            asset_id(source)
                .filter(|_| *valid)
                .ok_or("请选择工程中的笔刷图片")
        })
        .collect::<Result<Vec<_>, _>>()?;
    let mut patch = clip(&request);
    if mask {
        if let Some(space) = request.mask_space {
            patch["maskSpace"] = json!(space);
        }
        if request.mask_warp_index != 0 {
            patch["maskWarpIndex"] = json!(request.mask_warp_index);
        }
    } else if request.alpha_locked {
        patch["preserveAlpha"] = json!(true);
    }
    Ok(
        json!({"patch": patch, "target": if mask { "maskStrokes" } else { "strokes" },
              "cloneSources": clone_sources, "brushSources": brush_sources}),
    )
}

fn pixel_edit(request: Request) -> Result<Value, &'static str> {
    if request.kind != "pixel" {
        return Err("请选择像素层");
    }
    if request.alpha_locked {
        return Err("请先解锁透明像素再清除或变换");
    }
    let edit = &request.selection;
    if request.action != "transform" {
        return Ok(json!({"stroke": clear_stroke(edit, true, request.action == "cutPixels")?}));
    }
    checked_transform(edit, true)?;
    let mut plan = json!({"stroke":{"transformUV":edit}});
    let selected = edit["copy"] == true
        || ["coverage", "polygon", "regions"]
            .into_iter()
            .any(|key| edit.get(key).is_some())
        || edit["feather"].as_u64().is_some_and(|n| n > 0);
    if request.mask_linked && !selected && rectangle(&edit["rect"]) == Some(FULL) {
        let [dx, dy] = vector(&edit["offset"]).ok_or(INVALID)?;
        let [sx, sy] = vector(&edit["scale"]).ok_or(INVALID)?;
        let angle = edit["angle"].as_f64().ok_or(INVALID)?;
        let [x, y] = vector(&edit["pivot"]).unwrap_or([0.5, 0.5]);
        let mut space = request.mask_space.unwrap_or(IDENTITY);
        transform_image_space(&mut space, x, y, dx, dy, sx, sy, angle);
        plan["maskTransform"] = json!(space);
    }
    Ok(plan)
}

pub(super) fn process(bytes: &[u8]) -> Value {
    serde_json::from_slice::<Request>(bytes)
        .map_err(|_| INVALID)
        .and_then(|request| match request.action.as_str() {
            "stroke" => brush(request),
            "transform" | "clear" | "cutPixels" => pixel_edit(request),
            _ => Err(INVALID),
        })
        .unwrap_or_else(|error| json!({"error": error}))
}
