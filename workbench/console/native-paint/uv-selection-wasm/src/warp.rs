//! Editable warp geometry shared by the browser and project validation.

use super::placement::{placed_image_point, Affine};
use super::Point;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::slice::{from_raw_parts, from_raw_parts_mut};

pub(super) mod session;

const MESH: u32 = 1;
const SMOOTH: u32 = 2;
const IDENTITY: u32 = 3;
const CORNERS: [Point; 4] = [[0., 0.], [1., 0.], [1., 1.], [0., 1.]];
const REGULAR_MESH: [Point; 9] = [
    [0., 0.],
    [0.5, 0.],
    [1., 0.],
    [0., 0.5],
    [0.5, 0.5],
    [1., 0.5],
    [0., 1.],
    [0.5, 1.],
    [1., 1.],
];
const DENSITIES: [usize; 4] = [2, 3, 4, 5];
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
    let (from, to) = if inverse {
        (points, &REGULAR_MESH[..])
    } else {
        (&REGULAR_MESH[..], points)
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
        (Self::geometry(kind, points, u, v), tail)
    }

    fn geometry(kind: u32, points: &'a [Point], u: &'a [f64], v: &'a [f64]) -> Self {
        match kind {
            IDENTITY => Self::Identity,
            SMOOTH => Self::Smooth(Smooth { points, u, v }),
            MESH => Self::Mesh(points),
            _ => Self::Quad(Quad::new(points.try_into().unwrap())),
        }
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

#[derive(Clone, PartialEq, Serialize)]
pub(super) struct SavedGeometry {
    mode: String,
    #[serde(skip)]
    kind: u32,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    u: Vec<f64>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    v: Vec<f64>,
    points: Vec<Point>,
}

impl SavedGeometry {
    fn warp(&self) -> Warp<'_> {
        Warp::geometry(self.kind, &self.points, &self.u, &self.v)
    }

    pub(super) fn is_mesh(&self) -> bool { self.kind == MESH || self.kind == SMOOTH }

    pub(super) fn points(&self) -> &[Point] { &self.points }

    pub(super) fn map(&self, point: Point, inverse: bool) -> Option<Point> {
        self.warp().map(point, inverse)
    }
}

fn saved_warp(value: &Value) -> Option<SavedGeometry> {
    let fields = value.as_object()?;
    let mode = value["mode"].as_str()?;
    let kind = match mode {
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
    Some(SavedGeometry { mode: mode.into(), kind, points, u, v })
}

pub(super) fn valid_saved_warp(value: &Value) -> bool {
    saved_warp(value)
        .is_some_and(|saved| valid_geometry(saved.kind, &saved.points, &saved.u, &saved.v))
}

#[derive(Deserialize)]
pub(super) struct MaskWarpStep {
    space: [f64; 6],
    placement: [f64; 6],
    #[serde(default, deserialize_with = "optional_warp")]
    from: Option<SavedGeometry>,
    #[serde(default, deserialize_with = "optional_warp")]
    to: Option<SavedGeometry>,
}

pub(super) fn optional_warp<'de, D: serde::Deserializer<'de>>(input: D) -> Result<Option<SavedGeometry>, D::Error> {
    Option::<Value>::deserialize(input)?
        .map(|value| saved_warp(&value).ok_or_else(|| serde::de::Error::custom("蒙版变形参数无效")))
        .transpose()
}

fn mask_warp_point(point: Point, space: Affine, placement: Affine, from: &Warp<'_>, to: &Warp<'_>) -> Point {
    let uv = placement.undo(space.apply(point));
    from.map(uv, true)
        .filter(|&source| inside(source))
        .and_then(|source| to.map(source, false))
        .map_or(point, |mapped| space.undo(placement.apply(mapped)))
}

impl MaskWarpStep {
    pub(super) fn map(&self, point: Point, inverse: bool) -> Point {
        let from = self.from.as_ref().map_or(Warp::Identity, SavedGeometry::warp);
        let to = self.to.as_ref().map_or(Warp::Identity, SavedGeometry::warp);
        let (from, to) = if inverse { (&to, &from) } else { (&from, &to) };
        mask_warp_point(point, Affine(self.space), Affine(self.placement), from, to)
    }
}

fn sample_mesh(source: &Warp<'_>, u: &[f64], v: &[f64]) -> Value {
    let points: Vec<_> = v
        .iter()
        .flat_map(|&y| {
            u.iter().map(move |&x| {
                let point = [x, y];
                if matches!(source, Warp::Identity) || inside(point) {
                    source.map(point, false)
                } else {
                    None
                }
            })
        })
        .collect();
    json!({"mode": "smooth", "u": u, "v": v, "points": points})
}

fn uniform_knots(cells: usize) -> Result<Vec<f64>, &'static str> {
    if !(1..=super::document_dimensions::EDITING_SIDE as usize).contains(&cells) {
        return Err("网格密度无效");
    }
    Ok((0..=cells).map(|i| i as f64 / cells as f64).collect())
}

