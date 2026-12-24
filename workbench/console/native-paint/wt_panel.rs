//! A transient, metric chart for a connected painted panel. Never writes mesh UVs.
use super::{edge, Mesh, HEIGHT, SIDE, V};
use std::collections::{HashMap, VecDeque};

type P = [f32; 3];
type Q = [f32; 2];
type Key = [i32; 3];
fn key(v: V) -> Key {
    std::array::from_fn(|i| (v[i] * 100000.).round() as i32)
}
fn diff(a: V, b: V) -> P {
    std::array::from_fn(|i| a[i] - b[i])
}
fn dot(a: P, b: P) -> f32 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}
fn unit(v: P) -> P {
    let l = dot(v, v).sqrt().max(1e-12);
    v.map(|x| x / l)
}
fn cross(a: P, b: P) -> P {
    [
        a[1] * b[2] - a[2] * b[1],
        a[2] * b[0] - a[0] * b[2],
        a[0] * b[1] - a[1] * b[0],
    ]
}
fn normal([a, b, c]: [V; 3]) -> P {
    unit(cross(diff(b, a), diff(c, a)))
}
#[derive(Default)]
pub(super) struct Image {
    pub size: [usize; 2],
    pub pixels: Vec<[u8; 4]>,
}
impl Image {
    pub fn resize(&mut self, w: usize, h: usize) -> *mut u8 {
        if w > 4096 || h > 4096 {
            return std::ptr::null_mut();
        }
        self.size = [w, h];
        self.pixels.resize(w * h, [0; 4]);
        self.pixels.as_mut_ptr().cast()
    }
    // Average in premultiplied alpha, then return straight RGBA for PNG.
    pub fn sample(&self, [a, b, c]: [Q; 3], uv: [V; 3], f: f32, g: f32) -> [u8; 4] {
        let [w, h] = self.size;
        let x = uv[1][0] - uv[0][0];
        let y = uv[1][1] - uv[0][1];
        let u = uv[2][0] - uv[0][0];
        let v = uv[2][1] - uv[0][1];
        let det = x * v - u * y;
        let mut sum = [0f32; 4];
        for dx in [-0.25, 0.25] {
            for dy in [-0.25, 0.25] {
                let t = f + (dx * v - dy * u) / det;
                let l = g + (dy * x - dx * y) / det;
                let at = |j: usize| a[j] + (b[j] - a[j]) * t + (c[j] - a[j]) * l;
                let (x, y) = (at(0), at(1));
                if x < 0. || x >= w as f32 || y < 0. || y >= h as f32 {
                    continue;
                }
                let (x, y) = ((x - 0.5).max(0.), (y - 0.5).max(0.));
                let (i, j) = (x as usize, y as usize);
                let (tx, ty) = (x.fract(), y.fract());
                for (r, wy) in [(j, 1. - ty), ((j + 1).min(h - 1), ty)] {
                    for (k, wx) in [(i, 1. - tx), ((i + 1).min(w - 1), tx)] {
                        let px = self.pixels[r * w + k];
                        let alpha = px[3] as f32 * wx * wy;
                        sum[3] += alpha;
                        for m in 0..3 {
                            sum[m] += px[m] as f32 * alpha
                        }
                    }
                }
            }
        }
        let mut rgba = [0; 4];
        if sum[3] > 0. {
            for m in 0..3 {
                rgba[m] = (sum[m] / sum[3]).round() as u8
            }
            rgba[3] = (sum[3] * 0.25).round() as u8
        }
        rgba
    }
}
pub(super) struct Chart {
    pub mesh: usize,
    pub faces: Vec<Option<[Q; 3]>>,
}
impl Chart {
    pub fn build(
        meshes: &[Mesh],
        args: &[u32],
        screen: impl Fn(V) -> V,
        view: usize,
        size: [usize; 2],
    ) -> Option<Self> {
        let tail = args.get(args.len().checked_sub(6)?..)?;
        let index = tail[0] as usize;
        if index >= SIDE * HEIGHT {
            return None;
        }
        let [angle, zoom, ox, oy, rotation] = std::array::from_fn(|i| f32::from_bits(tail[i + 1]));
        if !(0.0..=89.).contains(&angle)
            || !(0.1..=8.).contains(&zoom)
            || ![ox, oy, rotation]
                .iter()
                .all(|x| x.is_finite() && x.abs() <= 360.)
        {
            return None;
        }
        let point = [
            (index % SIDE) as f32 + 0.5,
            (index / SIDE) as f32 + 0.5,
            0.,
            0.,
            0.,
        ];
        let mut depth = f32::NEG_INFINITY;
        let mut seed = None;
        for (mi, m) in meshes.iter().enumerate() {
            if m.flags & 1 == 0 || *args.get(m.index * 10)? == 0 {
                continue;
            }
            for (j, t) in m.triangles.iter().enumerate() {
                let [a, b, c] = t.map(|i| screen(m.vertices[i as usize]));
                let area = edge(a, b, c);
                if area.abs() < 1e-8 {
                    continue;
                }
                let f = edge(c, a, point) / area;
                let g = edge(a, b, point) / area;
                if f >= 0. && g >= 0. && f + g <= 1. {
                    let d = a[2] + f * (b[2] - a[2]) + g * (c[2] - a[2]);
                    if d > depth {
                        depth = d;
                        seed = Some((mi, j))
                    }
                }
            }
        }
        let (mi, root) = seed?;
        let m = &meshes[mi];
        if m.triangles.len() > 500_000 {
            return None;
        }
        let pts = |i: usize| m.triangles[i].map(|k| m.vertices[k as usize]);
        // Weld only in the adjacency lookup. Reject edges with multiple neighbours.
        let mut edges = HashMap::new();
        for (i, t) in m.triangles.iter().enumerate() {
            let k = t.map(|id| key(m.vertices[id as usize]));
            for j in 0..3 {
                edges
                    .entry((k[j], k[(j + 1) % 3]))
                    .and_modify(|v| *v = None)
                    .or_insert(Some((i, j)));
            }
        }
        let p = pts(root);
        let n = normal(p);
        let axis = |coord: usize| -> P {
            std::array::from_fn(|i| {
                let mut v = [0.; 5];
                v[i] = 1.;
                super::projection(v, view)[coord]
            })
        };
        let down = axis(1);
        let mut right = unit(cross(down, n));
        if dot(right, axis(0)) < 0. {
            right = right.map(|x| -x)
        }
        let mut vertical = unit(cross(n, right));
        if dot(vertical, down) < 0. {
            vertical = vertical.map(|x| -x)
        }
        if dot(vertical, vertical) < 0.99 {
            return None;
        }
        let mut faces = vec![None; m.triangles.len()];
        let mut fixed = HashMap::new();
        let flat = p.map(|v| {
            let d = diff(v, p[0]);
            let q = [dot(d, right), dot(d, vertical)];
            fixed.insert(key(v), q);
            q
        });
        faces[root] = Some(flat);
        let limit = angle.to_radians().cos() - 1e-6;
        let mut queue = VecDeque::from([root]);
        while let Some(i) = queue.pop_front() {
            let v = pts(i);
            let t = faces[i]?;
            let a = normal(v);
            for j in 0..3 {
                let k = (j + 1) % 3;
                let Some(&Some((next, s))) = edges.get(&(key(v[k]), key(v[j]))) else {
                    continue;
                };
                if faces[next].is_some()
                    || edges.get(&(key(v[j]), key(v[k]))) != Some(&Some((i, j)))
                {
                    continue;
                }
                let dst = pts(next);
                let b = normal(dst);
                if dot(a, b) < limit || dot(b, n) < 0.001 {
                    continue;
                }
                // Rotate the next triangle into the plane around its common edge.
                let start = t[j];
                let end = t[k];
                let third = dst[(s + 2) % 3];
                let axis = unit(diff(v[k], v[j]));
                let d = diff(third, v[j]);
                let along = dot(axis, d);
                let lift = (dot(d, d) - along * along).max(0.).sqrt();
                let (x, y) = (end[0] - start[0], end[1] - start[1]);
                let len = x.hypot(y);
                if len < 1e-7 || lift < 1e-7 {
                    continue;
                }
                let other = t[(j + 2) % 3];
                let sign = (x * (other[1] - start[1]) - y * (other[0] - start[0])).signum();
                let q = [
                    start[0] + (along * x + sign * lift * y) / len,
                    start[1] + (along * y - sign * lift * x) / len,
                ];
                let q = *fixed.entry(key(third)).or_insert(q);
                if (x * (q[1] - start[1]) - y * (q[0] - start[0])) * sign >= 0. {
                    continue;
                }
                let mut f = [[0.; 2]; 3];
                f[s] = end;
                f[(s + 1) % 3] = start;
                f[(s + 2) % 3] = q;
                faces[next] = Some(f);
                queue.push_back(next);
            }
        }
        let mut min = [f32::INFINITY; 2];
        let mut max = [f32::NEG_INFINITY; 2];
        let (sn, cs) = rotation.to_radians().sin_cos();
        for q in faces.iter_mut().flatten().flatten() {
            *q = [q[0] * cs + q[1] * sn, q[1] * cs - q[0] * sn];
            for i in 0..2 {
                min[i] = min[i].min(q[i]);
                max[i] = max[i].max(q[i]);
            }
        }
        if size[0] > 0 && size[1] > 0 {
            let scale = ((max[0] - min[0]) / size[0] as f32)
                .max((max[1] - min[1]) / size[1] as f32)
                * 1.00001
                / zoom;
            if !scale.is_finite() || scale <= 0. {
                return None;
            }
            for q in faces.iter_mut().flatten().flatten() {
                for i in 0..2 {
                    q[i] = (q[i] - (max[i] + min[i]) * 0.5) / scale
                        + size[i] as f32 * (0.5 - [ox, oy][i]);
                }
            }
        }
        Some(Self { mesh: mi, faces })
    }
}
