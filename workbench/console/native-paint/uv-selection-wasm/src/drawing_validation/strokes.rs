//! Validate image stroke envelopes without copying stamps or selection geometry.
use super::{affine, exact, unit, vector};
use crate::selection_command::SHAPE_FIELDS;
use crate::stroke_storage;
use serde::Deserialize;
use serde_json::{json, Value};

const INVALID: &str = "图像笔触无效";

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Input {
    layers: Vec<Layer>,
    storage: Vec<stroke_storage::Group>,
    check_pending: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Layer {
    selections: Vec<String>,
    brushes: Vec<String>,
    samples: Vec<String>,
    warp_count: usize,
    pixels: Vec<Value>,
    masks: Vec<Value>,
}

fn owns(value: Option<&Value>, sources: &[String]) -> bool {
    value.is_none_or(|id| {
        id.as_str()
            .is_some_and(|id| sources.iter().any(|source| source == id))
    })
}

fn rgb(value: &Value) -> bool {
    value.as_str().is_some_and(|color| {
        color.len() == 7
            && color.starts_with('#')
            && color.as_bytes()[1..].iter().all(u8::is_ascii_hexdigit)
    })
}

fn brush_keys(value: &Value, fields: &[&str], shape: bool, extra: &[&str]) -> bool {
    value.as_object().is_some_and(|map| {
        map.keys().all(|key| {
            fields.contains(&key.as_str())
                || extra.contains(&key.as_str())
                || shape && SHAPE_FIELDS.contains(&key.as_str())
        })
    })
}

fn flood(stroke: &Value, mask: bool) -> Result<(), &'static str> {
    let fill = &stroke["flood"];
    if mask
        || !brush_keys(
            stroke,
            &[
                "uv",
                "flood",
                "opacity",
                "clip",
                "color",
                "erase",
                "preserveAlpha",
            ],
            true,
            &[],
        )
        || stroke["uv"] != true
        || stroke["erase"] != false
        || !rgb(&stroke["color"])
        || !unit(&stroke["opacity"])
        || !exact(fill, &["point", "tolerance", "contiguous"])
        || !vector::<2>(&fill["point"])
            .is_some_and(|point| point.into_iter().all(|n| (0.0..=1.0).contains(&n)))
        || !fill["tolerance"]
            .as_f64()
            .is_some_and(|n| (0.0..=255.0).contains(&n) && n.fract() == 0.0)
        || !fill["contiguous"].is_boolean()
    {
        return Err("油漆桶填充参数无效");
    }
    Ok(())
}

fn clone_source(
    stroke: &Value,
    source: &Value,
    owner: &Layer,
    mask: bool,
) -> Result<(), &'static str> {
    let kind = source.get("kind");
    if mask
        || stroke.get("rect").is_some()
        || stroke["erase"] != false
        || !exact(source, &["offset", "asset", "kind", "backdrop", "transform"])
        || !vector::<2>(&source["offset"])
            .is_some_and(|offset| offset.into_iter().all(|n| n.abs() <= 1.0))
        || source.get("transform").is_some_and(|v|kind.is_some() ||
            !vector::<4>(v).is_some_and(|[x,y,s,a]| (0.0..=1.0).contains(&x) && (0.0..=1.0).contains(&y)
                && (0.1..=10.0).contains(&s) && a.abs()<=180.0))
        || kind.is_some_and(|kind| kind != "heal" && kind != "spot")
        || kind.is_some() && source.get("asset").is_none()
        || (source["kind"] == "heal") != source.get("backdrop").is_some()
        || !["asset", "backdrop"]
            .iter()
            .all(|key| owns(source.get(key), &owner.samples))
    {
        return Err("仿制源偏移无效");
    }
    Ok(())
}

