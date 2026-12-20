//! Validate paint commands before any sample buffer is allocated.
use super::{
    material_graph::{asset_id, color},
    material_stack::{layer_channels, layer_values},
    selection_command::{clipped_shape, vector, SHAPE_FIELDS},
    stroke_command::{valid_brush_settings, valid_brush_tip, valid_stamp, world_hit},
};
use serde::Deserialize;
use serde_json::{json, Value};

const ATTRIBUTES: &str = "不支持的属性";
const BRUSH: &str = "表面笔触参数无效";
const REGION: &str = "蒙版填充区域无效";
const FILL: &str = "选区填充参数无效";
const TIP: &str = "笔尖参数无效";

#[derive(Deserialize)]
struct Request {
    stroke: Value,
    mask: bool,
    image: bool,
}

fn fields(value: &Value, accept: impl Fn(&str) -> bool) -> Result<(), &'static str> {
    if value
        .as_object()
        .is_some_and(|map| map.keys().all(|key| accept(key)))
    {
        Ok(())
    } else {
        Err(ATTRIBUTES)
    }
}

fn unit(value: &Value) -> bool {
    value.as_f64().is_some_and(|n| (0.0..=1.0).contains(&n))
}

fn numeric(stroke: &Value, key: &str) -> f64 {
    stroke[key].as_f64().unwrap_or(f64::NAN)
}

fn count(value: &Value) -> Option<usize> {
    usize::try_from(value.as_u64()?).ok()
}

fn brush_tip(tip: &Value, image: bool, uv: bool, path: bool) -> Result<(), &'static str> {
    fields(tip, |key| {
        matches!(
            key,
            "angle" | "roundness" | "scatter" | "grain" | "seed" | "tipAsset" | "textureAsset"
        )
    })?;
    if !image
        || !uv
        || !path
        || !valid_brush_tip(
            numeric(tip, "angle"),
            numeric(tip, "roundness"),
            numeric(tip, "scatter"),
            numeric(tip, "grain"),
            numeric(tip, "seed"),
        )
        || ["tipAsset", "textureAsset"].into_iter().any(|key| {
            tip.get(key)
                .is_some_and(|id| !id.as_str().is_some_and(asset_id))
        })
    {
        return Err(TIP);
    }
    Ok(())
}

// Native and WebAssembly sin/cos can differ in the last decimal place.
fn matching_geometry(saved: &Value, expected: &Value) -> bool {
    match (saved, expected) {
        (Value::Null, Value::Null) => true,
        (Value::Array(a), Value::Array(b)) => {
            a.len() == b.len() && a.iter().zip(b).all(|(x, y)| matching_geometry(x, y))
        }
        _ => saved
            .as_f64()
            .zip(expected.as_f64())
            .is_some_and(|(a, b)| (a - b).abs() <= 1e-8),
    }
}

