//! Tile operators shared by live preview, tracing inputs and delivery.
//! All color math is linear. Normal maps use encoded tangent-space RGB.
use super::{Field, Source, Tile};

#[path = "material_scalar.rs"]
mod scalar;
use scalar::ratio;

pub(super) struct Compute {
    pub op: Op,
    pub args: Vec<Source>,
}
#[derive(Clone, Copy)]
pub(super) enum Op {
    Range(bool),
    Clamp,
    Fresnel,
    Invert,
    Curve([f64; 5]),
    Blend(u8),
    Math(u8),
    Normal(bool),
    Detail,
    Bump(bool),
    Uv,
    Position,
    Offset(V),
    Geometry,
    Encode,
    Map(V, V),
    Project(u8),
    Combine,
    Vector(u8),
    Magnitude(u8),
    Brick(f64),
    Voronoi(f64),
    White,
    Checker,
    Gradient(u8),
    Surface(usize, bool),
    Emission,
    Scatter(f64),
}
type V = [f64; 3];
fn dot(a: V, b: V) -> f64 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}
fn unit(v: V) -> V {
    let n = dot(v, v).sqrt();
    if n > 1e-10 {
        v.map(|x| x / n)
    } else {
        [0., 0., 1.]
    }
}
fn cross(a: V, b: V) -> V {
    [
        a[1] * b[2] - a[2] * b[1],
        a[2] * b[0] - a[0] * b[2],
        a[0] * b[1] - a[1] * b[0],
    ]
}
fn decode(v: V) -> V {
    unit(v.map(|v| 2. * v - 1.))
}
fn encode(v: V) -> V {
    unit(v).map(|v| 0.5 * v + 0.5)
}
fn mix(a: f64, b: f64, t: f64) -> f64 {
    a + (b - a) * t.clamp(0., 1.)
}
fn hash(x: f64, y: f64, seed: u32) -> f64 {
    let mut v = (x as i64 as u32).wrapping_mul(0x9e3779b9)
        ^ (y as i64 as u32).wrapping_mul(0x85ebca6b)
        ^ seed;
    v = (v ^ (v >> 16)).wrapping_mul(0x7feb352d);
    v = (v ^ (v >> 15)).wrapping_mul(0x846ca68b);
    f64::from(v ^ (v >> 16)) / 4294967296.
}
// The nine sites depend on the integer cell and the node's fixed jitter.
// Adjacent samples frequently share the entire neighborhood.
struct VoronoiCell {
    key: [f64; 3],
    sites: [[f64; 2]; 9],
}

impl VoronoiCell {
    fn new() -> Self {
        Self { key: [f64::NAN; 3], sites: [[0.; 2]; 9] }
    }

    fn distance(&mut self, x: f64, y: f64, jitter: f64) -> f64 {
        let key = [x.floor(), y.floor(), jitter];
        if self.key != key {
            self.key = key;
            for (index, site) in self.sites.iter_mut().enumerate() {
                let u = key[0] + ((index % 3) as i32 - 1) as f64;
                let v = key[1] + ((index / 3) as i32 - 1) as f64;
                *site = [u + mix(0.5, hash(u, v, 83), jitter), v + mix(0.5, hash(u, v, 313), jitter)];
            }
        }
        let mut dist = 4f64;
        for &[u, v] in &self.sites {
            let (px, py) = (u - x, v - y);
            dist = dist.min(px * px + py * py);
        }
        dist.sqrt()
    }
}

