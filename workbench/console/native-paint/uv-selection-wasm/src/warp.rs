//! Editable warp geometry shared by the browser and project validation.

use super::placement::Affine;
use super::Point;
use serde_json::Value;
use std::slice::{from_raw_parts, from_raw_parts_mut};

const MESH: u32 = 1;
const SMOOTH: u32 = 2;
const IDENTITY: u32 = 3;
const TRIANGLES: [[usize; 3]; 8] = [
    [0, 1, 4],
    [0, 4, 3],
    [1, 2, 5],
    [1, 5, 4],
    [3, 4, 7],
    [3, 7, 6],
    [4, 5, 8],
    [4, 8, 7],
];
const RING: [usize; 8] = [0, 1, 2, 5, 8, 7, 6, 3];
const EPSILON: f64 = 1e-9;

fn det(a: Point, b: Point) -> f64 {
    a[0] * b[1] - a[1] * b[0]
}

fn cross(a: Point, b: Point, c: Point) -> f64 {
    det([b[0] - a[0], b[1] - a[1]], [c[0] - a[0], c[1] - a[1]])
}

fn inside(point: Point) -> bool {
    point
        .into_iter()
        .all(|axis| (-EPSILON..=1.0 + EPSILON).contains(&axis))
}

struct Quad {
    corner: Point,
    column: Point,
    row: Point,
    perspective: Point,
}

impl Quad {
    fn new([a, b, c, d]: [Point; 4]) -> Self {
        let bx = [b[0] - c[0], b[1] - c[1]];
        let by = [d[0] - c[0], d[1] - c[1]];
        let twist = [a[0] - b[0] + c[0] - d[0], a[1] - b[1] + c[1] - d[1]];
        let denominator = det(bx, by);
        let g = det(twist, by) / denominator;
        let h = det(bx, twist) / denominator;
        Self {
            corner: a,
            column: [(1.0 + g) * b[0] - a[0], (1.0 + g) * b[1] - a[1]],
            row: [(1.0 + h) * d[0] - a[0], (1.0 + h) * d[1] - a[1]],
            perspective: [g, h],
        }
    }

    fn project(&self, [u, v]: Point) -> Point {
        let [g, h] = self.perspective;
        let scale = 1.0 + g * u + h * v;
        std::array::from_fn(|i| (self.corner[i] + self.column[i] * u + self.row[i] * v) / scale)
    }

    fn inverse(&self, [x, y]: Point) -> Option<Point> {
        let [g, h] = self.perspective;
        let col = [self.column[0] - x * g, self.column[1] - y * g];
        let row = [self.row[0] - x * h, self.row[1] - y * h];
        let rhs = [x - self.corner[0], y - self.corner[1]];
        let divisor = det(col, row);
        (divisor.abs() > 1e-10).then(|| [det(rhs, row) / divisor, det(col, rhs) / divisor])
    }
}

fn mesh_point(points: &[Point], point: Point, inverse: bool) -> Option<Point> {
    let regular: [Point; 9] = std::array::from_fn(|i| [(i % 3) as f64 / 2.0, (i / 3) as f64 / 2.0]);
    let (from, to) = if inverse {
        (points, &regular[..])
    } else {
        (&regular[..], points)
    };
    for triangle in TRIANGLES {
        let [a, b, c] = triangle.map(|i| from[i]);
        let divisor = cross(a, b, c);
        let weights =
            [cross(point, b, c), cross(a, point, c), cross(a, b, point)].map(|n| n / divisor);
        if weights.into_iter().all(|n| n >= -EPSILON) {
            return Some(std::array::from_fn(|axis| {
                triangle
                    .into_iter()
                    .zip(weights)
                    .map(|(i, weight)| to[i][axis] * weight)
                    .sum()
            }));
        }
    }
    None
}

type Basis = ([usize; 4], [f64; 4], [f64; 4]);

