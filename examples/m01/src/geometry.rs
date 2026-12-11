//! Dimensions in millimetres. Each surface owns a UV chart. Charts for a part
//! share one rectangular region so its finish can be isolated by a paint mask.
use serde_json::{json, Value};
use std::{collections::BTreeMap, f32::consts::TAU, fs, path::Path};
pub type V = [f32; 3];
pub const X: V = [1., 0., 0.];
pub const Y: V = [0., 1., 0.];
pub const Z: V = [0., 0., 1.];
pub fn add(a: V, b: V) -> V {
    std::array::from_fn(|i| a[i] + b[i])
}
pub fn mul(a: V, s: f32) -> V {
    a.map(|x| x * s)
}
pub fn sub(a: V, b: V) -> V {
    add(a, mul(b, -1.))
}
pub fn mix(a: V, b: V, t: f32) -> V {
    add(a, mul(sub(b, a), t))
}
fn cross(a: V, b: V) -> V {
    [
        a[1] * b[2] - a[2] * b[1],
        a[2] * b[0] - a[0] * b[2],
        a[0] * b[1] - a[1] * b[0],
    ]
}
fn len(a: V) -> f32 {
    a.iter().map(|x| x * x).sum::<f32>().sqrt()
}
pub fn unit(a: V) -> V {
    mul(a, 1. / len(a))
}
pub const IVORY: usize = 0;
pub const ORANGE: usize = 1;
pub const FRAME: usize = 2;
pub const STEEL: usize = 3;
pub const RUBBER: usize = 4;
pub const GLASS: usize = 5;
pub const LED: usize = 6;
pub const SLATE: usize = 7;
const MATERIALS: [(&str, &str, f32, f32); 8] = [
    ("Porcelain", "#e8e4d8", 0.12, 0.35),
    ("Signal", "#ff681d", 0.18, 0.32),
    ("Graphite", "#303843", 0.55, 0.41),
    ("Alloy", "#9ca7ae", 0.81, 0.29),
    ("Elastomer", "#191e26", 0.03, 0.74),
    ("Lens", "#102331", 0.42, 0.14),
    ("Photon", "#47ecff", 0.05, 0.22),
    ("Basalt", "#576473", 0.58, 0.37),
];
type Rect = [f32; 4];
#[derive(Default)]
struct Chart {
    vertices: Vec<(V, V, [f32; 2])>,
    indices: Vec<u32>,
    size: [f32; 2],
    face: String,
}
impl Chart {
    fn new(w: f32, h: f32, face: &str) -> Self {
        Self {
            size: [w, h],
            face: face.into(),
            ..Self::default()
        }
    }
    fn quad(&mut self, i: u32, stride: u32) {
        self.indices
            .extend([i, i + stride, i + 1, i + 1, i + stride, i + stride + 1]);
    }
    fn weight(&self) -> f32 {
        (self.size[0] * self.size[1]).max(120.)
    }
}
#[derive(Default)]
pub struct Model {
    parts: Vec<(String, BTreeMap<usize, Vec<Chart>>)>,
}
impl Model {
    pub fn part(&mut self, name: &str) {
        assert!(!self.parts.iter().any(|p| p.0 == name));
        self.parts.push((name.into(), BTreeMap::new()));
    }
    fn push(&mut self, m: usize, c: Chart) {
        self.parts
            .last_mut()
            .unwrap()
            .1
            .entry(m)
            .or_default()
            .push(c);
    }
    pub fn panel(&mut self, m: usize, p: V, size: V, r: f32) {
        self.block(m, p, size, r, [X, Y, Z], 1.);
    }
    pub fn arm(&mut self, m: usize, a: V, b: V, w: f32, d: f32, r: f32, taper: f32) {
        let y = unit(sub(b, a));
        let z = unit(cross(X, y));
        let x = cross(y, z);
        self.block(
            m,
            mix(a, b, 0.5),
            [w, len(sub(b, a)), d],
            r,
            [x, y, z],
            taper,
        );
    }
    // Rounded cuboid via six patches of the offset surface of a smaller cuboid.
    fn block(&mut self, m: usize, p: V, size: V, r: f32, basis: [V; 3], taper: f32) {
        let half = mul(size, 0.5);
        let radius = r.min(half.into_iter().reduce(f32::min).unwrap() * 0.96);
        let inner = half.map(|s| s - radius);
        let rot = |v: V| {
            add(
                add(mul(basis[0], v[0]), mul(basis[1], v[1])),
                mul(basis[2], v[2]),
            )
        };
        let cuts = |i: usize| {
            let h = half[i];
            let k = inner[i];
            if radius < 3. {
                vec![-h, -k, k, h]
            } else {
                vec![-h, -k - radius * 0.5, -k, k, k + radius * 0.5, h]
            }
        };
        for (a, b, c, s, label) in [
            (0, 1, 2, 1., "front"),
            (0, 1, 2, -1., "back"),
            (2, 1, 0, 1., "right"),
            (2, 1, 0, -1., "left"),
            (0, 2, 1, 1., "top"),
            (0, 2, 1, -1., "base"),
        ] {
            let (us, vs) = (cuts(a), cuts(b));
            let mut chart = Chart::new(size[a], size[b], label);
            for (j, &v) in vs.iter().enumerate() {
                for (i, &u) in us.iter().enumerate() {
                    let mut q = [0.; 3];
                    q[c] = s * half[c];
                    q[a] = if c == 0 {
                        -s * u
                    } else if c == 2 {
                        s * u
                    } else {
                        u
                    };
                    q[b] = if c == 1 { s * v } else { -v };
                    let core = std::array::from_fn(|k| q[k].clamp(-inner[k], inner[k]));
                    let mut n = unit(sub(q, core));
                    let mut pos = add(core, mul(n, radius));
                    let scale = 1. + (taper - 1.) * (pos[1] / size[1] + 0.5);
                    n[1] = n[1] * scale - (pos[0] * n[0] + pos[2] * n[2]) * (taper - 1.) / size[1];
                    pos[0] *= scale;
                    pos[2] *= scale;
                    chart.vertices.push((
                        add(p, rot(pos)),
                        rot(unit(n)),
                        [0.5 + u / size[a], 0.5 + v / size[b]],
                    ));
                    if i + 1 < us.len() && j + 1 < vs.len() {
                        chart.quad((j * us.len() + i) as u32, us.len() as u32);
                    }
                }
            }
            self.push(m, chart);
        }
    }
    pub fn rod(&mut self, m: usize, a: V, b: V, r: f32) {
        self.disc(m, mix(a, b, 0.5), unit(sub(b, a)), r, len(sub(b, a)));
    }
    pub fn disc(&mut self, m: usize, p: V, axis: V, r: f32, h: f32) {
        let z = unit(axis);
        let x = unit(cross(if z[1].abs() > 0.95 { Z } else { Y }, z));
        let y = cross(z, x);
        let seg = if r < 5. {
            10
        } else if r < 15. {
            20
        } else {
            44
        };
        let edge = (h * 0.21).min(r * 0.12).min(3.);
        let ring = |i: u32| {
            let t = i as f32 * TAU / seg as f32;
            add(mul(x, t.cos()), mul(y, t.sin()))
        };
        let mut wall = Chart::new(r * TAU, h, "rim");
        for (j, (d, rad, slope)) in [
            (h / 2., r - edge, 1.0_f32),
            (h / 2. - edge, r, 0.),
            (-h / 2. + edge, r, 0.),
            (-h / 2., r - edge, -1.),
        ]
        .into_iter()
        .enumerate()
        {
            for i in 0..=seg {
                let n = ring(i);
                wall.vertices.push((
                    add(p, add(mul(z, d), mul(n, rad))),
                    unit(add(mul(n, 1. - slope.abs()), mul(z, slope))),
                    [i as f32 / seg as f32, 0.5 - d / h],
                ));
                if j < 3 && i < seg {
                    wall.quad(j as u32 * (seg + 1) + i, seg + 1);
                }
            }
        }
        self.push(m, wall);
        for s in [1., -1.] {
            let mut cap = Chart::new(r * 2., r * 2., "cap");
            let n = mul(z, s);
            let o = add(p, mul(n, h / 2.));
            cap.vertices.push((o, n, [0.5, 0.5]));
            for i in 0..seg {
                let t = i as f32 * TAU / seg as f32;
                cap.vertices.push((
                    add(o, mul(ring(i), r - edge)),
                    n,
                    [0.5 + 0.5 * t.cos(), 0.5 - 0.5 * t.sin()],
                ));
                let (a, b) = (i + 1, (i + 1) % seg + 1);
                cap.indices
                    .extend(if s > 0. { [0, a, b] } else { [0, b, a] });
            }
            self.push(m, cap);
        }
    }
}
fn pack(weights: &[f32], rect: Rect, out: &mut Vec<Rect>) {
    if weights.len() == 1 {
        out.push(rect);
        return;
    }
    let sum = weights.iter().sum::<f32>();
    let mut a = weights[0];
    let mut n = 1;
    while n < weights.len() - 1 && (a + weights[n] - sum / 2.).abs() < (a - sum / 2.).abs() {
        a += weights[n];
        n += 1;
    }
    let k = usize::from(rect[3] - rect[1] > rect[2] - rect[0]);
    let mut left = rect;
    let mut right = rect;
    left[k + 2] = rect[k] + (rect[k + 2] - rect[k]) * a / sum;
    right[k] = left[k + 2];
    pack(&weights[..n], left, out);
    pack(&weights[n..], right, out);
}
fn inset([x, y, r, b]: Rect, pad: f32) -> Rect {
    let d = pad.min((r - x) * 0.14).min((b - y) * 0.14);
    [x + d, y + d, r - d, b - d]
}
fn linear(hex: &str) -> V {
    [1, 3, 5].map(|i| {
        let s = u8::from_str_radix(&hex[i..i + 2], 16).unwrap() as f32 / 255.;
        ((s + 0.055) / 1.055).powf(2.4)
    })
}
impl Model {
    pub fn save(&self, dir: &Path) {
        let pivots: Vec<V> = self
            .parts
            .iter()
            .map(|(_, m)| {
                let mut lo = [f32::MAX; 3];
                let mut hi = [f32::MIN; 3];
                for (p, _, _) in m.values().flatten().flat_map(|c| &c.vertices) {
                    for i in 0..3 {
                        lo[i] = lo[i].min(p[i]);
                        hi[i] = hi[i].max(p[i]);
                    }
                }
                mix(lo, hi, 0.5)
            })
            .collect();
        let mut bin = Vec::new();
        let mut views = vec![];
        let mut accessors = vec![];
        let mut prims = vec![Vec::new(); self.parts.len()];
        let mut mats = vec![];
        let mut recipe = vec![];
        let mut tris = 0;
        for (m, (name, color, metallic, roughness)) in MATERIALS.iter().copied().enumerate() {
            let mut mat = json!({"name":name,"pbrMetallicRoughness":{"baseColorFactor":[linear(color)[0],linear(color)[1],linear(color)[2],1],"metallicFactor":metallic,"roughnessFactor":roughness}});
            if m == LED {
                mat["emissiveFactor"] = json!(linear(color));
            }
            mats.push(mat);
            let mut groups: Vec<_> = self
                .parts
                .iter()
                .enumerate()
                .filter_map(|(i, (_, ms))| ms.get(&m).map(|cs| (i, cs)))
                .collect();
            let weight = |cs: &Vec<Chart>| cs.iter().map(Chart::weight).sum::<f32>().sqrt();
            groups.sort_by(|a, b| weight(b.1).total_cmp(&weight(a.1)));
            let mut rects = vec![];
            pack(
                &groups.iter().map(|g| weight(g.1)).collect::<Vec<_>>(),
                [0., 0., 1., 1.],
                &mut rects,
            );
            let mut layers = vec![];
            for ((id, cs), rect) in groups.into_iter().zip(rects) {
                let mut pos = vec![];
                let mut normals = vec![];
                let mut uv = vec![];
                let mut idx = vec![];
                let mut tiles = vec![];
                let mut faces = vec![];
                pack(
                    &cs.iter().map(Chart::weight).collect::<Vec<_>>(),
                    inset(rect, 0.001),
                    &mut tiles,
                );
                for (chart, tile) in cs.iter().zip(tiles) {
                    let [x, y, r, b] = inset(tile, 0.00075);
                    let offset = (pos.len() / 3) as u32;
                    for (p, n, t) in &chart.vertices {
                        // Leg beams are built from hip down. Keep the printed leg codes upright.
                        let t = if self.parts[id].0.ends_with("_Guard") {
                            [1. - t[0], 1. - t[1]]
                        } else {
                            *t
                        };
                        pos.extend(mul(sub(*p, pivots[id]), 0.001));
                        normals.extend(*n);
                        uv.extend([x + t[0] * (r - x), y + t[1] * (b - y)]);
                    }
                    idx.extend(chart.indices.iter().map(|i| offset + i));
                    faces.push(json!([chart.face, x, y, r, b]));
                }
                tris += idx.len() / 3;
                let mut acc = |bytes: Vec<u8>, kind: &str, n: usize, component: u32| {
                    let i = views.len();
                    views.push(json!({"buffer":0,"byteOffset":bin.len(),"byteLength":bytes.len()}));
                    bin.extend(bytes);
                    accessors.push(
                        json!({"bufferView":i,"type":kind,"count":n,"componentType":component}),
                    );
                    i
                };
                let floats = |v: &[f32]| v.iter().flat_map(|x| x.to_le_bytes()).collect::<Vec<_>>();
                let p = acc(floats(&pos), "VEC3", pos.len() / 3, 5126);
                let n = acc(floats(&normals), "VEC3", normals.len() / 3, 5126);
                let t = acc(floats(&uv), "VEC2", uv.len() / 2, 5126);
                let i = acc(
                    idx.iter().flat_map(|x| x.to_le_bytes()).collect(),
                    "SCALAR",
                    idx.len(),
                    5125,
                );
                for (key, f) in [("min", f32::min as fn(f32, f32) -> f32), ("max", f32::max)] {
                    accessors[p][key] = json!([0, 1, 2].map(|j| pos[j..]
                        .iter()
                        .step_by(3)
                        .copied()
                        .reduce(f)
                        .unwrap()));
                }
                prims[id].push(json!({"attributes":{"POSITION":p,"NORMAL":n,"TEXCOORD_0":t},"indices":i,"material":m}));
                layers.push(json!({"name":self.parts[id].0,"rect":rect,"faces":faces}));
            }
            recipe.push(json!({"name":name,"color":color,"metallic":metallic,"roughness":roughness,"parts":layers}));
        }
        let nodes: Vec<_> = self
            .parts
            .iter()
            .enumerate()
            .map(|(i, (name, _))| json!({"mesh":i,"name":name,"translation":mul(pivots[i],0.001)}))
            .collect();
        let meshes: Vec<_> = prims
            .into_iter()
            .enumerate()
            .map(|(i, p)| json!({"name":self.parts[i].0,"primitives":p}))
            .collect();
        let root: Value = json!({"asset":{"version":"2.0","generator":"Arachne M-01"},"scene":0,"scenes":[{"nodes":(0..nodes.len()).collect::<Vec<_>>()}],"nodes":nodes,"meshes":meshes,"materials":mats,"buffers":[{"byteLength":bin.len()}],"accessors":accessors,"bufferViews":views});
        let mut json = serde_json::to_vec(&root).unwrap();
        while json.len() % 4 != 0 {
            json.push(32);
        }
        let mut bytes = b"glTF".to_vec();
        for n in [
            2,
            (28 + json.len() + bin.len()) as u32,
            json.len() as u32,
            0x4e4f534a,
        ] {
            bytes.extend(n.to_le_bytes());
        }
        bytes.extend(json);
        bytes.extend((bin.len() as u32).to_le_bytes());
        bytes.extend(b"BIN\0");
        bytes.extend(bin);
        fs::create_dir_all(dir).unwrap();
        fs::write(dir.join("M01.glb"), bytes).unwrap();
        fs::write(dir.join("atlas.json"), serde_json::to_vec(&recipe).unwrap()).unwrap();
        crate::finish::masks(dir, &recipe);
        println!(
            "{} parts, {} triangles, {} independent UV regions",
            nodes.len(),
            tris,
            views.len() / 4
        );
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn surveyor_has_paintable_geometry_and_four_grounded_soles() {
        let model = crate::surveyor();
        assert_eq!(model.parts.len(), 80);
        let mut used = [false; 8];
        let mut grounded = 0;
        for (name, slots) in model.parts {
            let mut lowest = f32::MAX;
            for (index, charts) in slots {
                used[index] = true;
                for c in charts {
                    for (p, n, t) in &c.vertices {
                        assert!(p.iter().all(|v| v.is_finite()));
                        assert!((len(*n) - 1.).abs() < 0.0001);
                        assert!(t.iter().all(|u| (0.0..=1.0).contains(u)));
                        lowest = lowest.min(p[1]);
                    }
                    for tri in c.indices.chunks_exact(3) {
                        let pts = [0, 1, 2].map(|i| c.vertices[tri[i] as usize].0);
                        let area = len(cross(sub(pts[1], pts[0]), sub(pts[2], pts[0])));
                        assert!(area > 0.00001, "degenerate face on {name}");
                    }
                }
            }
            if name.ends_with("_Sole") {
                assert!(lowest.abs() < 0.001);
                grounded += 1;
            } else {
                assert!(lowest > 0.0, "{name} touches the floor");
            }
        }
        assert_eq!(grounded, 4);
        assert!(used.iter().all(|m| *m));
    }

    #[test]
    fn chart_packing_keeps_surfaces_separate() {
        let model = crate::surveyor();
        for (_, slots) in model.parts {
            for charts in slots.values() {
                let mut tiles = vec![];
                pack(
                    &charts.iter().map(Chart::weight).collect::<Vec<_>>(),
                    [0., 0., 1., 1.],
                    &mut tiles,
                );
                assert_eq!(tiles.len(), charts.len());
                for (i, &[x, y, r, b]) in tiles.iter().enumerate() {
                    assert!(x < r && y < b);
                    for &[x2, y2, r2, b2] in &tiles[..i] {
                        assert!(x >= r2 || x2 >= r || y >= b2 || y2 >= b);
                    }
                }
            }
        }
    }
}
