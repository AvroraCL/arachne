//! Validation shared by saved UV selection and image-selection commands.

use super::{MAX_POINTS, MAX_RINGS, MIN_EXTENT};
use crate::pen_path::PenPath;
use serde::Deserialize;
use serde_json::{json, Map, Value};

pub(super) const SHAPE_FIELDS: &[&str] = &["polygon", "regions", "feather", "coverage"];
pub(super) const SAVED_SELECTION_FIELDS: &[&str] = &[
    "name", "rect", "polygon", "regions", "feather", "coverage", "outline",
];
const ATTRIBUTES: &str = "不支持的属性";
const INVALID: &str = "选区参数无效";
const INVALID_TRANSFORM: &str = "选区变换参数无效";
const INVALID_SAMPLE: &str = "选区取样参数无效";
const INVALID_EDGE: &str = "局部修边参数无效";
const INVALID_EDIT: &str = "选区修改参数无效";
const SAMPLE_FIELDS: &[&str] = &[
    "revision",
    "documentId",
    "layerId",
    "source",
    "point",
    "tolerance",
    "contiguous",
    "operation",
    "previous",
    "pixels",
    "candidate",
    "transform",
    "path",
    "feather",
    "edge",
    "strokes",
];
const TRANSFORM_FIELDS: &[&str] = &[
    "rect",
    "offset",
    "scale",
    "angle",
    "copy",
    "interpolation",
    "pivot",
];

/// # Safety
/// The buffer holds one initialized UTF-8 chunk of the saved path.
#[no_mangle]
pub unsafe extern "C" fn valid_selection_outline_chunk(
    size: f64,
    total: usize,
    data: *const u8,
    length: usize,
) -> bool {
    size == 512.0
        && (1..=4 * 1024 * 1024).contains(&total)
        && unsafe { std::slice::from_raw_parts(data, length) }
            .iter()
            .all(|byte| byte.is_ascii_digit() || matches!(byte, b'M' | b'H' | b'V' | b' '))
}

pub(super) fn vector<const N: usize>(value: &Value) -> Option<[f64; N]> {
    let values = value.as_array()?;
    if values.len() != N {
        return None;
    }
    let mut result = [0.; N];
    for (dest, value) in result.iter_mut().zip(values) {
        *dest = value.as_f64()?;
    }
    Some(result)
}

fn rect([left, top, right, bottom]: [f64; 4]) -> bool {
    [left, top, right, bottom]
        .into_iter()
        .all(|v| (0.0..=1.0).contains(&v))
        && right - left >= MIN_EXTENT
        && bottom - top >= MIN_EXTENT
}

#[no_mangle]
pub extern "C" fn valid_selection_rect(left: f64, top: f64, right: f64, bottom: f64) -> bool {
    rect([left, top, right, bottom])
}

fn polygon(value: &Value, [left, top, right, bottom]: [f64; 4], limit: usize) -> Option<usize> {
    let ring = value.as_array()?;
    let tolerance = 1e-9;
    let valid = (3..=limit).contains(&ring.len())
        && ring.iter().all(|point| {
            vector::<2>(point).is_some_and(|[u, v]| {
                (0.0..=1.0).contains(&u)
                    && (0.0..=1.0).contains(&v)
                    && (left - tolerance..=right + tolerance).contains(&u)
                    && (top - tolerance..=bottom + tolerance).contains(&v)
            })
        });
    valid.then_some(ring.len())
}

fn regions(value: &Value, bounds: [f64; 4]) -> Option<()> {
    let regions = value.as_array()?;
    if !(1..=MAX_RINGS).contains(&regions.len()) {
        return None;
    }
    let (mut ring_count, mut point_count) = (0, 0);
    for region in regions {
        let rings = region.as_array()?;
        ring_count += rings.len();
        if rings.is_empty() || ring_count > MAX_RINGS {
            return None;
        }
        for ring in rings {
            point_count += polygon(ring, bounds, MAX_POINTS)?;
            if point_count > MAX_POINTS {
                return None;
            }
        }
    }
    Some(())
}

