//! Validate editable geometry and its saved selection and mask references.

use super::{affine, exact, unit, vector};
use crate::document_dimensions::GRID;
use crate::drawing_style::{integer, rgb};
use crate::selection_command::{clipped_shape, SHAPE_FIELDS};
use serde_json::Value;

const GRADIENT: &[&str] = &["kind", "start", "end", "colors", "alpha", "clip"];
const MASK_GRADIENT: &[&str] = &["maskSpace", "maskWarpIndex"];

pub(crate) fn gradient_has_extent(x1: f64, y1: f64, x2: f64, y2: f64) -> bool {
    (x2 - x1).hypot(y2 - y1) >= 1.0 / GRID
}

fn color_pair(value: &Value, mask: bool) -> bool {
    value.as_array().is_some_and(|stops| {
        stops.len() == 2
            && stops.iter().all(|color| {
                if !rgb(color) {
                    return false;
                }
                let hex = color.as_str().unwrap().as_bytes();
                !mask
                    || (hex[1..3].eq_ignore_ascii_case(&hex[3..5])
                        && hex[1..3].eq_ignore_ascii_case(&hex[5..7]))
            })
    })
}

fn gradient(value: &Value, mask: bool) -> Result<(), &'static str> {
    let invalid = "渐变方向或颜色无效";
    let fields = value.as_object().ok_or(invalid)?;
    let [x1, y1] = vector::<2>(&value["start"]).ok_or(invalid)?;
    let [x2, y2] = vector::<2>(&value["end"]).ok_or(invalid)?;
    if fields.keys().any(|key| {
        let key = key.as_str();
        !(GRADIENT.contains(&key)
            || SHAPE_FIELDS.contains(&key)
            || mask && MASK_GRADIENT.contains(&key))
    }) || !matches!(value["kind"].as_str(), Some("linear" | "radial"))
        || ![x1, y1, x2, y2].iter().all(|n| n.abs() <= GRID)
        || !gradient_has_extent(x1, y1, x2, y2)
        || !color_pair(&value["colors"], mask)
        || !value["alpha"]
            .as_array()
            .is_some_and(|stops| stops.len() == 2 && stops.iter().all(unit))
        || mask && value.get("maskSpace").is_some_and(|space| !affine(space))
    {
        return Err(invalid);
    }
    if fields.contains_key("clip") || SHAPE_FIELDS.iter().any(|key| fields.contains_key(*key)) {
        if clipped_shape(value, "clip", true).is_none() {
            return Err("选区填充参数无效");
        }
    }
    Ok(())
}

fn valid_shape(value: &Value) -> bool {
    let path = value["kind"] == "path";
    let effects = ["contours", "endWidth", "strokeEnd", "fillEnd", "fillAngle", "fillInterpolation", "mirror"];
    let valid_kind = if path {
        let valid_effects = value.get("endWidth").is_none_or(|v| integer(v, 0, 512))
            && ["strokeEnd", "fillEnd"].iter().all(|k| value.get(*k).is_none_or(rgb))
            && value.get("fillAngle").is_none_or(|v| v.as_f64().is_some_and(|n| n.abs() <= 180.))
            && value.get("fillInterpolation").is_none_or(|v| v == "sRGB" && rgb(&value["fillEnd"]))
            && value.get("mirror").is_none_or(|v| matches!(v.as_str(), Some("x" | "y" | "xy")));
        valid_effects &&
        serde_json::from_value::<crate::pen_path::PenPath>(value["geometry"].clone())
            .is_ok_and(|p| p.valid() && p.anchors.len() >= 2
                && (p.closed || value["fill"].is_null()) && value["cornerRadius"] == 0
                && value.get("contours").is_none_or(|extra|
                    serde_json::from_value::<Vec<crate::pen_path::PenPath>>(extra.clone())
                        .is_ok_and(|paths| crate::pen_path::valid_shape_contours(&p, &paths, !value["fill"].is_null()))))
    } else {
        effects.iter().all(|k| value.get(*k).is_none()) && value.get("geometry").is_none()
            && matches!(value["kind"].as_str(), Some("rectangle" | "ellipse"))
    };
    valid_kind && exact(
        value,
        &[
            "kind",
            "width",
            "height",
            "fill",
            "stroke",
            "strokeWidth",
            "cornerRadius",
            "geometry", "contours",
            "endWidth", "strokeEnd", "fillEnd", "fillAngle", "fillInterpolation", "mirror",
        ],
    )
        && integer(&value["width"], 1, 4096)
        && integer(&value["height"], 1, 4096)
        && ["fill", "stroke"]
            .iter()
            .all(|key| value.get(*key).is_some_and(|ink| ink.is_null() || rgb(ink)))
        // A pen layer may cover an 8K canvas with only 4096 local units.
        // Keep fractional subpixel strokes. Primitive tools still store u32.
        && if path {
            super::range(&value["strokeWidth"], 0., 512.)
        } else {
            integer(&value["strokeWidth"], 0, 512)
        }
        && integer(&value["cornerRadius"], 0, 2048)
}

#[no_mangle]
pub extern "C" fn image_shape_size(
    width: f64,
    height: f64,
    scale: f64,
    sx: f64,
    sy: f64,
    output: &mut [f64; 2],
) {
    let ratio = scale * GRID / width.max(height);
    *output = [width * ratio * sx.abs(), height * ratio * sy.abs()];
}

fn valid_mask_warp(step: &Value) -> bool {
    exact(step, &["from", "to", "space", "placement"])
        && (step["from"] != Value::Null || step["to"] != Value::Null)
        && ["from", "to"].iter().all(|key| {
            step.get(*key)
                .is_some_and(|warp| warp.is_null() || crate::warp::valid_saved_warp(warp))
        })
        && affine(&step["space"])
        && vector::<6>(&step["placement"]).is_some_and(|[a, b, c, d, x, y]| {
            [a, b, c, d, x, y].iter().all(|n| n.abs() <= 64.0) && a * d != b * c
        })
}

pub(super) fn validate_layer(layer: &Value, kind: &str) -> Result<(), &'static str> {
    let owns_coverage = |key: &str| {
        layer[key].get("coverage").is_none_or(|id| {
            layer["selectionSources"]
                .as_array()
                .is_some_and(|sources| sources.contains(id))
        })
    };
    if !owns_coverage("gradient") || !owns_coverage("maskGradient") {
        return Err("渐变选区覆盖图不存在");
    }
    if kind == "gradient" {
        gradient(&layer["gradient"], false)?;
    } else if layer.get("gradient").is_some() {
        return Err("请选择渐变填充层");
    }
    if (kind == "shape" && !valid_shape(&layer["shape"]))
        || (kind != "shape" && layer.get("shape").is_some())
    {
        return Err("图像形状参数无效");
    }
    if layer.get("warp").is_some_and(|warp| {
        !matches!(kind, "shape" | "image") || !crate::warp::valid_saved_warp(warp)
    }) {
        return Err("变形网格发生折叠或退化");
    }
    if let Some(mask) = layer.get("maskGradient") {
        gradient(mask, true)?;
    }
    let count = match layer.get("maskWarpSteps") {
        None => 0,
        Some(steps) => steps
            .as_array()
            .filter(|steps| steps.iter().all(valid_mask_warp))
            .ok_or("蒙版变形参数无效")?
            .len(),
    };
    if layer["maskGradient"]
        .get("maskWarpIndex")
        .is_some_and(|index| !integer(index, 0, count as i64))
    {
        return Err("蒙版变形参数无效");
    }
    Ok(())
}
