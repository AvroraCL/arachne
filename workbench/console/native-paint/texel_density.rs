//! Singular values of the map from a scene triangle to a texture plane.
//! Pass normalized UV for shape correction, pixel coordinates for px/m.
type Point = [f64; 3];
type Uv = [f64; 2];

pub(crate) fn stretch([a, b, c]: [Point; 3], [p, q, r]: [Uv; 3]) -> Option<(f64, f64, f64)> {
    let sub = |x: Point, y: Point| [x[0] - y[0], x[1] - y[1], x[2] - y[2]];
    let dot = |x: Point, y: Point| x[0] * y[0] + x[1] * y[1] + x[2] * y[2];
    let (x, y) = (sub(b, a), sub(c, a));
    let n = [
        x[1] * y[2] - x[2] * y[1],
        x[2] * y[0] - x[0] * y[2],
        x[0] * y[1] - x[1] * y[0],
    ];
    let surface = dot(n, n).sqrt();
    let (u, v) = (
        [q[0] - p[0], q[1] - p[1], 0.],
        [r[0] - p[0], r[1] - p[1], 0.],
    );
    let paper = (u[0] * v[1] - u[1] * v[0]).abs();
    let (xx, yy, uu, vv) = (dot(x, x), dot(y, y), dot(u, u), dot(v, v));
    if surface <= xx.max(yy) * 1e-12 || paper <= uu.max(vv) * 1e-12 {
        return None;
    }
    let h = ((xx * vv + yy * uu - 2. * dot(x, y) * dot(u, v)) / (2. * surface * paper)).max(1.);
    Some((h + (h * h - 1.).sqrt(), surface, paper))
}

// The geometric mean can hide a severely undersampled axis.
pub(crate) fn minimum((ratio, surface, paper): (f64, f64, f64)) -> f64 {
    (paper / surface / ratio).sqrt()
}
