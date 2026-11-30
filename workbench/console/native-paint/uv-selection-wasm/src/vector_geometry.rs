//! Shared 3D vector input checks and length calculation.

use serde_json::Value;

pub(super) fn vector(value: &Value, limit: f64) -> Option<[f64; 3]> {
    let [x, y, z] = value.as_array()?.as_slice() else {
        return None;
    };
    let point = [x.as_f64()?, y.as_f64()?, z.as_f64()?];
    point
        .iter()
        .all(|number| number.abs() <= limit)
        .then_some(point)
}

pub(super) fn length(point: [f64; 3]) -> f64 {
    // Math.hypot normalizes by the largest component before summing the squares.
    let maximum = point.into_iter().map(f64::abs).fold(0.0, f64::max);
    if maximum == 0.0 {
        return 0.0;
    }
    let mut sum = 0.0;
    let mut compensation = 0.0;
    for number in point {
        let square = (number / maximum).powi(2);
        let adjusted = square - compensation;
        let next = sum + adjusted;
        compensation = (next - sum) - adjusted;
        sum = next;
    }
    maximum * sum.sqrt()
}