fn basis(knots: &[f64], q: f64) -> Basis {
    let i = knots
        .partition_point(|&knot| knot <= q)
        .saturating_sub(1)
        .min(knots.len() - 2);
    let p = i.saturating_sub(1);
    let next = i + 1;
    let n = (i + 2).min(knots.len() - 1);
    let width = knots[next] - knots[i];
    let t = (q - knots[i]) / width;
    let t2 = t * t;
    let t3 = t2 * t;
    let a = (t3 - 2.0 * t2 + t) * width / (knots[next] - knots[p]);
    let b = (t3 - t2) * width / (knots[n] - knots[i]);
    let da = (3.0 * t2 - 4.0 * t + 1.0) / (knots[next] - knots[p]);
    let db = (3.0 * t2 - 2.0 * t) / (knots[n] - knots[i]);
    let d = (6.0 * t2 - 6.0 * t) / width;
    (
        [p, i, next, n],
        [
            -a,
            1.0 + 2.0 * t3 - 3.0 * t2 - b,
            3.0 * t2 - 2.0 * t3 + a,
            b,
        ],
        [-da, d - db, -d + da, db],
    )
}

struct Smooth<'a> {
    points: &'a [Point],
    u: &'a [f64],
    v: &'a [f64],
}

impl Smooth<'_> {
    fn sample(&self, [u, v]: Point) -> [Point; 3] {
        let (cols, x, dx) = basis(self.u, u);
        let (rows, y, dy) = basis(self.v, v);
        let (mut point, mut du, mut dv) = ([0.0; 2], [0.0; 2], [0.0; 2]);
        for j in 0..4 {
            for i in 0..4 {
                let p = self.points[rows[j] * self.u.len() + cols[i]];
                let (weight, wx, wy) = (x[i] * y[j], dx[i] * y[j], x[i] * dy[j]);
                for axis in 0..2 {
                    point[axis] += weight * p[axis];
                    du[axis] += wx * p[axis];
                    dv[axis] += wy * p[axis];
                }
            }
        }
        [point, du, dv]
    }

    fn inverse(&self, [x, y]: Point) -> Option<Point> {
        let (mut u, mut v) = (x.clamp(0.0, 1.0), y.clamp(0.0, 1.0));
        for _ in 0..16 {
            let [point, du, dv] = self.sample([u, v]);
            let error = [x - point[0], y - point[1]];
            if error[0].hypot(error[1]) < EPSILON {
                return Some([u, v]);
            }
            let jacobian = det(du, dv);
            if jacobian <= 1e-10 {
                break;
            }
            let step_u = det(error, dv) / jacobian;
            let step_v = det(du, error) / jacobian;
            let limit = 1.0_f64.max(step_u.abs() / 0.125).max(step_v.abs() / 0.125);
            u = (u + step_u / limit).clamp(-0.125, 1.125);
            v = (v + step_v / limit).clamp(-0.125, 1.125);
        }
        None
    }

    fn is_valid(&self) -> bool {
        fn valid_knots(knots: &[f64]) -> bool {
            knots.first() == Some(&0.0)
                && knots.last() == Some(&1.0)
                && knots.windows(2).all(|k| k[1] - k[0] >= 1.0 / 4096.0)
        }
        fn samples(knots: &[f64]) -> impl Iterator<Item = f64> + '_ {
            knots
                .windows(2)
                .flat_map(|k| (0..4).map(move |i| k[0] + (k[1] - k[0]) * f64::from(i) / 4.0))
                .chain(std::iter::once(1.0))
        }
        valid_knots(self.u)
            && valid_knots(self.v)
            && samples(self.v).all(|v| {
                samples(self.u).all(|u| {
                    let [_, du, dv] = self.sample([u, v]);
                    det(du, dv) > 1e-5
                })
            })
    }
}

fn valid_mesh(points: &[Point]) -> bool {
    if !TRIANGLES
        .into_iter()
        .all(|[a, b, c]| cross(points[a], points[b], points[c]) > 1e-5)
    {
        return false;
    }
    let ring = RING.map(|i| points[i]);
    for i in 0..ring.len() {
        let (a, b) = (ring[i], ring[(i + 1) % ring.len()]);
        for j in i + 2..ring.len() {
            if i == 0 && j == ring.len() - 1 {
                continue;
            }
            let (c, d) = (ring[j], ring[(j + 1) % ring.len()]);
            if cross(a, b, c) * cross(a, b, d) <= 0.0
                && cross(c, d, a) * cross(c, d, b) <= 0.0
                && (0..2).all(|axis| {
                    a[axis].min(b[axis]).max(c[axis].min(d[axis]))
                        <= a[axis].max(b[axis]).min(c[axis].max(d[axis]))
                })
            {
                return false;
            }
        }
    }
    true
}

