//! Surface diagnostics adapted from HAREKAZE-467/Chromove (38580bf), GPL-3.0-only.
//! Scan one mesh at a time. Only compare unambiguous pairs of physical edges.
use serde::Deserialize;
use std::collections::BTreeMap;

type Point = [f32; 3];
type Uv = [f32; 2];
type Issues = BTreeMap<(u8, u8, u8), Uv>;
#[derive(Deserialize)]
struct Projection {
    center: Point,
    normal: Point,
    right: Point,
    up: Point,
    half: Uv,
    depth: f32,
}
#[derive(Deserialize)]
struct Options {
    size: usize,
    stride: usize,
    projections: Vec<Projection>,
}

fn dot(a: Point, b: Point) -> f32 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}
fn sub(a: Point, b: Point) -> Point {
    [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
}
fn mark(out: &mut Issues, kind: u8, uv: Uv) {
    out.entry((kind, (uv[0] * 16.) as u8, (uv[1] * 16.) as u8))
        .or_insert(uv);
}
struct Map<'a> {
    size: usize,
    stride: usize,
    bytes: &'a [u8],
}
impl Map<'_> {
    fn pixel(&self, x: f32, y: f32) -> Option<&[u8]> {
        if !(0.0..self.size as f32).contains(&x) || !(0.0..self.size as f32).contains(&y) {
            return None;
        }
        let offset = (y as usize * self.size + x as usize) * self.stride;
        Some(&self.bytes[offset..offset + 6])
    }
    fn sample(&self, edge: Uv, inside: Uv) -> Option<(&[u8], bool)> {
        let n = self.size as f32;
        let [x, y] = edge.map(|a| a * n);
        let dx = inside[0] * n - x;
        let dy = inside[1] * n - y;
        let k = (1.25 / dx.hypot(dy).max(0.01)).min(0.4);
        let value = self.pixel(x + dx * k, y + dy * k)?;
        if value[5] & 3 == 0 {
            return None;
        }
        let mut risk = 0.;
        let (u, v) = (x - 0.5, y - 0.5);
        for i in [u.floor(), u.floor() + 1.] {
            for j in [v.floor(), v.floor() + 1.] {
                if let Some(p) = self.pixel(i, j).filter(|p| p[5] & 3 == 0) {
                    let diff = (0..3).map(|c| p[c].abs_diff(value[c])).max().unwrap();
                    risk += diff as f32 * (1. - (u - i).abs()) * (1. - (v - j).abs());
                }
            }
        }
        Some((value, risk > 24.))
    }
}

// Each vertex carries XYZ (Arachne coordinates), U and V. A sorted edge
// index keeps memory bounded by the mesh rather than texture resolution.
const FACE: usize = 60;
fn vertex(data: &[u8], face: usize, i: usize) -> (Point, Uv) {
    let start = face * FACE + i % 3 * 20;
    let f = |j: usize| f32::from_le_bytes(data[start + j..start + j + 4].try_into().unwrap());
    ([f(0), f(4), f(8)], [f(12), f(16)])
}
pub(super) fn check(
    header: &[u8],
    faces: &[u8],
    pixels: &[u8],
) -> Result<Vec<(u8, Uv)>, &'static str> {
    let Options {
        size,
        stride,
        projections,
    } = serde_json::from_slice(header).map_err(|_| "检查参数无效")?;
    if size == 0
        || stride < 6
        || size.checked_mul(size).and_then(|n| n.checked_mul(stride)) != Some(pixels.len())
        || !faces.len().is_multiple_of(FACE)
    {
        return Err("检查数据尺寸无效");
    }
    let map = Map {
        size,
        stride,
        bytes: pixels,
    };
    let mut out = Issues::new();
    let mut edges = Vec::new();
    edges
        .try_reserve_exact(faces.len() / 20)
        .map_err(|_| "可用内存不足，请按部件检查")?;
    for face in 0..faces.len() / FACE {
        let [(a, u), (b, v), (c, w)] = [0, 1, 2].map(|i| vertex(faces, face, i));
        if !u
            .into_iter()
            .chain(v)
            .chain(w)
            .all(|x| (0.0..=1.0).contains(&x))
        {
            mark(&mut out, 5, u);
            continue;
        }
        let keys = [a, b, c].map(|p| p.map(|x| if x == 0. { 0 } else { x.to_bits() }));
        for i in 0..3 {
            let (x, y) = (keys[i], keys[(i + 1) % 3]);
            if x != y {
                edges.push(((x.min(y), x.max(y)), face * 3 + i, x > y));
            }
        }
        if projections.is_empty() {
            continue;
        }
        let (e, f) = (sub(b, a), sub(c, a));
        let normal = [
            e[1] * f[2] - e[2] * f[1],
            e[2] * f[0] - e[0] * f[2],
            e[0] * f[1] - e[1] * f[0],
        ];
        let center = std::array::from_fn(|i| (a[i] + b[i] + c[i]) / 3.);
        if projections.iter().any(|p| {
            let d = sub(center, p.center);
            dot(normal, p.normal) < 0.
                && dot(d, p.normal).abs() <= p.depth
                && dot(d, p.right).abs() <= p.half[0]
                && dot(d, p.up).abs() <= p.half[1]
        }) {
            mark(
                &mut out,
                4,
                [(u[0] + v[0] + w[0]) / 3., (u[1] + v[1] + w[1]) / 3.],
            );
        }
    }
    edges.sort_unstable_by_key(|e| e.0);
    for pair in edges.chunk_by(|a, b| a.0 == b.0) {
        let [(_, i, rev), (_, j, other)] = pair else {
            continue;
        };
        if rev == other {
            continue;
        }
        let edge = |id: usize| [0, 1, 2].map(|k| vertex(faces, id / 3, id % 3 + k).1);
        let [a, b, c] = edge(*i);
        let [e, d, f] = edge(*j);
        if a == d && b == e {
            continue;
        }
        for t in [0.25, 0.5, 0.75] {
            let mix = |p: Uv, q: Uv| [p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t];
            let p = mix(a, b);
            let q = mix(d, e);
            if (p[0] - q[0]).hypot(p[1] - q[1]) * (size as f32) < 1. {
                continue;
            }
            if let (Some((l, leak)), Some((r, gap))) = (map.sample(p, c), map.sample(q, f)) {
                if (0..3).any(|k| l[k].abs_diff(r[k]) > 64) {
                    mark(&mut out, 1, p);
                }
                if leak || gap {
                    mark(&mut out, 2, p);
                }
                if (3..5).any(|k| l[k].abs_diff(r[k]) > 64) {
                    mark(&mut out, 3, p);
                }
            }
        }
    }
    Ok(out
        .into_iter()
        .map(|((kind, _, _), uv)| (kind, uv))
        .collect())
}
