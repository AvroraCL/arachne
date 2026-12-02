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

pub(crate) fn unit(point: Point) -> Point {
    let length = dot(point, point).sqrt().max(1e-20);
    point.map(|value| value / length)
}