fn point_count(kind: u32, nu: usize, nv: usize) -> usize {
    match kind {
        MESH => 9,
        SMOOTH => nu * nv,
        IDENTITY => 0,
        _ => 4,
    }
}

enum Warp<'a> {
    Identity,
    Quad(Quad),
    Mesh(&'a [Point]),
    Smooth(Smooth<'a>),
}

impl<'a> Warp<'a> {
    fn read(data: &'a [f64], kind: u32, nu: usize, nv: usize) -> (Self, &'a [f64]) {
        let (u, data) = data.split_at(nu);
        let (v, data) = data.split_at(nv);
        let (points, tail) = data.split_at(2 * point_count(kind, nu, nv));
        let points = points.as_chunks::<2>().0;
        let warp = match kind {
            IDENTITY => Self::Identity,
            SMOOTH => Self::Smooth(Smooth { points, u, v }),
            MESH => Self::Mesh(points),
            _ => Self::Quad(Quad::new(points.try_into().unwrap())),
        };
        (warp, tail)
    }

    fn map(&self, point: Point, inverse: bool) -> Option<Point> {
        match self {
            Self::Identity => Some(point),
            Self::Quad(quad) if inverse => quad.inverse(point),
            Self::Quad(quad) => Some(quad.project(point)),
            Self::Mesh(mesh) => mesh_point(mesh, point, inverse),
            Self::Smooth(grid) if inverse => grid.inverse(point),
            Self::Smooth(grid) => Some(grid.sample(point)[0]),
        }
    }
}

fn valid_geometry(kind: u32, points: &[Point], u: &[f64], v: &[f64]) -> bool {
    if !points
        .iter()
        .flatten()
        .all(|n| n.is_finite() && n.abs() <= 8.0)
    {
        return false;
    }
    match kind {
        SMOOTH => Smooth { points, u, v }.is_valid(),
        MESH => valid_mesh(points),
        _ => (0..4).all(|i| cross(points[i], points[(i + 1) % 4], points[(i + 2) % 4]) > 1e-5),
    }
}

fn saved_warp(value: &Value) -> Option<bool> {
    let fields = value.as_object()?;
    let kind = match value["mode"].as_str()? {
        "mesh" => MESH,
        "smooth" => SMOOTH,
        "skew" | "distort" | "perspective" => 0,
        _ => return None,
    };
    let (u, v) = if kind == SMOOTH {
        if fields.len() != 4 {
            return None;
        }
        fn knots(values: &Value) -> Option<Vec<f64>> {
            let values = values.as_array().filter(|values| values.len() >= 2)?;
            values.iter().map(Value::as_f64).collect()
        }
        (knots(&value["u"])?, knots(&value["v"])?)
    } else {
        if fields.len() != 2 {
            return None;
        }
        (Vec::new(), Vec::new())
    };
    let count = if kind == SMOOTH {
        u.len().checked_mul(v.len())?
    } else {
        point_count(kind, 0, 0)
    };
    let points: Vec<Point> = value["points"]
        .as_array()
        .filter(|points| points.len() == count)?
        .iter()
        .map(crate::drawing_validation::vector::<2>)
        .collect::<Option<_>>()?;
    Some(valid_geometry(kind, &points, &u, &v))
}

pub(super) fn valid_saved_warp(value: &Value) -> bool {
    saved_warp(value).unwrap_or(false)
}

/// # Safety
/// The buffer starts with the knots and controls, followed by count writable
/// query pairs. The grid dimensions describe at least two knots per axis.
#[no_mangle]
pub unsafe extern "C" fn sample_image_warp(
    data: *mut f64,
    kind: u32,
    nu: usize,
    nv: usize,
    count: usize,
    inverse: bool,
    allow_outside: bool,
) {
    let length = nu + nv + 2 * point_count(kind, nu, nv);
    let (parameters, queries) = unsafe {
        (
            from_raw_parts(data, length),
            from_raw_parts_mut(data.add(length).cast::<Point>(), count),
        )
    };
    let (warp, _) = Warp::read(parameters, kind, nu, nv);
    for point in queries {
        let result = if inverse || allow_outside || inside(*point) {
            warp.map(*point, inverse)
        } else {
            None
        };
        *point = result
            .filter(|&q| !inverse || allow_outside || inside(q))
            .unwrap_or([f64::NAN; 2]);
    }
}

/// Apply a linked mask's warp history to one or more gradient/guide points.
/// # Safety
/// The buffer holds current and authored affine matrices, followed by steps
/// in traversal order. A step contains two affine matrices and two warp
/// payloads. Each warp payload starts with kind and knot counts, then has
/// the knots and controls used by sample_image_warp. Count writable points
/// follow the parameters at length.
#[no_mangle]
pub unsafe extern "C" fn map_image_mask_points(
    data: *mut f64,
    length: usize,
    steps: usize,
    count: usize,
    inverse: bool,
) {
    fn read_warp(data: &[f64]) -> (Warp<'_>, &[f64]) {
        let [kind, nu, nv, data @ ..] = data else {
            unreachable!()
        };
        Warp::read(data, *kind as u32, *nu as usize, *nv as usize)
    }

    let (parameters, points) = unsafe {
        (
            from_raw_parts(data, length),
            from_raw_parts_mut(data.add(length).cast::<Point>(), count),
        )
    };
    let (spaces, mut remaining) = parameters.split_at(12);
    let [current, authored]: [[f64; 6]; 2] = spaces.as_chunks::<6>().0.try_into().unwrap();
    let (input, output) = if inverse {
        (Affine(current), Affine(authored))
    } else {
        (Affine(authored), Affine(current))
    };
    for point in points.iter_mut() {
        *point = input.undo(*point);
    }
    for _ in 0..steps {
        let (matrices, warps) = remaining.split_at(12);
        let [space, placement]: [[f64; 6]; 2] = matrices.as_chunks::<6>().0.try_into().unwrap();
        let (space, placement) = (Affine(space), Affine(placement));
        let (from, warps) = read_warp(warps);
        let (to, tail) = read_warp(warps);
        remaining = tail;
        let (from, to) = if inverse { (to, from) } else { (from, to) };
        for point in points.iter_mut() {
            let uv = placement.undo(space.apply(*point));
            if let Some(source) = from.map(uv, true).filter(|&p| inside(p)) {
                if let Some(mapped) = to.map(source, false) {
                    *point = space.undo(placement.apply(mapped));
                }
            }
        }
    }
    for point in points {
        *point = output.apply(*point);
    }
}

/// # Safety
/// Data holds count writable control points. Constrained edits use four corners.
#[no_mangle]
pub unsafe extern "C" fn drag_image_warp_control(
    data: *mut Point,
    count: usize,
    mode: u32,
    index: usize,
    x: f64,
    y: f64,
) -> bool {
    if index >= count || mode != 0 && count != 4 {
        return false;
    }
    let points = unsafe { from_raw_parts_mut(data, count) };
    if mode == 0 {
        points[index] = [x, y];
    } else {
        let delta = [x - points[index][0], y - points[index][1]];
        let axis = usize::from(delta[0].abs() < delta[1].abs());
        let neighbor = [[1, 0, 3, 2], [3, 2, 1, 0]][axis][index];
        points[index][axis] += delta[axis];
        if mode == 1 {
            points[neighbor][axis] += delta[axis];
        } else {
            points[neighbor][axis] -= delta[axis];
        }
    }
    true
}

/// # Safety
/// The first eight values hold four corners; all sixteen are writable.
#[no_mangle]
pub unsafe extern "C" fn image_quad_css_transform(data: *mut f64, width: f64, height: f64) {
    let corners = unsafe { *data.cast::<[Point; 4]>() };
    let Quad {
        corner: [x, y],
        column: [a, b],
        row: [c, d],
        perspective: [g, h],
    } = Quad::new(corners);
    unsafe {
        *data.cast::<[f64; 16]>() = [
            a / width,
            b / width,
            0.0,
            g / width,
            c / height,
            d / height,
            0.0,
            h / height,
            0.0,
            0.0,
            1.0,
            0.0,
            x,
            y,
            0.0,
            1.0,
        ];
    }
}