#[test]
fn voronoi_sites_preserve_direct_hashes_at_cell_and_jitter_changes() {
    fn direct(x: f64, y: f64, jitter: f64) -> f64 {
        let mut dist = 4f64;
        for dy in -1..=1 {
            for dx in -1..=1 {
                let u = x.floor() + f64::from(dx);
                let v = y.floor() + f64::from(dy);
                let px = u + mix(0.5, hash(u, v, 83), jitter) - x;
                let py = v + mix(0.5, hash(u, v, 313), jitter) - y;
                dist = dist.min(px * px + py * py);
            }
        }
        dist.sqrt()
    }

    let mut cell = VoronoiCell::new();
    for start in [-1e18, -512.0, -1.0, 0.0, 1.0, 4096.0, 1e18] {
        for jitter in [0., 0.5, 1., 0.73] {
            for i in -80..=80 {
                let x = start + f64::from(i) / 32.;
                let y = start - f64::from(i) / 64.;
                assert_eq!(cell.distance(x, y, jitter).to_bits(), direct(x, y, jitter).to_bits());
            }
            assert_eq!(cell.distance(1.5, 0., jitter), direct(1.5, 0., jitter));
            assert_eq!(cell.distance(1.5, 0., 1. - jitter), direct(1.5, 0., 1. - jitter));
        }
    }
}
fn blend(mode: u8, a: f64, b: f64) -> f64 {
    match mode {
        0 => a * b,
        1 => a + b - a * b,
        2 => {
            if a < 0.5 {
                2. * a * b
            } else {
                1. - 2. * (1. - a) * (1. - b)
            }
        }
        3 => a + b,
        4 => a - b,
        5 => (a - b).abs(),
        6 => a.min(b),
        7 => a.max(b),
        _ => a + (2. * b - 1.) * a * (1. - a),
    }
}
fn curve(points: [f64; 5], x: f64) -> f64 {
    // Cubic Hermite with bounded, monotonic tangents at the five knots.
    let u = x.clamp(0., 1.) * 4.;
    let j = (u as usize).min(3);
    let f = u - j as f64;
    let tangent = |i: usize| match i {
        0 => points[1] - points[0],
        4 => points[4] - points[3],
        _ => {
            let a = points[i] - points[i - 1];
            let b = points[i + 1] - points[i];
            if a * b > 0. {
                2. * a * b / (a + b)
            } else {
                0.
            }
        }
    };
    mix(points[j], points[j + 1], f * f * (3. - 2. * f))
        + f * (1. - f) * ((1. - f) * tangent(j) - f * tangent(j + 1))
}
fn math(mode: u8, a: f64, b: f64) -> f64 {
    match mode {
        0 => a.powf(b),
        1 => a.abs(),
        2 => a.max(0.).sqrt(),
        3 => a.sin(),
        4 => a.cos(),
        5 => a.floor(),
        6 => a.ceil(),
        7 => a - a.floor(),
        8 => f64::from(a < b),
        9 => f64::from(a > b),
        _ => {
            if b.abs() > 1e-12 {
                a % b
            } else {
                0.
            }
        }
    }
}
fn slope(i: usize, a: Option<usize>, b: Option<usize>, f: impl Fn(usize) -> f64) -> f64 {
    (f(b.unwrap_or(i)) - f(a.unwrap_or(i))) * if a.is_some() && b.is_some() { 0.5 } else { 1. }
}

// A textured mix factor cannot change identical, constant channel values.
// Still run the operator once, including the normal decode/encode step.
// Preserve per-row evaluation for NaN factors and signed zero arithmetic.
fn constant_surface_channel(fields: &[Field], width: usize, count: usize) -> bool {
    let [a, b, factor] = fields else { return false };
    if !a.broadcast() || !b.broadcast() || count == 0 { return false; }
    for c in 0..width {
        let value = a.value(0, c);
        if !value.is_finite() || value.to_bits() == (-0.0_f64).to_bits()
            || value.to_bits() != b.value(0, c).to_bits()
        {
            return false;
        }
    }
    (0..count).all(|i| !factor.value(i, 0).is_nan())
}

