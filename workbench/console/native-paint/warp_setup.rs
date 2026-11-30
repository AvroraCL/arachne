//! Compile authored layer warps into the sampling representation.

use crate::Cell;
use serde::Deserialize;
use std::slice::{from_raw_parts, from_raw_parts_mut};

type Point = [f64; 2];

#[derive(Deserialize)]
pub(crate) struct AuthoredWarp {
    mode: WarpMode,
    pub(crate) points: Vec<Point>,
    u: Option<Vec<f64>>,
    v: Option<Vec<f64>>,
}

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "camelCase")]
enum WarpMode {
    Skew,
    Distort,
    Perspective,
    Mesh,
    Smooth,
}

#[derive(Default)]
pub(crate) struct PackedWarp {
    pub(crate) parameters: Vec<f64>,
    pub(crate) knots: [usize; 2],
}

impl AuthoredWarp {
    pub(crate) fn smooth(&self) -> bool {
        matches!(self.mode, WarpMode::Smooth)
    }

    pub(crate) fn pack(&self, inverse: bool) -> Result<PackedWarp, &'static str> {
        match self.mode {
            WarpMode::Smooth => {
                let u = self.u.as_deref().ok_or("平滑网格缺少横向节点")?;
                let v = self.v.as_deref().ok_or("平滑网格缺少纵向节点")?;
                let (nu, nv) = (u.len(), v.len());
                if nu < 2 || nv < 2 || self.points.len() != nu * nv {
                    return Err("平滑网格的控制点尺寸无效");
                }
                let mut parameters = vec![0.0; nu + nv + 32 * (nu - 1) * (nv - 1)];
                // The output is sized for the knots and all cells.
                let changed = unsafe {
                    arachne_prepare_smooth_warp_v1(
                        self.points.as_ptr(),
                        u.as_ptr(),
                        v.as_ptr(),
                        nu,
                        nv,
                        parameters.as_mut_ptr(),
                    )
                };
                Ok(if changed {
                    PackedWarp {
                        parameters,
                        knots: [nu, nv],
                    }
                } else {
                    PackedWarp::default()
                })
            }
            WarpMode::Mesh => {
                let points = self
                    .points
                    .as_slice()
                    .try_into()
                    .map_err(|_| "网格变形的控制点尺寸无效")?;
                let mut triangles = [[0.0; 12]; 8];
                arachne_prepare_mesh_warp_v1(points, inverse, &mut triangles);
                Ok(PackedWarp {
                    parameters: triangles.as_flattened().to_vec(),
                    knots: [0; 2],
                })
            }
            _ => {
                let points = self
                    .points
                    .as_slice()
                    .try_into()
                    .map_err(|_| "图层变形的控制点尺寸无效")?;
                Ok(PackedWarp {
                    parameters: quad_matrix(points, inverse).to_vec(),
                    knots: [0; 2],
                })
            }
        }
    }
}

const MESH_TRIANGLES: [[usize; 3]; 8] = [
    [0, 1, 4],
    [0, 4, 3],
    [1, 2, 5],
    [1, 5, 4],
    [3, 4, 7],
    [3, 7, 6],
    [4, 5, 8],
    [4, 8, 7],
];

fn basis(knots: &[f64], i: usize) -> ([usize; 4], [[f64; 4]; 4]) {
    let previous = i.saturating_sub(1);
    let next = (i + 2).min(knots.len() - 1);
    let width = knots[i + 1] - knots[i];
    let left = width / (knots[i + 1] - knots[previous]);
    let right = width / (knots[next] - knots[i]);
    (
        [previous, i, i + 1, next],
        [
            [0.0, 1.0, 0.0, 0.0],
            [-left, 0.0, left, 0.0],
            [2.0 * left, right - 3.0, 3.0 - 2.0 * left, -right],
            [-left, 2.0 - right, left - 2.0, right],
        ],
    )
}

fn smooth_cells(points: &[Point], u: &[f64], v: &[f64], output: &mut [Cell]) {
    let columns: Vec<_> = (0..u.len() - 1).map(|i| basis(u, i)).collect();
    let rows: Vec<_> = (0..v.len() - 1).map(|i| basis(v, i)).collect();
    for ((ys, y), strip) in rows.into_iter().zip(output.chunks_exact_mut(columns.len())) {
        for (&(xs, x), cell) in columns.iter().zip(strip) {
            // Apply the vertical basis first, then the horizontal basis.
            let vertical = y.map(|weights| {
                xs.map(|ix| {
                    let row = ys.map(|iy| points[iy * u.len() + ix]);
                    std::array::from_fn::<_, 2, _>(|axis| {
                        row.iter()
                            .zip(weights)
                            .map(|(point, weight)| point[axis] * weight)
                            .sum::<f64>()
                    })
                })
            });
            *cell = vertical.map(|row| {
                x.map(|weights| {
                    std::array::from_fn(|axis| {
                        row.iter()
                            .zip(weights)
                            .map(|(point, weight)| point[axis] * weight)
                            .sum()
                    })
                })
            });
        }
    }
}