fn validate(request: Request) -> Result<bool, &'static str> {
    let Request {
        stroke,
        mask,
        image,
    } = request;
    if mask && stroke.get("region").is_some() {
        fields(&stroke, |key| {
            matches!(
                key,
                "region" | "hit" | "value" | "opacity" | "surfaceBinding"
            )
        })?;
        if !matches!(
            stroke["region"].as_str(),
            Some("triangle" | "polygon" | "mesh" | "island")
        ) || !vector(&stroke["hit"]).is_some_and(world_hit)
            || !unit(&stroke["value"])
            || !unit(&stroke["opacity"])
        {
            return Err(REGION);
        }
        return Ok(false);
    }
    let ink_field = |key: &str| {
        if mask {
            key == "value"
        } else if image {
            matches!(key, "color" | "erase")
        } else {
            matches!(key, "channels" | "values" | "erase")
        }
    };
    let common = |key: &str| {
        matches!(key, "uv" | "opacity")
            || (SHAPE_FIELDS.contains(&key) && (image || key != "coverage"))
            || ink_field(key)
            || image && key == "preserveAlpha"
    };
    let valid_ink = || {
        if mask {
            unit(&stroke["value"])
        } else if image {
            color(&stroke["color"]) && stroke["erase"].is_boolean()
        } else {
            layer_channels(&stroke["channels"])
                && layer_values(&stroke["values"])
                && stroke["erase"].is_boolean()
        }
    };
    let uv = stroke["uv"] == true;
    if stroke.get("rect").is_some() {
        fields(&stroke, |key| {
            common(key) || key == "rect" || mask && !image && key == "marking"
        })?;
        if let Some(meta) = stroke.get("marking") {
            // The normal UV polygon remains the render source, including in
            // saved projects. Only valid layouts can be reopened for editing.
            let plan = super::marking::layout(meta).map_err(|_| "标识参数无效")?;
            if ["rect", "regions", "polygon"]
                .iter()
                .any(|&k| !matching_geometry(&stroke[k], &plan["stroke"][k]))
                || stroke.get("feather").is_some()
                || stroke["value"].as_f64() != Some(1.)
                || stroke["opacity"].as_f64() != Some(1.)
            {
                return Err("标识蒙版与布局不一致");
            }
        }
        if !uv
            || clipped_shape(&stroke, "rect", image).is_none()
            || !unit(&stroke["opacity"])
            || !valid_ink()
        {
            return Err(FILL);
        }
        return Ok(false);
    }
    fields(&stroke, |key| {
        common(key)
            || matches!(
                key,
                "radius" | "hardness" | "stamps" | "mirrorX" | "clip" | "surfaceBinding"
            )
            || image
                && matches!(
                    key,
                    "flow" | "spacing" | "pressureMode" | "breaks" | "tip" | "clone" | "brushBlend" | "symmetry"
                )
    })?;
    let path = ["flow", "spacing", "breaks"]
        .into_iter()
        .any(|key| stroke.get(key).is_some());
    if let Some(tip) = stroke.get("tip") {
        brush_tip(tip, image, uv, path)?;
    }
    if (stroke.get("clip").is_some() && !uv)
        || ((stroke.get("clip").is_some()
            || SHAPE_FIELDS.iter().any(|key| stroke.get(key).is_some()))
            && clipped_shape(&stroke, "clip", image).is_none())
        || stroke.get("uv").is_some() && !uv
        || stroke
            .get("mirrorX")
            .is_some_and(|value| !value.is_boolean())
        || stroke
            .get("pressureMode")
            .is_some_and(|mode| !matches!(mode.as_str(), Some("size" | "both")))
        || !valid_ink()
    {
        return Err(BRUSH);
    }
    let stamps = count(&stroke["stamps"]).ok_or(BRUSH)?;
    let breaks = stroke.get("breaks").map_or(Some(0), count).ok_or(BRUSH)?;
    if !valid_brush_settings(
        numeric(&stroke, "radius"),
        numeric(&stroke, "hardness"),
        numeric(&stroke, "opacity"),
        numeric(&stroke, "flow"),
        numeric(&stroke, "spacing"),
        uv,
        image,
        stroke.get("mirrorX").is_some(),
        stroke.get("pressureMode").is_some(),
        path,
        stamps,
        breaks,
    ) {
        return Err(BRUSH);
    }
    Ok(true)
}

pub(super) fn process(bytes: &[u8]) -> Value {
    match serde_json::from_slice(bytes)
        .map_err(|_| ATTRIBUTES)
        .and_then(validate)
    {
        Ok(samples) => json!(samples),
        Err(error) => json!({"error":error}),
    }
}

pub(super) fn validate_saved_material(mut stroke: Value, mask: bool) -> Result<(), &'static str> {
    let uv = stroke["uv"] == true;
    let stamps = stroke.as_object_mut().and_then(|properties| {
        let stamps = properties.get_mut("stamps")?;
        let count = stamps.as_array().map(Vec::len);
        Some(std::mem::replace(stamps, json!(count)))
    });
    if validate(Request {
        stroke,
        mask,
        image: false,
    })? {
        let stamps = stamps.as_ref().and_then(Value::as_array).ok_or(BRUSH)?;
        for stamp in stamps {
            let samples = stamp
                .as_array()
                .filter(|stamp| stamp.len() <= 7)
                .ok_or(BRUSH)?;
            let mut values = [0.0; 7];
            for (value, sample) in values.iter_mut().zip(samples) {
                *value = sample.as_f64().ok_or(BRUSH)?;
            }
            if !valid_stamp(&values[..samples.len()], uv) {
                return Err(BRUSH);
            }
        }
    }
    Ok(())
}
