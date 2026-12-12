//! Material-wide smart projection and padded, uniform-scale island packing.
//! Output is indexed by triangle corner, so projection may introduce seams.
use serde::Deserialize;
use serde_json::{json, Value};
use std::collections::HashMap;

type Point = [f64; 3];
type Uv = [f64; 2];
#[derive(Deserialize)]
struct Part {
    positions: Vec<Point>,
    indices: Vec<usize>,
    groups: Option<Vec<usize>>,
    uv: Vec<Uv>,
    islands: Vec<usize>,
}
#[derive(Deserialize)]
struct Request {
    parts: Vec<Part>,
    angle: Option<f64>,
    margin: u32,
    rotate: bool,
}
fn sub(a: Point, b: Point) -> Point {
    [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
}
fn cross([x, y, z]: Point, [a, b, c]: Point) -> Point {
    [y * c - z * b, z * a - x * c, x * b - y * a]
}
fn dot(a: Point, b: Point) -> f64 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}
fn unit(a: Point) -> Point {
    let len = dot(a, a).sqrt();
    if len == 0.0 {
        return [0.; 3];
    }
    a.map(|v| v / len)
}
fn area(a: Uv, b: Uv, c: Uv) -> f64 {
    (b[0] - a[0]) * (c[1] - a[1]) - (c[0] - a[0]) * (b[1] - a[1])
}

// Separating axes of two consistently wound triangles. Touching is allowed.
fn overlap(a: &[Uv], b: &[Uv]) -> bool {
    for (p, q) in [(a, b), (b, a)] {
        for i in 0..3 {
            let x = p[i];
            let y = p[(i + 1) % 3];
            let eps = area(x, y, p[(i + 2) % 3]).abs() * 1e-9;
            if q.iter().all(|&z| area(x, y, z) <= eps) {
                return false;
            }
        }
    }
    true
}

struct Chart {
    part: usize,
    faces: Vec<usize>,
    min: Uv,
    size: Uv,
}
fn chart(part: usize, faces: Vec<usize>, points: &[Uv]) -> Chart {
    let mut min = [f64::INFINITY; 2];
    let mut max = [f64::NEG_INFINITY; 2];
    for &f in &faces {
        for p in &points[3 * f..3 * f + 3] {
            for k in 0..2 {
                min[k] = min[k].min(p[k]);
                max[k] = max[k].max(p[k]);
            }
        }
    }
    Chart {
        part,
        faces,
        min,
        size: [max[0] - min[0], max[1] - min[1]],
    }
}

// For long diagonal parts try aligning the rectangle to edges from the
// projected mesh. Keep the original basis unless the footprint shrinks.
fn orient(c: &mut Chart, points: &mut [Uv]) {
    let corners = || c.faces.iter().flat_map(|&f| 3 * f..3 * f + 3);
    let mut best = c.size[0] * c.size[1];
    let mut basis = None;
    let mut directions = Vec::new();
    for i in corners().step_by((c.faces.len() / 16).max(1)) {
        let [x, y] = points[i];
        let [a, b] = points[if i % 3 == 2 { i - 2 } else { i + 1 }];
        let len = (a - x).hypot(b - y);
        if len == 0. {
            continue;
        }
        let (cos, sin) = ((a - x) / len, (b - y) / len);
        if directions
            .iter()
            .any(|&(u, v): &(f64, f64)| (cos * u + sin * v).abs() > 0.99999)
        {
            continue;
        }
        directions.push((cos, sin));
        let mut min = [f64::INFINITY; 2];
        let mut max = [f64::NEG_INFINITY; 2];
        for j in corners() {
            let [x, y] = points[j];
            for (k, v) in [x * cos + y * sin, y * cos - x * sin]
                .into_iter()
                .enumerate()
            {
                min[k] = min[k].min(v);
                max[k] = max[k].max(v);
            }
        }
        let size = [max[0] - min[0], max[1] - min[1]];
        if size[0] * size[1] < best * 0.99999 {
            best = size[0] * size[1];
            c.min = min;
            c.size = size;
            basis = Some((cos, sin));
        }
    }
    if let Some((cos, sin)) = basis {
        for i in corners() {
            let [x, y] = points[i];
            points[i] = [x * cos + y * sin, y * cos - x * sin];
        }
    }
}