impl Tile<'_> {
    fn neighbour(&self, i: usize, dx: i64, dy: i64) -> Option<usize> {
        let n = self.indices[i];
        let w = self.size[0];
        if !(0..w).contains(&(n % w + dx)) {
            return None;
        }
        let delta = dx + dy * w;
        let j = (i as i64 + delta) as usize;
        if self.indices.get(j) == Some(&(n + delta)) {
            Some(j)
        } else {
            self.indices.binary_search(&(n + delta)).ok()
        }
    }
    fn contiguous(&self) -> bool {
        isize::try_from(self.size[0]).is_ok()
            && self.indices.first().is_some_and(|&id| id >= 0)
            && self.indices.windows(2).all(|pair| pair[0].checked_add(1) == Some(pair[1]))
    }

    fn neighbours(&self, i: usize, dense: bool) -> [Option<usize>; 4] {
        if !dense {
            return [(-1, 0), (1, 0), (0, 1), (0, -1)]
                .map(|(dx, dy)| self.neighbour(i, dx, dy));
        }
        // In a contiguous tile, row neighbours are exactly one width away.
        // A band or halo can start or end partway through an atlas row.
        let width = self.size[0] as usize;
        let col = self.indices[i] % self.size[0];
        [
            if col > 0 { i.checked_sub(1) } else { None },
            (col + 1 < self.size[0] && i + 1 < self.count).then_some(i + 1),
            (i + width < self.count).then_some(i + width),
            i.checked_sub(width),
        ]
    }
    pub(super) fn compute(&mut self, op: &Compute) {
        use Op::*;
        let args: Vec<Field> = op.args.iter().map(|&a| self.get(a)).collect();
        let width = match op.op {
            Range(_) | Clamp | Fresnel | Math(_) | Magnitude(_) | Brick(_) | Voronoi(_) | White
            | Checker | Gradient(_) => 1,
            Surface(k, _) if !matches!(k, 0 | 3 | 5) => 1,
            Project(_) => 2,
            _ => 3,
        };
        let uniform = match op.op {
            Geometry | Position => false,
            _ if args.iter().all(|a| a.broadcast()) => true,
            Surface(_, false) => constant_surface_channel(&args, width, self.count),
            _ => false,
        };
        let count = if uniform { 1 } else { self.count };
        let dense = matches!(op.op, Geometry | Bump(_) | Scatter(_))
            && self.contiguous();
        let mut cell = VoronoiCell::new();
        let mut data = Vec::with_capacity(count * width);
        for i in 0..count {
            let s = |k: usize| args[k].value(i, 0);
            let v = |k: usize| -> V { std::array::from_fn(|j| args[k].value(i, j)) };
            let one = |x| [x, 0., 0.];
            let result: V = match op.op {
                Range(clamp) => one(scalar::map_range(s(0), s(1), s(2), s(3), s(4), clamp)),
                Clamp => one(scalar::clamp(s(0), s(1), s(2))),
                Math(mode) => one(math(mode, s(0), s(1))),
                Fresnel => one(scalar::fresnel(s(0), s(1))),
                Invert => v(0).map(|a| mix(a, 1. - a, s(1))),
                Curve(knots) => v(0).map(|a| mix(a, curve(knots, a), s(1))),
                Blend(mode) => std::array::from_fn(|j| {
                    let a = args[0].value(i, j);
                    mix(a, blend(mode, a, args[1].value(i, j)), s(2))
                }),
                Normal(flip) => {
                    let [x, y, z] = decode(v(0));
                    encode([
                        x * s(1),
                        y * s(1) * if flip { -1. } else { 1. },
                        mix(1., z, s(1)),
                    ])
                }
                Detail => {
                    let a = decode(v(0));
                    let b = decode(v(1));
                    encode([a[0] + s(2) * b[0], a[1] + s(2) * b[1], a[2]])
                }
                Bump(invert) => {
                    let a = decode(v(0));
                    let [left, right, next, previous] = self.neighbours(i, dense);
                    let h = |j| args[1].value(j, 0);
                    let k = s(2) * if invert { -1. } else { 1. };
                    encode([
                        a[0] - k * self.size[0] as f64 * slope(i, left, right, h),
                        a[1] + k * self.size[1] as f64 * slope(i, previous, next, h),
                        a[2],
                    ])
                }
                Geometry => {
                    let [left, right, next, previous] = self.neighbours(i, dense);
                    let d = |a, b| {
                        std::array::from_fn(|j| {
                            slope(i, a, b, |k| f64::from(self.points[k][j]))
                        })
                    };
                    unit(cross(d(left, right), d(next, previous)))
                }
                Position => self.points[i].map(f64::from),
                Encode => encode(v(0)),
                Offset(origin) => std::array::from_fn(|j| args[0].value(i, j) - origin[j]),
                Uv => [s(0), args[0].value(i, 1), 0.],
                Combine => [s(0), s(1), s(2)],
                Map(scale, offset) => {
                    std::array::from_fn(|j| scale[j] * args[0].value(i, j) + offset[j])
                }
                Project(axis) => {
                    let [x, y, z] = v(0);
                    match axis {
                        0 => [x, y, 0.],
                        1 => [x, z, 0.],
                        _ => [y, z, 0.],
                    }
                }
                Vector(mode) => {
                    let a = v(0);
                    let b = v(1);
                    match mode {
                        4 => {
                            if dot(a, a) > 0. {
                                unit(a)
                            } else {
                                [0.; 3]
                            }
                        }
                        5 => cross(a, b),
                        6 => [dot(a, b); 3],
                        7 => [dot(a, a).sqrt(); 3],
                        _ => std::array::from_fn(|j| match mode {
                            0 => a[j] + b[j],
                            1 => a[j] - b[j],
                            2 => a[j] * b[j],
                            _ => ratio(a[j], b[j]),
                        }),
                    }
                }
                Magnitude(m) => one(if m >= 6 { s(0) } else { dot(v(0), v(0)).sqrt() }),
                Brick(_) | Voronoi(_) | White | Checker | Gradient(_) => {
                    let x = s(0) * s(1);
                    let y = args[0].value(i, 1) * s(1);
                    one(match op.op {
                        Brick(w) => {
                            let u = (x + (y * 2.).floor().rem_euclid(2.) * 0.5).rem_euclid(1.);
                            let v = (y * 2.).rem_euclid(1.);
                            f64::from(u.min(1. - u).min(v.min(1. - v) * 0.5) > w * 0.5)
                        }
                        Voronoi(j) => cell.distance(x, y, j),
                        White => hash(x.floor(), y.floor(), 991),
                        Checker => (x.floor() + y.floor()).rem_euclid(2.),
                        Gradient(mode) => match mode {
                            0 => x,
                            1 => y.atan2(x) / std::f64::consts::TAU + 0.5,
                            2 => 1. - x.hypot(y),
                            _ => (x + y) * 0.5,
                        }
                        .clamp(0., 1.),
                        _ => unreachable!(),
                    })
                }
                Surface(k, add) => {
                    let mut value = [0.; 3];
                    for (j, c) in value.iter_mut().enumerate().take(width) {
                        let a = args[0].value(i, j);
                        let b = args[1].value(i, j);
                        *c = if add && matches!(k, 0 | 5 | 6) {
                            (a + b).min(1.)
                        } else {
                            mix(a, b, s(2))
                        };
                    }
                    if k == 3 {
                        encode(decode(value))
                    } else {
                        value
                    }
                }
                Emission => v(0).map(|a| a * s(1)),
                Scatter(amount) => {
                    let rows = self.neighbours(i, dense).map(|index| index.unwrap_or(i));
                    std::array::from_fn(|j| {
                        let a = args[0].value(i, j);
                        let total = rows.iter().map(|&row| args[0].value(row, j)).sum::<f64>();
                        mix(a, total * 0.25, amount * [1., 0.6, 0.35][j])
                    })
                }
            };
            data.extend(result[..width].iter().map(|&x| {
                if x.is_finite() {
                    x.clamp(-1e16, 1e16) as f32
                } else {
                    0.
                }
            }));
        }
        self.slots
            .push(self.arena.floats(data, if uniform { 0 } else { width }));
    }
}

