//! Shared double-precision mesh vector operations.

pub(crate) type Point = [f64; 3];
pub(crate) type Triangle = [Point; 3];

pub(crate) fn difference(a: Point, b: Point) -> Point {
    [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
}

pub(crate) fn cross(a: Point, b: Point) -> Point {
    [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
}

pub(crate) fn dot(a: Point, b: Point) -> f64 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

/// Blender's Vector.dot rounds the products to float32 before accumulating.
pub(crate) fn blender_dot(a: [f32; 3], b: [f32; 3]) -> f64 {
    0.0 + f64::from(a[0] * b[0]) + f64::from(a[1] * b[1]) + f64::from(a[2] * b[2])
}

/// Match Mathutils Vector.normalized(), including degenerate vectors.
pub(crate) fn blender_unit(vector: [f32; 3]) -> [f32; 3] {
    let squared = vector
        .iter()
        .rev()
        .fold(0.0_f64, |sum, &value| sum + f64::from(value).powi(2));
    if squared > 1e-35 {
        let scale = 1.0 / squared.sqrt() as f32;
        vector.map(|value| value * scale)
    } else {
        [0.0; 3]
    }
}

pub(crate) fn unit(point: Point) -> Point {
    let length = dot(point, point).sqrt().max(1e-20);
    point.map(|value| value / length)
}