fn shape(request: &Value, image: bool, bounds: [f64; 4]) -> Option<()> {
    let (polygon_value, regions_value) = (request.get("polygon"), request.get("regions"));
    if let Some(coverage) = request.get("coverage") {
        let hash = coverage.as_str()?;
        if !image
            || polygon_value.is_some()
            || regions_value.is_some()
            || hash.len() != 64
            || !hash
                .bytes()
                .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
        {
            return None;
        }
    }
    if let Some(feather) = request.get("feather") {
        let amount = feather.as_f64()?;
        if !(0.0..=256.0).contains(&amount) || amount.fract() != 0.0 {
            return None;
        }
    }
    match (polygon_value, regions_value) {
        (Some(value), None) => polygon(value, bounds, 256).map(|_| ()),
        (None, Some(value)) => regions(value, bounds),
        (None, None) => Some(()),
        _ => None,
    }
}

fn transform(value: &Value) -> Option<()> {
    let offset = vector::<2>(value.get("offset")?)?;
    let scale = vector::<2>(value.get("scale")?)?;
    let angle = value.get("angle")?.as_f64()?;
    let limit = if let Some(pivot) = value.get("pivot") {
        if !vector::<2>(pivot)?.iter().all(|v| v.abs() <= 8.0) {
            return None;
        }
        8.0
    } else {
        2.0
    };
    (offset.iter().all(|v| v.abs() <= limit)
        && scale.iter().all(|v| (0.05..=8.0).contains(&v.abs()))
        && (-360.0..=360.0).contains(&angle)
        && value.get("copy").is_none_or(Value::is_boolean)
        && value
            .get("interpolation")
            .is_none_or(|mode| matches!(mode.as_str(), Some("linear" | "nearest"))))
    .then_some(())
}

pub(super) fn clipped_shape(request: &Value, key: &str, image: bool) -> Option<()> {
    let bounds = vector::<4>(request.get(key)?)?;
    if !rect(bounds) {
        return None;
    }
    shape(request, image, bounds)
}

fn shape_field(key: &str, image: bool) -> bool {
    SHAPE_FIELDS.contains(&key) && (image || key != "coverage")
}

pub(super) fn checked_transform(value: &Value, image: bool) -> Result<(), &'static str> {
    value
        .as_object()
        .filter(|fields| {
            fields
                .keys()
                .all(|key| TRANSFORM_FIELDS.contains(&key.as_str()) || shape_field(key, image))
        })
        .ok_or(ATTRIBUTES)?;
    clipped_shape(value, "rect", image)
        .and_then(|()| transform(value))
        .ok_or(INVALID_TRANSFORM)
}

pub(super) fn clear_stroke(value: &Value, image: bool, cut: bool) -> Result<Value, &'static str> {
    let error = if image {
        "选区填充参数无效"
    } else {
        INVALID
    };
    clipped_shape(value, "rect", image).ok_or(error)?;
    let mut stroke = json!({"clearUV":value["rect"]});
    for &key in SHAPE_FIELDS {
        if let Some(field) = value.get(key) {
            stroke[key] = field.clone();
        }
    }
    if cut {
        stroke["cut"] = json!(true);
    }
    Ok(stroke)
}

pub(super) fn material_selection_stroke(
    value: &Value,
    move_pixels: bool,
) -> Result<Value, &'static str> {
    if !move_pixels {
        return clear_stroke(value, false, false);
    }
    checked_transform(value, false)?;
    let mut transform = Map::new();
    for key in ["rect"]
        .into_iter()
        .chain(SHAPE_FIELDS.iter().copied())
        .chain(["offset", "scale", "angle", "pivot"])
    {
        if let Some(field) = value.get(key) {
            transform.insert(key.to_owned(), field.clone());
        }
    }
    transform.insert(
        "interpolation".to_owned(),
        value
            .get("interpolation")
            .cloned()
            .unwrap_or(json!("linear")),
    );
    if value["copy"] == true {
        transform.insert("copy".to_owned(), json!(true));
    }
    Ok(json!({"transformUV":transform}))
}