fn project(part: usize, p: &Part, angle: f64, out: &mut [Uv], charts: &mut Vec<Chart>) {
    let count = p.indices.len() / 3;
    let mut aliases = vec![0; p.positions.len()];
    crate::model_weld::position_aliases(&p.positions, &mut aliases);
    let id = |i: usize| p.groups.as_ref().map_or(aliases[i] as usize, |g| g[i]);
    let mut edges = HashMap::new();
    let mut normals = Vec::new();
    let mut order = Vec::new();
    for (face, t) in p.indices.chunks_exact(3).enumerate() {
        let [a, b, c] = [t[0], t[1], t[2]].map(|i| p.positions[i]);
        let n = cross(sub(b, a), sub(c, a));
        normals.push(unit(n));
        order.push((face, dot(n, n)));
        for j in 0..3 {
            let (u, v) = (id(t[j]), id(t[(j + 1) % 3]));
            if u != v {
                edges
                    .entry((u.min(v), u.max(v)))
                    .or_insert_with(Vec::new)
                    .push((face, u));
            }
        }
    }
    let mut neighbors = vec![Vec::new(); count];
    for edge in edges.values() {
        if let &[(a, u), (b, v)] = edge.as_slice() {
            if u != v {
                neighbors[a].push(b);
                neighbors[b].push(a);
            }
        }
    }
    for row in &mut neighbors {
        row.sort_unstable();
    }
    // Large faces seed each projection. Limit deviation from the seed as
    // well as across edges to prevent a smooth cylinder folding onto itself.
    order.sort_by(|a, b| b.1.total_cmp(&a.1));
    let limit = angle.to_radians().cos();
    let mut taken = vec![false; count];
    let mut tried = vec![usize::MAX; count];
    for (seed, _) in order {
        if taken[seed] {
            continue;
        }
        let n = normals[seed];
        let axis = if n[1].abs() < 0.95 {
            [0., 1., 0.]
        } else {
            [0., 0., 1.]
        };
        let u = unit(cross(axis, n));
        let v = cross(n, u);
        let origin = p.positions[p.indices[seed * 3]];
        let mut faces: Vec<usize> = Vec::new();
        let mut stack = vec![seed];
        while let Some(f) = stack.pop() {
            if taken[f] || tried[f] == seed {
                continue;
            }
            tried[f] = seed;
            if f != seed && dot(normals[f], n) < limit {
                continue;
            }
            let tri = [0, 1, 2].map(|k| {
                let a = sub(p.positions[p.indices[3 * f + k]], origin);
                [dot(a, u), dot(a, v)]
            });
            if faces.iter().any(|&i| overlap(&tri, &out[3 * i..3 * i + 3])) {
                continue;
            }
            out[3 * f..3 * f + 3].copy_from_slice(&tri);
            taken[f] = true;
            faces.push(f);
            for &other in &neighbors[f] {
                if !taken[other] && dot(normals[f], normals[other]) >= limit {
                    stack.push(other);
                }
            }
        }
        charts.push(chart(part, faces, out));
    }
}