#[cfg(test)]
mod tests {
    use super::super::{BakeGraph, Plan};
    use super::*;
    use serde_json::{json, Value};
    #[test]
    fn constant_surface_channels_match_per_row_mixes_and_normal_encoding() {
        use super::super::Kind;
        let compare = |channel, a: V, b: V, factors: [f64; 5], uniform| {
            let width = if channel == 1 { 1 } else { 3 };
            let kind = if width == 1 { Kind::Scalar } else { Kind::Color };
            let op = Compute {
                op: Op::Surface(channel, false),
                args: vec![Source::Slot(0, kind), Source::Slot(1, kind), Source::Slot(2, Kind::Scalar)],
            };
            let rows = [a; 5];
            let evaluate = |stride| {
                let mut tile = Tile {
                    points: &[], count: 5, size: [5, 1], indices: &[0, 1, 2, 3, 4],
                    uv: None, paint: Field::from_storage(&[0f32; 3], 0, 1, 0), width: 3,
                    slots: vec![
                        Field::from_storage(rows.as_flattened(), stride, 1, 1),
                        Field::from_storage(&b, 0, 1, 1),
                        Field::from_storage(&factors, 1, 1, 1),
                    ],
                    arena: Default::default(),
                };
                tile.compute(&op);
                let result = tile.slots[3];
                let mut bits = Vec::new();
                for i in 0..5 {
                    for c in 0..width {
                        bits.push(result.value(i, c).to_bits());
                    }
                }
                (result.broadcast(), bits)
            };
            let (actual, bits) = evaluate(0);
            assert_eq!(actual, uniform);
            assert_eq!(bits, evaluate(3).1);
        };
        let t = [-0.0, -1., 0.37, 1., f64::INFINITY];
        let a = [0.51, 0.49, 0.97];
        for channel in [0, 1, 3, 5] {
            compare(channel, a, a, t, true);
            compare(channel, a, [0.1; 3], t, false);
            compare(channel, [-0.; 3], [-0.; 3], t, false);
            compare(channel, a, a, [0., 1., f64::NAN, 0.2, 0.5], false);
        }
    }