pub(super) fn saved_material_selection(value: &Value) -> Result<(), &'static str> {
    let fields = value.as_object().ok_or(ATTRIBUTES)?;
    if let Some(transform) = fields.get("transformUV") {
        if fields.len() != 1 {
            return Err(ATTRIBUTES);
        }
        return checked_transform(transform, false);
    }
    if fields
        .keys()
        .any(|key| key != "clearUV" && !shape_field(key, false))
    {
        return Err(ATTRIBUTES);
    }
    clipped_shape(value, "clearUV", false).ok_or(INVALID)
}

fn fields(value: &Value, allowed: &[&str]) -> Result<(), &'static str> {
    value
        .as_object()
        .filter(|object| object.keys().all(|key| allowed.contains(&key.as_str())))
        .map(|_| ())
        .ok_or(ATTRIBUTES)
}

fn unit_point(value: &Value) -> bool {
    vector::<2>(value).is_some_and(|point| point.into_iter().all(|n| (0.0..=1.0).contains(&n)))
}

fn integer(value: &Value, min: f64, max: f64) -> bool {
    value
        .as_f64()
        .is_some_and(|n| n.fract() == 0.0 && (min..=max).contains(&n))
}

fn local_edge(value: &Value, refining: bool) -> Result<(), &'static str> {
    fields(
        value,
        &[
            "points",
            "radius",
            "amount",
            "layerId",
            "foreground",
            "background",
        ],
    )?;
    let hints = [value.get("foreground"), value.get("background")];
    let valid_hints = match value.get("layerId") {
        Some(layer) => layer.is_string() && hints.into_iter().flatten().all(unit_point),
        None => hints.into_iter().all(|hint| hint.is_none()),
    };
    let valid_points = value["points"]
        .as_array()
        .is_some_and(|points| (1..=super::edge_tool::MAX_POINTS).contains(&points.len()) && points.iter().all(unit_point));
    if !refining
        || !valid_points
        || !integer(&value["radius"], 2.0, 512.0)
        || !integer(&value["amount"], -64.0, 64.0)
        || !valid_hints
    {
        return Err(INVALID_EDGE);
    }
    Ok(())
}