fn brush(stroke: &Value, owner: &Layer, mask: bool) -> Result<(), &'static str> {
    let fields = [
        "uv",
        "radius",
        "hardness",
        "opacity",
        "flow",
        "spacing",
        "pressureMode",
        "symmetry",
        "stamps",
        "breaks",
        "tip",
        "clone",
        "clip",
        "rect",
    ];
    let extra = if mask {
        &["value", "maskSpace", "maskWarpIndex"][..]
    } else {
        &["color", "erase", "preserveAlpha", "brushBlend"][..]
    };
    if !brush_keys(stroke, &fields, true, extra)
        || stroke["uv"] != true
        || !mask && !rgb(&stroke["color"])
    {
        return Err("图像只接受二维 RGB 笔触");
    }
    if stroke.get("maskSpace").is_some_and(|space| !affine(space)) {
        return Err("蒙版笔触变换无效");
    }
    if stroke.get("maskWarpIndex").is_some_and(|value| {
        !value.as_f64().is_some_and(|index| {
            (0.0..=owner.warp_count as f64).contains(&index) && index.fract() == 0.0
        })
    }) {
        return Err("蒙版笔触变形位置无效");
    }
    if let Some(mode) = stroke.get("brushBlend") {
        if mask || stroke["erase"] != false || stroke.get("clone").is_some()
            || mode == "passThrough" || crate::drawing_blend_mode::drawing_blend_mode(mode.as_str().ok_or(INVALID)?).is_err() {
            return Err("画笔混合模式无效");
        }
    }
    if let Some(sym) = stroke.get("symmetry") {
        if !exact(sym,&["mode","center","count"]) || stroke.get("clone").is_some()
            || !matches!(sym["mode"].as_str(),Some("x"|"y"|"dual"|"radial"))
            || !sym["count"].as_u64().is_some_and(|n|(2..=12).contains(&n))
            || !vector::<2>(&sym["center"]).is_some_and(|c|c.iter().all(|v|(0.0..=1.0).contains(v))) {
            return Err("绘制对称轴无效");
        }
    }
    let tip = &stroke["tip"];
    if !["tipAsset", "textureAsset"]
        .iter()
        .all(|key| owns(tip.get(key), &owner.brushes))
    {
        return Err("笔刷图片不存在");
    }
    if let Some(source) = stroke.get("clone") {
        clone_source(stroke, source, owner, mask)?;
    }
    Ok(())
}

fn validate_stroke(stroke: &Value, layer: &Layer, mask: bool) -> Result<(), &'static str> {
    if !stroke.is_object() {
        return Err(INVALID);
    }
    if stroke
        .get("preserveAlpha")
        .is_some_and(|value| value != true || mask || stroke["erase"] != false)
    {
        return Err("锁定透明度的笔触无效");
    }
    let transform = &stroke["transformUV"];
    if !owns(stroke.get("coverage"), &layer.selections)
        || !owns(transform.get("coverage"), &layer.selections)
    {
        return Err("笔触选区覆盖图不存在");
    }
    if transform.is_object() {
        if mask || !exact(stroke, &["transformUV"]) {
            return Err("图像变换无效");
        }
        return Ok(());
    }
    if stroke["clearUV"] == true {
        if mask
            || !brush_keys(stroke, &["clearUV", "cut"], true, &[])
            || stroke.get("cut").is_some_and(|cut| cut != true)
        {
            return Err("图像清除无效");
        }
        return Ok(());
    }
    if stroke.get("flood").is_some() {
        flood(stroke, mask)
    } else {
        brush(stroke, layer, mask)
    }
}

fn validate(input: Input) -> Result<(), &'static str> {
    stroke_storage::validate(&input.storage, false, input.check_pending)?;
    for layer in &input.layers {
        for (strokes, mask) in [(&layer.pixels, false), (&layer.masks, true)] {
            for stroke in strokes {
                validate_stroke(stroke, layer, mask)?;
            }
        }
    }
    Ok(())
}

pub(in super::super) fn process(bytes: &[u8]) -> Value {
    match serde_json::from_slice(bytes)
        .map_err(|_| INVALID)
        .and_then(validate)
    {
        Ok(()) => Value::Null,
        Err(error) => json!({"error": error}),
    }
}
