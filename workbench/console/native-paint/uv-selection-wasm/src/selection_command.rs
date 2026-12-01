//! Validation shared by saved UV selection and image-selection commands.

use super::{MAX_POINTS, MAX_RINGS, MIN_EXTENT};
use serde_json::Value;

pub(super) const SHAPE_FIELDS: &[&str] = &["polygon", "regions", "feather", "coverage"];
pub(super) const SAVED_SELECTION_FIELDS: &[&str] = &[
    "name", "rect", "polygon", "regions", "feather", "coverage", "outline",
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