#[derive(Clone, Copy)]
struct Placement {
    x: f64,
    y: f64,
    turn: bool,
}
const SIDE: f64 = 4096.0;
// Integer pixel skyline. A single gap is reserved between neighbors and
// on the tile boundary. Try both orientations without reflecting the UVs.
fn place(charts: &[Chart], scale: f64, pad: f64, rotate: bool) -> Option<Vec<Placement>> {
    let mut skyline = vec![(pad, pad)];
    let mut result = Vec::with_capacity(charts.len());
    for c in charts {
        let [width, height] = c.size.map(|v| (v * scale).ceil().max(1.) + pad);
        let mut best = None;
        for turn in [false, true] {
            if turn && (!rotate || width == height) {
                continue;
            }
            let (w, h) = if turn {
                (height, width)
            } else {
                (width, height)
            };
            for (i, &(x, y)) in skyline.iter().enumerate() {
                if x + w > SIDE {
                    break;
                }
                let mut top = y;
                for &(next, base) in &skyline[i + 1..] {
                    if next >= x + w {
                        break;
                    }
                    top = top.max(base);
                }
                if top + h > SIDE {
                    continue;
                }
                let candidate = (top + h, x, turn, i, x + w, top);
                if best.is_none_or(|prev| candidate < prev) {
                    best = Some(candidate);
                }
            }
        }
        let (height, x, turn, i, end, y) = best?;
        let j = skyline.partition_point(|&(a, _)| a < end);
        let tail = skyline[j - 1].1;
        skyline.splice(i..j, [(x, height)]);
        if end < SIDE && skyline.get(i + 1).is_none_or(|s| s.0 > end) {
            skyline.insert(i + 1, (end, tail));
        }
        result.push(Placement { x, y, turn });
    }
    Some(result)
}

fn atlas(req: Request) -> Result<Value, &'static str> {
    if !(1..=128).contains(&req.margin) || req.angle.is_some_and(|a| !(1.0..=85.0).contains(&a)) {
        return Err("请检查切分角度和 UV 间距");
    }
    let mut coords = Vec::new();
    let mut charts = Vec::new();
    for (part, p) in req.parts.iter().enumerate() {
        if p.indices.len() % 3 != 0
            || p.uv.len() != p.positions.len()
            || p.indices.iter().any(|&i| i >= p.uv.len())
            || p.groups.as_ref().is_some_and(|g| g.len() != p.uv.len())
            || p.islands.len() != p.indices.len() / 3
        {
            return Err("UV 网格索引无效");
        }
        let mut out: Vec<_> = p.indices.iter().map(|&i| p.uv[i]).collect();
        if let Some(angle) = req.angle {
            project(part, p, angle, &mut out, &mut charts);
        } else {
            let mut groups = std::collections::BTreeMap::new();
            for (i, &id) in p.islands.iter().enumerate() {
                groups.entry(id).or_insert_with(Vec::new).push(i);
            }
            for faces in groups.into_values() {
                charts.push(chart(part, faces, &out));
            }
        }
        coords.push(out);
    }
    if req.rotate && req.angle.is_some() {
        for c in &mut charts {
            orient(c, &mut coords[c.part]);
        }
    }
    let longest = |c: &Chart| c.size[0].max(c.size[1]);
    charts.sort_by(|a, b| longest(b).total_cmp(&longest(a)));
    let extent = charts.first().map_or(0., longest);
    if !extent.is_finite() || extent <= 0. {
        return Err("UV 没有有效面积，请先自动展开");
    }
    let pad = req.margin as f64;
    let (mut lo, mut hi) = (0., SIDE / extent);
    let mut result = None;
    for _ in 0..22 {
        let scale = (lo + hi) * 0.5;
        if let Some(placed) = place(&charts, scale, pad, req.rotate) {
            lo = scale;
            result = Some(placed);
        } else {
            hi = scale;
        }
    }
    let mut coverage = 0.;
    for (c, pos) in charts
        .iter()
        .zip(result.ok_or("UV 岛过多，请减小间距或增大切分角度")?)
    {
        for &face in &c.faces {
            let tri = &mut coords[c.part][3 * face..3 * face + 3];
            for pt in tri.iter_mut() {
                let (a, b) = (pt[0] - c.min[0], pt[1] - c.min[1]);
                let (x, y) = if pos.turn { (c.size[1] - b, a) } else { (a, b) };
                *pt = [(pos.x + x * lo) / SIDE, (pos.y + y * lo) / SIDE];
            }
            coverage += area(tri[0], tri[1], tri[2]).abs() * 0.5;
        }
    }
    Ok(json!({"coords":coords,"count":charts.len(),"area":coverage}))
}
pub(super) fn process(bytes: &[u8]) -> Value {
    serde_json::from_slice(bytes)
        .map_err(|_| "UV 布局数据无效")
        .and_then(atlas)
        .unwrap_or_else(|error| json!({"error":error}))
}