#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
enum MeshAxis {
    U,
    V,
}

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "camelCase")]
enum MeshEdit {
    Densities,
    Switch {
        mode: String,
        source: Option<Value>,
    },
    Resize {
        cells: usize,
        source: Option<Value>,
    },
    Resample {
        u: Vec<f64>,
        v: Vec<f64>,
        source: Option<Value>,
    },
    Insert {
        source: Value,
        axis: MeshAxis,
        index: usize,
    },
}

fn with_source(
    value: Option<Value>,
    edit: impl FnOnce(Warp<'_>) -> Result<Value, &'static str>,
) -> Result<Value, &'static str> {
    let source = value
        .as_ref()
        .map(|value| saved_warp(value).ok_or("变形网格无效"))
        .transpose()?;
    edit(source.as_ref().map_or(Warp::Identity, SavedGeometry::warp))
}

impl MeshEdit {
    fn plan(self) -> Result<Value, &'static str> {
        match self {
            Self::Densities => Ok(json!(DENSITIES)),
            Self::Switch { mode, source } => with_source(source, |warp| {
                if mode == "smooth" {
                    let knots = [0.0, 0.5, 1.0];
                    return Ok(sample_mesh(&warp, &knots, &knots));
                }
                let corners = CORNERS.map(|point| warp.map(point, false));
                let points = match mode.as_str() {
                    "skew" | "perspective" | "distort" => json!(corners),
                    "mesh" => {
                        let quad = Quad::new(corners.map(|point| point.unwrap_or([f64::NAN; 2])));
                        json!(REGULAR_MESH.map(|point| quad.project(point)))
                    }
                    _ => return Err("变形方式无效"),
                };
                Ok(json!({"mode": mode, "points": points}))
            }),
            Self::Resize { cells, source } => with_source(source, |warp| {
                let knots = uniform_knots(cells)?;
                Ok(sample_mesh(&warp, &knots, &knots))
            }),
            Self::Resample { u, v, source } => {
                with_source(source, |warp| Ok(sample_mesh(&warp, &u, &v)))
            }
            Self::Insert {
                source,
                axis,
                index,
            } => with_source(Some(source), |warp| {
                let Warp::Smooth(smooth) = &warp else {
                    return Err("请选择平滑网格变形");
                };
                if index >= smooth.points.len() {
                    return Err("变形控制点无效");
                }
                let (column, row) = (index % smooth.u.len(), index / smooth.u.len());
                let mut u = smooth.u.to_vec();
                let mut v = smooth.v.to_vec();
                let (values, position) = match axis {
                    MeshAxis::U => (&mut u, column),
                    MeshAxis::V => (&mut v, row),
                };
                let next = position.min(values.len() - 2) + 1;
                values.insert(next, (values[next - 1] + values[next]) / 2.0);
                let selected = match axis {
                    MeshAxis::U => row * u.len() + next,
                    MeshAxis::V => next * u.len() + column,
                };
                Ok(json!({"warp": sample_mesh(&warp, &u, &v), "index": selected}))
            }),
        }
    }
}