    #[test]
    fn dense_neighbours_match_indexed_lookup_at_partial_rows_and_halos() {
        let check = |width: i64, indices: &[i64], dense: bool| {
            let tile = Tile {
                points: &[], count: indices.len(), size: [width; 2], indices,
                uv: None, paint: Field::from_storage(&[0f32; 3], 0, 1, 0), width: 3,
                slots: Vec::new(), arena: Default::default(),
            };
            assert_eq!(tile.contiguous(), dense);
            if dense {
                for i in 0..indices.len() {
                    assert_eq!(tile.neighbours(i, true), tile.neighbours(i, false));
                }
            }
        };
        for width in [1, 3, 256, 4096, 8192] {
            for first in [0, 1, width - 1, width + 7] {
                check(width, &[first], true);
                check(width, &(first..first + width * 3 + 5).collect::<Vec<_>>(), true);
            }
        }
        check(5, &[9, 10, 13, 14], false);
        check(5, &[0, 1, 1, 2], false);
        check(5, &[-1, 0, 1], false);
    }

    fn sample(node: Value, port: &str, target: &str) -> Vec<[f32; 14]> {
        let graph = json!({"nodes":[node,{"id":"p","type":"pbr","params":{},"inputs":{
            (target):{"node":"n","port":port}}},
            {"id":"o","type":"output","params":{},"inputs":{"surface":{"node":"p","port":"surface"}}}]});
        let spec = serde_json::from_value(graph).unwrap();
        let graph = BakeGraph {
            plan: Plan::compile(spec, true, true).unwrap(),
            images: vec![],
        };
        let mut result = vec![[0.; 14]; 4];
        graph
            .evaluate(&[[0.; 14]; 4], &[0, 1, 2, 3], 2, None, None, &mut result)
            .unwrap();
        result
    }
    #[test]
    fn equal_patterns_share_storage_only_for_equal_parameters_and_wiring() {
        let count = |scale, inputs| {
            let graph = json!({"nodes":[
                {"id":"uv","type":"uv","params":{},"inputs":{}},
                {"id":"a","type":"checker","params":{"scale":2},"inputs":{}},
                {"id":"b","type":"checker","params":{"scale":scale},"inputs":inputs},
                {"id":"o","type":"output","params":{},"inputs":{}}
            ]});
            let plan = Plan::compile(serde_json::from_value(graph).unwrap(), true, true).unwrap();
            plan.slots
        };
        let one = count(2, json!({}));
        assert!(one > 0);
        assert_eq!(count(3, json!({})), 2 * one);
        assert_eq!(count(2, json!({"uv":{"node":"uv","port":"uv"}})), 2 * one);
    }

    #[test]
    fn ranges_patterns_and_tangent_data() {
        let node = |kind: &str, p: Value| json!({"id":"n","type":kind,"params":p,"inputs":{}});
        let a = sample(
            node(
                "mapRange",
                json!({"value":0.25,"fromMin":0,"fromMax":1,"toMin":1,"toMax":0,"clamp":true}),
            ),
            "value",
            "roughness",
        );
        assert_eq!(a[0][4], 0.75);
        let b = sample(node("checker", json!({"scale":2})), "value", "metallic");
        assert_ne!(b[0][3], b[1][3]);
        assert_eq!(b[0][3], b[3][3]);
        let n = sample(
            node(
                "normalMap",
                json!({"color":"#ff80ff","strength":0,"flipY":true}),
            ),
            "normal",
            "normal",
        );
        assert_eq!(&n[0][5..8], &[0.5, 0.5, 1.]);
        for i in 0..101 {
            let x = i as f64 / 100.;
            assert!((curve([0., 0.25, 0.5, 0.75, 1.], x) - x).abs() < 1e-10);
        }
    }
}
