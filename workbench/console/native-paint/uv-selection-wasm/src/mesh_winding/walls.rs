//! Layout of newly created side walls. The two IDs on a spoke distinguish
//! adjacent individual insets, even if they share the same base edge.
use super::{cross, dot, normal, sub, unit, Corner, Point, Request, Result};
use serde_json::{json, Value};
use std::collections::BTreeMap;
use std::f64::consts::TAU;

type Uv = [f64; 2];
type Quad = [Uv; 4];
fn length(p: Point) -> f64 {
    dot(p, p).sqrt()
}
fn area(a: Uv, b: Uv, c: Uv) -> f64 {
    (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])
}

// Use a true planar chart wherever the nested loops project without folds.
// A strictly convex outer polygon and positive corners keep the strip injective.
fn projection(path: &[usize], faces: &[Vec<Corner>]) -> Option<Vec<Quad>> {
    let rim: Vec<_> = path.iter().map(|&i| faces[i][0]).collect();
    let n = unit(normal(&rim));
    let x = unit(cross(
        n,
        if n[0].abs() < 0.8 {
            [1., 0., 0.]
        } else {
            [0., 1., 0.]
        },
    ));
    let y = cross(n, x);
    let mut lo = [f64::INFINITY; 2];
    let mut hi = [f64::NEG_INFINITY; 2];
    let mut rows: Vec<Quad> = path
        .iter()
        .map(|&i| {
            std::array::from_fn(|k| {
                let d = sub(faces[i][k].1, rim[0].1);
                let q = [dot(d, x), dot(d, y)];
                for j in 0..2 {
                    lo[j] = lo[j].min(q[j]);
                    hi[j] = hi[j].max(q[j]);
                }
                q
            })
        })
        .collect();
    let extent = (hi[0] - lo[0]).max(hi[1] - lo[1]);
    if extent <= 1e-14 {
        return None;
    }
    for q in rows.iter_mut().flatten() {
        for j in 0..2 {
            q[j] = (q[j] - lo[j]) / extent;
        }
    }
    for k in [0, 3] {
        let mut turn = 0.;
        for i in 0..rows.len() {
            let [a, b, c] = [i, i + 1, i + 2].map(|j| rows[j % rows.len()][k]);
            let det = area(a, b, c);
            if det < -1e-10 {
                return None;
            }
            turn += det.atan2((b[0] - a[0]) * (c[0] - b[0]) + (b[1] - a[1]) * (c[1] - b[1]));
        }
        if (turn - TAU).abs() > 1e-6 {
            return None;
        }
    }
    for q in &rows {
        for i in 0..4 {
            if area(q[i], q[(i + 1) % 4], q[(i + 2) % 4]) <= 1e-7 {
                return None;
            }
        }
    }
    Some(rows)
}

// Vertical extrusions and concave rims need a parameterisation independent
// of projection. Preserve edge length ratios, limiting extreme angles to
// keep both rails in order and prevent one long side wrapping past pi.
fn unwrap(path: &[usize], faces: &[Vec<Corner>], closed: bool) -> Vec<Quad> {
    if closed {
        if let Some(rows) = projection(path, faces) {
            return rows;
        }
    }
    let mut lens = Vec::with_capacity(path.len());
    let mut height = 0.;
    for &i in path {
        let f = &faces[i];
        lens.push((length(sub(f[0].1, f[1].1)) + length(sub(f[2].1, f[3].1))) * 0.5);
        height += length(sub(f[0].1, f[3].1));
    }
    let total = lens.iter().sum::<f64>().max(1e-15);

    let h = height / path.len() as f64 / total;

    let sample = |s: f64, index: usize| {
        if !closed {
            return [[s, 0.], [s, h.clamp(0.05, 1.)]];
        }
        let angle = TAU * (0.75 * s + 0.25 * index as f64 / path.len() as f64);
        let point = |r: f64| [0.5 + r * angle.cos(), 0.5 + r * angle.sin()];
        [point(0.5), point(0.5 / (1. + TAU * h.clamp(0.01, 1.)))]
    };
    let mut pair = sample(0., 0);
    let mut s = 0.;
    lens.iter()
        .enumerate()
        .map(|(j, d)| {
            s += d / total;
            let next = if closed && j + 1 == path.len() {
                sample(0., 0)
            } else {
                sample(s, j + 1)
            };
            let q = [pair[0], next[0], next[1], pair[1]];
            pair = next;
            q
        })
        .collect()
}

pub(super) fn layout(req: &Request) -> Result<Value> {
    let mut next = BTreeMap::new();
    let mut incoming = BTreeMap::new();
    let mut start = Vec::new();
    let mut end = Vec::new();
    for (i, f) in req.faces.iter().enumerate() {
        if f.len() != 4 {
            return Err("侧面需要四个顶点");
        }
        let a = (f[0].0, f[3].0);
        let b = (f[1].0, f[2].0);
        next.entry(a).and_modify(|v| *v = None).or_insert(Some(i));
        *incoming.entry(b).or_insert(0) += 1;
        start.push(a);
        end.push(b);
    }
    let mut seen = vec![false; start.len()];
    let mut charts = Vec::new();
    for i in (0..start.len())
        .filter(|&i| incoming.get(&start[i]) != Some(&1))
        .chain(0..start.len())
    {
        if seen[i] {
            continue;
        }
        let mut path = vec![];
        let mut at = i;
        while !seen[at] {
            seen[at] = true;
            path.push(at);
            let b = end[at];
            if incoming[&b] != 1 {
                break;
            }
            let Some(&Some(j)) = next.get(&b) else {
                break;
            };
            at = j;
        }
        let closed = path.len() >= 3 && end[*path.last().unwrap()] == start[i];
        let coords = unwrap(&path, &req.faces, closed);
        charts.push((path, coords));
    }
    Ok(json!(charts))
}