/// Compile a nonuniform smooth grid, writing the knot arrays followed by the
/// sixteen two-component polynomial coefficients per cell.
///
/// # Safety
/// Knots are strictly increasing. Points has nu * nv entries in row order.
/// The initialized output has nu + nv + 32 * (nu - 1) * (nv - 1) doubles.
#[no_mangle]
pub unsafe extern "C" fn arachne_prepare_smooth_warp_v1(
    points: *const Point,
    u: *const f64,
    v: *const f64,
    nu: usize,
    nv: usize,
    output: *mut f64,
) -> bool {
    let (points, u, v) = unsafe {
        (
            from_raw_parts(points, nu * nv),
            from_raw_parts(u, nu),
            from_raw_parts(v, nv),
        )
    };
    if v.iter()
        .zip(points.chunks_exact(nu))
        .all(|(&y, row)| u.iter().zip(row).all(|(&x, point)| *point == [x, y]))
    {
        return false;
    }
    let count = (nu - 1) * (nv - 1);
    let header = unsafe { from_raw_parts_mut(output, nu + nv) };
    header[..nu].copy_from_slice(u);
    header[nu..].copy_from_slice(v);
    let cells = unsafe { from_raw_parts_mut(output.add(nu + nv).cast::<Cell>(), count) };
    smooth_cells(points, u, v, cells);
    true
}

fn delta(a: Point, b: Point) -> Point {
    [a[0] - b[0], a[1] - b[1]]
}

fn determinant(a: Point, b: Point) -> f64 {
    a[0] * b[1] - a[1] * b[0]
}

fn quad_matrix([a, b, c, d]: [Point; 4], inverse: bool) -> [f64; 9] {
    let bx = delta(b, c);
    let by = delta(d, c);
    let twist = delta(delta(a, b), delta(d, c));
    let denom = determinant(bx, by);
    let g = determinant(twist, by) / denom;
    let h = determinant(bx, twist) / denom;
    let [x0, y0] = a;
    let [x1, y1] = b;
    let [x3, y3] = d;
    let matrix = [
        x1 - x0 + g * x1,
        x3 - x0 + h * x3,
        x0,
        y1 - y0 + g * y1,
        y3 - y0 + h * y3,
        y0,
        g,
        h,
        1.0,
    ];
    if !inverse {
        return matrix;
    }
    let [a, b, c, d, e, f, g, h, i] = matrix;
    let adjugate = [
        e * i - f * h,
        c * h - b * i,
        b * f - c * e,
        f * g - d * i,
        a * i - c * g,
        c * d - a * f,
        d * h - e * g,
        b * g - a * h,
        a * e - b * d,
    ];
    let det = a * adjugate[0] + b * adjugate[3] + c * adjugate[6];
    adjugate.map(|cofactor| cofactor / det)
}

/// Compile four authored corners to a forward or inverse homography.
#[no_mangle]
pub extern "C" fn arachne_prepare_quad_warp_v1(
    points: &[Point; 4],
    inverse: bool,
    output: &mut [f64; 9],
) {
    *output = quad_matrix(*points, inverse);
}

/// Compile the legacy nine-point warp in its original triangle order.
#[no_mangle]
pub extern "C" fn arachne_prepare_mesh_warp_v1(
    points: &[Point; 9],
    inverse: bool,
    output: &mut [[f64; 12]; 8],
) {
    let regular = std::array::from_fn(|i| [(i % 3) as f64 / 2.0, (i / 3) as f64 / 2.0]);
    let (domain, target) = if inverse {
        (points, &regular)
    } else {
        (&regular, points)
    };
    for ([a, b, c], triangle) in MESH_TRIANGLES.into_iter().zip(output) {
        let [x, y] = domain[a];
        let du = delta(domain[b], domain[a]);
        let dv = delta(domain[c], domain[a]);
        let det = determinant(du, dv);
        let [u, v] = target[a];
        let [ux, uy] = delta(target[b], target[a]);
        let [vx, vy] = delta(target[c], target[a]);
        *triangle = [
            x,
            y,
            dv[1] / det,
            -dv[0] / det,
            -du[1] / det,
            du[0] / det,
            u,
            v,
            ux,
            uy,
            vx,
            vy,
        ];
    }
}

pub(crate) fn bezier_controls(cell: &Cell, low: f64, high: f64) -> Cell {
    let controls = |[a, b, c, d]: [f64; 4]| {
        let evaluate = |x| a + x * (b + x * (c + x * d));
        let slope = |x| b + x * (2.0 * c + x * (3.0 * d));
        let width = (high - low) / 3.0;
        let first = evaluate(low);
        let last = evaluate(high);
        [
            first,
            first + slope(low) * width,
            last - slope(high) * width,
            last,
        ]
    };
    let mut result = [[[0.0; 2]; 4]; 4];
    for axis in 0..2 {
        let rows = cell.map(|row| controls(row.map(|pair| pair[axis])));
        for col in 0..4 {
            for (row, value) in controls(rows.map(|row| row[col])).into_iter().enumerate() {
                result[row][col][axis] = value;
            }
        }
    }
    result
}