fn validate_sample(value: &Value) -> Result<(), &'static str> {
    fields(value, SAMPLE_FIELDS)?;
    let source = value["source"].as_str().ok_or(INVALID_SAMPLE)?;
    match source {
        "wand" | "colorRange" => {
            let contiguous = value.get("contiguous");
            if !unit_point(&value["point"])
                || !integer(&value["tolerance"], 0.0, 255.0)
                || if source == "wand" {
                    contiguous.is_none_or(|v| !v.is_boolean())
                } else {
                    contiguous.is_some()
                }
            {
                return Err(INVALID_SAMPLE);
            }
        }
        "alpha" | "visibleAlpha" | "mask" | "refine" | "path" => {
            if ["point", "tolerance", "contiguous"]
                .iter()
                .any(|key| value.get(key).is_some())
            {
                return Err(INVALID_SAMPLE);
            }
        }
        _ => return Err(INVALID_SAMPLE),
    }

    let path = value.get("path");
    let feather = value.get("feather");
    let valid_path = if source == "path" {
        path.and_then(|path| PenPath::deserialize(path).ok())
            .is_some_and(|path| path.closed && path.valid())
            && value.get("layerId").is_none()
            && feather.is_none_or(|feather| integer(feather, 0.0, 256.0))
    } else {
        path.is_none() && feather.is_none()
    };
    if !valid_path {
        return Err("请选择有效的闭合路径");
    }

    let refining = source == "refine";
    let operation = value["operation"].as_str().unwrap_or_default();
    if operation == "localEdge" {
        local_edge(&value["edge"], refining)?;
    } else if value.get("edge").is_some() {
        return Err(INVALID_EDGE);
    }
    if operation == "quickMask" {
        let strokes = value["strokes"].as_array().ok_or(INVALID_EDIT)?;
        if !refining || !(1..=1024).contains(&strokes.len()) || strokes.iter().any(|s| {
            fields(s, &["points", "radius", "opacity", "protect"]).is_err()
                || !integer(&s["radius"], 1., 512.)
                || !integer(&s["opacity"], 0., 255.)
                || !s["protect"].is_boolean()
                || !s["points"].as_array().is_some_and(|p| {
                    (1..=8192).contains(&p.len()) && p.iter().all(unit_point)
                })
        }) {
            return Err(INVALID_EDIT);
        }
    } else if value.get("strokes").is_some() {
        return Err(INVALID_EDIT);
    }
    let combine = matches!(operation, "add" | "subtract" | "intersect");
    let pixels = value.get("pixels");
    match operation {
        "replace" | "add" | "subtract" | "intersect" => {
            if pixels.is_some() {
                return Err(INVALID_EDIT);
            }
        }
        "expand" | "contract" | "smooth" if refining => {
            if pixels.is_none_or(|pixels| !integer(pixels, 1.0, 256.0)) {
                return Err(INVALID_EDIT);
            }
        }
        "invert" | "reshape" | "localEdge" | "quickMask" if refining && pixels.is_none() => {}
        _ => return Err(INVALID_EDIT),
    }
    let previous = value.get("previous");
    let candidate = value.get("candidate");
    for selection in [previous, candidate].into_iter().flatten() {
        fields(
            selection,
            &["rect", "polygon", "regions", "feather", "coverage"],
        )?;
        clipped_shape(selection, "rect", true).ok_or("当前选区无效")?;
    }
    let reshape = value.get("transform");
    if candidate.is_some() != (refining && combine) || reshape.is_some() != (operation == "reshape")
    {
        return Err(INVALID_EDIT);
    }
    if let Some(reshape) = reshape {
        fields(reshape, &["offset", "scale", "angle", "pivot"])?;
        if !unit_point(&reshape["pivot"]) {
            return Err("选区变换中心无效");
        }
        if previous.is_none() || transform(reshape).is_none() {
            return Err(INVALID_TRANSFORM);
        }
    }
    if refining
        && (value.get("layerId").is_some()
            || previous.is_none()
                && matches!(
                    operation,
                    "expand" | "contract" | "smooth" | "localEdge" | "replace"
                ))
    {
        return Err("请先在画布上建立选区");
    }
    Ok(())
}

#[derive(Deserialize)]
#[serde(tag = "action")]
enum EditValidation {
    #[serde(rename = "transform")]
    Transform { value: Value, image: bool },
    #[serde(rename = "storedMaterial")]
    StoredMaterial { value: Value },
    #[serde(rename = "sample")]
    Sample { value: Value },
}

pub(super) fn validate_edit(bytes: &[u8]) -> Value {
    match serde_json::from_slice(bytes)
        .map_err(|_| ATTRIBUTES)
        .and_then(|command| match command {
            EditValidation::Transform { value, image } => checked_transform(&value, image),
            EditValidation::StoredMaterial { value } => saved_material_selection(&value),
            EditValidation::Sample { value } => validate_sample(&value),
        }) {
        Ok(()) => Value::Null,
        Err(error) => json!({"error":error}),
    }
}

fn validated(request: &Value) -> Option<()> {
    clipped_shape(request, "rect", request.get("image")?.as_bool()?)?;
    if let Some(value) = request.get("transform") {
        transform(value)?;
    }
    Some(())
}

pub(super) fn valid(bytes: &[u8]) -> bool {
    serde_json::from_slice(bytes)
        .ok()
        .is_some_and(|request| validated(&request).is_some())
}