pub(super) fn edit_mesh(bytes: &[u8]) -> Value {
    match serde_json::from_slice::<MeshEdit>(bytes)
        .map_err(|_| "变形网格参数无效")
        .and_then(MeshEdit::plan)
    {
        Ok(plan) => plan,
        Err(error) => json!({"error": error}),
    }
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

// Reproject the cached, already masked layer from its saved placement to the
// draft. Quad-to-quad maps are exact with homogeneous interpolation. The mesh
// diagonal matches TRIANGLES; only curved surfaces need subdivision.
#[cfg(target_arch = "wasm32")]
#[no_mangle]
pub unsafe extern "C" fn image_warp_triangles(
    data: *mut f64, from: u32, fu: usize, fv: usize, to: u32, tu: usize, tv: usize, capacity: usize,
) -> usize {
    let length = 6 + fu + fv + tu + tv + 2 * (point_count(from, fu, fv) + point_count(to, tu, tv));
    // SAFETY: caller passes placement, two packed Warp descriptors, then
    // capacity writable f64s in a separate suffix of the coordinate arena.
    let input = unsafe { from_raw_parts(data, length) };
    let (old, tail) = Warp::read(&input[6..], from, fu, fv);
    let (new, _) = Warp::read(tail, to, tu, tv);
    let placement = input[..6].try_into().unwrap();
    let cells = if from == SMOOTH || to == SMOOTH { 32 }
        else if from == MESH || to == MESH { 2 } else { 1 };
    let count = cells * cells * 6;
    if capacity < count * 5 { return 0; }
    let output = unsafe { from_raw_parts_mut(data.add(length).cast::<[f64; 5]>(), count) };
    let weight = |warp: &Warp, [x, y]: Point| match warp {
        Warp::Quad(q) => 1.0 + q.perspective[0] * x + q.perspective[1] * y,
        _ => 1.0,
    };
    let mut rows = [[ [0.; 5]; 33]; 2];
    for y in 0..=cells {
        for x in 0..=cells {
            let uv = [x as f64 / cells as f64, y as f64 / cells as f64];
            let (Some(a), Some(b)) = (old.map(uv, false), new.map(uv, false)) else { return 0 };
            let [u, v] = placed_image_point(placement, a);
            let [l, t] = placed_image_point(placement, b);
            let w = weight(&new, uv) / weight(&old, uv);
            if !w.is_finite() || w <= 0.0 { return 0; }
            rows[y % 2][x] = [l, t, u, v, w];
            if x > 0 && y > 0 {
                let top = &rows[1 - y % 2];
                let bottom = &rows[y % 2];
                let start = ((y - 1) * cells + x - 1) * 6;
                output[start..start + 6].copy_from_slice(&[
                    top[x - 1], top[x], bottom[x], top[x - 1], bottom[x], bottom[x - 1],
                ]);
            }
        }
    }
    count
}

#[no_mangle]
pub extern "C" fn image_warp_overlay_lines(kind: u32, nu: usize, nv: usize) -> usize {
    match kind {
        SMOOTH => nu + nv,
        MESH => TRIANGLES.len(),
        _ => 1,
    }
}

/// Project controls, grid lines and the selected control's influence outline.
///
/// # Safety
/// The buffer holds prepared layer placement and a canvas affine matrix,
/// then the warp geometry and disjoint
/// writable pairs for the controls, lines and (for smooth warps) four edges.
/// The dimensions and selected control are valid; smooth lines have at least
/// two samples.
#[no_mangle]
pub unsafe extern "C" fn project_image_warp_overlay(
    data: *mut f64,
    kind: u32,
    nu: usize,
    nv: usize,
    selected: usize,
    line_samples: usize,
    edge_samples: usize,
) -> usize {
    let [layer, canvas] = unsafe { *data.cast::<[[f64; 6]; 2]>() };
    let canvas = Affine(canvas);
    let count = point_count(kind, nu, nv);
    let parameter_count = nu + nv + count * 2;
    let line_count = image_warp_overlay_lines(kind, nu, nv);
    let output_count = count + line_count * line_samples + 4 * edge_samples;
    let parameters = unsafe { from_raw_parts(data.add(12), parameter_count) };
    let output =
        unsafe { from_raw_parts_mut(data.add(12 + parameter_count).cast::<Point>(), output_count) };
    let (controls, paths) = output.split_at_mut(count);
    let points = parameters[nu + nv..].as_chunks::<2>().0;
    let project = |point| canvas.apply(placed_image_point(layer, point));
    for (output, &point) in controls.iter_mut().zip(points) {
        *output = project(point);
    }
    if kind != SMOOTH {
        if kind == MESH {
            for (path, triangle) in paths.chunks_exact_mut(3).zip(TRIANGLES) {
                path.copy_from_slice(&triangle.map(|i| controls[i]));
            }
        } else {
            paths.copy_from_slice(controls);
        }
        return 0;
    }
    let (u, v) = parameters[..nu + nv].split_at(nu);
    let smooth = Smooth { points, u, v };
    let (grid, influence) = paths.split_at_mut(line_count * line_samples);
    let grid_point = |point| project(smooth.sample(point)[0]);
    for (index, line) in grid.chunks_exact_mut(line_samples).enumerate() {
        for (sample, point) in line.iter_mut().enumerate() {
            let q = sample as f64 / (line_samples - 1) as f64;
            *point = grid_point(if index < nu {
                [u[index], q]
            } else {
                [q, v[index - nu]]
            });
        }
    }
    let column = selected % nu;
    let row = selected / nu;
    let [u0, u1] = [u[column.saturating_sub(2)], u[(column + 2).min(nu - 1)]];
    let [v0, v1] = [v[row.saturating_sub(2)], v[(row + 2).min(nv - 1)]];
    let ring = [[u0, v0], [u1, v0], [u1, v1], [u0, v1]];
    for (edge, samples) in influence.chunks_exact_mut(edge_samples).enumerate() {
        let a = ring[edge];
        let b = ring[(edge + 1) % ring.len()];
        for (i, point) in samples.iter_mut().enumerate() {
            *point = grid_point(std::array::from_fn(|axis| {
                a[axis] + (b[axis] - a[axis]) * i as f64 / edge_samples as f64
            }));
        }
    }
    let density = nu - 1;
    let uniform = |knots: &[f64]| {
        knots
            .iter()
            .enumerate()
            .all(|(i, &k)| k == i as f64 / density as f64)
    };
    if nu == nv && DENSITIES.contains(&density) && uniform(u) && uniform(v) {
        density
    } else {
        0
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
            *point = mask_warp_point(*point, space, placement, &from, &to);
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
    start_x: f64,
    start_y: f64,
    relative: bool,
    shift: bool,
) -> bool {
    if index >= count || mode != 0 && count != 4 {
        return false;
    }
    let points = unsafe { from_raw_parts_mut(data, count) };
    drag_control(points, mode, index, [x, y], relative.then_some([start_x, start_y]), shift);
    true
}

fn drag_control(
    points: &mut [Point], mode: u32, index: usize, [mut x, mut y]: Point,
    start: Option<Point>, shift: bool,
) {
    if let Some([start_x, start_y]) = start {
        let [u, v] = points[index];
        x = u + x - start_x;
        y = v + y - start_y;
        if shift {
            if (x - u).abs() > (y - v).abs() {
                y = v;
            } else {
                x = u;
            }
        }
    }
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
}

/// # Safety
/// The first eight values hold four corners; all sixteen are writable.
#[no_mangle]
pub unsafe extern "C" fn image_quad_css_transform(data: *mut f64, width: f64, height: f64) {
    let corners = unsafe { *data.cast::<[Point; 4]>() };
    unsafe { *data.cast::<[f64; 16]>() = quad_css_transform(corners, width, height); }
}

pub(super) fn quad_css_transform(corners: [Point; 4], width: f64, height: f64) -> [f64; 16] {
    let Quad {
        corner: [x, y],
        column: [a, b],
        row: [c, d],
        perspective: [g, h],
    } = Quad::new(corners);
    [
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
    ]
}
