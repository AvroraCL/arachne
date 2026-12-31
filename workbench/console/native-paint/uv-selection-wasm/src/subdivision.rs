// Catmull-Clark on a welded cage. Face-varying attributes stay on their
// respective side of a seam. Triangulation is deferred to the final pass.
use std::collections::HashMap;
type P = [f64; 3];
type Corner<T = Vec<f64>> = (usize, T);
fn add(a: P, b: P) -> P {
    std::array::from_fn(|i| a[i] + b[i])
}
fn scale(a: P, k: f64) -> P {
    a.map(|v| v * k)
}
fn pair(a: usize, b: usize) -> (usize, usize) {
    (a.min(b), a.max(b))
}
// The desktop surface tool needs exactly two inline UV components.
// The viewport may carry a variable number of face-varying channels.
pub(crate) trait Channels: Clone + std::ops::Index<usize, Output = f64> {
    fn generate(width: usize, value: impl FnMut(usize) -> f64) -> Self;
    fn midpoint(&self, other: &Self) -> Self;
}
impl Channels for Vec<f64> {
    fn generate(width: usize, value: impl FnMut(usize) -> f64) -> Self {
        (0..width).map(value).collect()
    }
    fn midpoint(&self, other: &Self) -> Self {
        self.iter().zip(other).map(|(x, y)| (x + y) * 0.5).collect()
    }
}
#[derive(Default)]
struct Fan {
    faces: P,
    mids: P,
    rim: P,
    count: usize,
    edges: usize,
    border: usize,
    bad: bool,
    sharp: Vec<(usize, f64)>,
}
use super::surface_cache::Plans;
use std::cell::RefCell;

struct Topology {
    edges: Vec<(usize, usize, usize)>,
    sides: Vec<usize>,
}
thread_local! {
    static CAGES: RefCell<Plans<Vec<usize>,Topology>> = const { RefCell::new(Plans::new(6<<20)) };
}

// The editable path owns per-corner channels. One-step triangle previews
// can keep channels packed in the source buffer and share the same stencil.
trait CageFace {
    fn size(&self) -> usize;
    fn vertex(&self, i: usize) -> usize;
}
impl<T> CageFace for Vec<Corner<T>> {
    fn size(&self) -> usize {
        self.len()
    }
    fn vertex(&self, i: usize) -> usize {
        self[i].0
    }
}
impl CageFace for [usize; 3] {
    fn size(&self) -> usize {
        3
    }
    fn vertex(&self, i: usize) -> usize {
        self[i]
    }
}
fn connectivity(faces: &[impl CageFace]) -> std::rc::Rc<Topology> {
    // Include face boundaries as well as exact welded vertex IDs.
    let key = faces
        .iter()
        .flat_map(|f| std::iter::once(f.size()).chain((0..f.size()).map(|i| f.vertex(i))))
        .collect();
    CAGES.with(|cache| {
        cache.borrow_mut().get(key, |key| {
            let mut lookup = HashMap::new();
            let mut edges = Vec::new();
            let mut sides = Vec::with_capacity(key.len() - faces.len());
            for f in faces {
                for j in 0..f.size() {
                    let (a, b) = pair(f.vertex(j), f.vertex((j + 1) % f.size()));
                    let k = *lookup.entry((a, b)).or_insert_with(|| {
                        edges.push((a, b, 0));
                        edges.len() - 1
                    });
                    edges[k].2 += 1;
                    sides.push(k);
                }
            }
            let bytes = (key.capacity() + sides.capacity() + edges.capacity() * 3)
                * std::mem::size_of::<usize>();
            (Topology { edges, sides }, bytes)
        })
    })
}

fn refine_points(
    p: &mut Vec<P>,
    faces: &[impl CageFace],
    plan: &Topology,
    creases: &mut HashMap<(usize, usize), f64>,
) {
    let old = std::mem::take(creases);
    let base = p.len();
    let mut fans: Vec<Fan> = (0..base).map(|_| Fan::default()).collect();
    let mut centers = vec![[0.; 3]; plan.edges.len()];
    let mut side = plan.sides.iter();
    for f in faces {
        let c = scale(
            (0..f.size()).fold([0.; 3], |a, j| add(a, p[f.vertex(j)])),
            1. / f.size() as f64,
        );
        p.push(c);
        for j in 0..f.size() {
            let a = f.vertex(j);
            fans[a].faces = add(fans[a].faces, c);
            fans[a].count += 1;
            let k = *side.next().unwrap();
            centers[k] = add(centers[k], c);
        }
    }
    // Insertion order keeps floating point sums reproducible.
    for (k, &(a, b, incidence)) in plan.edges.iter().enumerate() {
        let index = p.len();
        let m = scale(add(p[a], p[b]), 0.5);
        let w = old.get(&(a, b)).copied().unwrap_or_default();
        if w > 0. {
            creases.insert(pair(a, index), w);
            creases.insert(pair(b, index), w);
        }
        p.push(if incidence == 2 {
            add(
                scale(add(add(p[a], p[b]), centers[k]), 0.25 * (1. - w)),
                scale(m, w),
            )
        } else {
            m
        });
        for (x, y) in [(a, b), (b, a)] {
            let v = &mut fans[x];
            if !old.is_empty() && (w > 0. || incidence == 1) {
                v.sharp.push((y, if incidence == 1 { 1. } else { w }));
            }
            v.mids = add(v.mids, m);
            v.edges += 1;
            if incidence == 1 {
                v.rim = add(v.rim, p[y]);
                v.border += 1;
            }
            if incidence > 2 {
                v.bad = true;
            }
        }
    }
    let original = if old.is_empty() {
        Vec::new()
    } else {
        p[..base].to_vec()
    };
    for (i, v) in fans.iter_mut().enumerate() {
        if v.bad {
            continue;
        }
        let n = v.count as f64;
        if v.border == 2 {
            p[i] = add(scale(p[i], 0.75), scale(v.rim, 0.125));
        } else if v.border == 0 && v.edges == v.count && n >= 3. {
            p[i] = add(
                scale(p[i], (n - 3.) / n),
                scale(add(v.faces, scale(v.mids, 2.)), 1. / (n * n)),
            );
        }
        if v.sharp.len() >= 2 {
            v.sharp.sort_by(|a, b| b.1.total_cmp(&a.1));
            let a = v.sharp[0].0;
            let b = v.sharp[1].0;
            let w = v.sharp[1].1;
            let ridge = add(
                scale(original[i], 0.75),
                scale(add(original[a], original[b]), 0.125),
            );
            p[i] = add(scale(p[i], 1. - w), scale(ridge, w));
            if let Some(&(_, corner)) = v.sharp.get(2) {
                p[i] = add(scale(p[i], 1. - corner), scale(original[i], corner));
            }
        }
    }
}

pub(crate) fn refine_creased<T: Channels>(
    p: &mut Vec<P>,
    faces: Vec<Vec<Corner<T>>>,
    stride: usize,
    creases: &mut HashMap<(usize, usize), f64>,
) -> Vec<Vec<Corner<T>>> {
    let base = p.len();
    let edge_base = base + faces.len();
    let plan = connectivity(&faces);
    refine_points(p, &faces, &plan, creases);
    let mut out = Vec::with_capacity(plan.sides.len());
    let mut offset = 0;
    for (i, f) in faces.into_iter().enumerate() {
        let n = f.len();
        let c = T::generate(stride - 3, |j| f.iter().map(|v| v.1[j]).sum::<f64>() / n as f64);
        for j in 0..n {
            let (_, ref va) = f[j];
            let side = |k: usize, other: usize| {
                let channels = va.midpoint(&f[other].1);
                (edge_base + plan.sides[offset + k], channels)
            };
            out.push(vec![
                f[j].clone(),
                side(j, (j + 1) % n),
                (base + i, c.clone()),
                side((j + n - 1) % n, (j + n - 1) % n),
            ]);
        }
        offset += n;
    }
    out
}

// The last preview pass goes straight to the output buffer. Materialising
// four separate attribute vectors per quad would dwarf the source cage.
fn draw_surface(p: &mut Vec<P>, faces: &[Vec<Corner>], stride: usize, output: &mut [f64]) {
    let base = p.len();
    let edge_base = base + faces.len();
    let plan = connectivity(faces);
    refine_points(p, faces, &plan, &mut HashMap::new());
    let mut offset = 0;
    let mut center = vec![0.; stride - 3];
    for (i, f) in faces.iter().enumerate() {
        let n = f.len();
        for (j, x) in center.iter_mut().enumerate() {
            *x = f.iter().map(|v| v.1[j]).sum::<f64>() / n as f64;
        }
        for j in 0..n {
            let prev = (j + n - 1) % n;
            let next = (j + 1) % n;
            let a = &f[j];
            let points = [
                a.0,
                edge_base + plan.sides[offset + j],
                base + i,
                edge_base + plan.sides[offset + prev],
            ];
            let start = (offset + j) * 6 * stride;
            let rows = &mut output[start..start + 6 * stride];
            for (row, k) in rows.chunks_exact_mut(stride).zip([0, 1, 2, 0, 2, 3]) {
                row[..3].copy_from_slice(&p[points[k]]);
                match k {
                    0 => row[3..].copy_from_slice(&a.1),
                    2 => row[3..].copy_from_slice(&center),
                    _ => {
                        let b = &f[if k == 1 { next } else { prev }].1;
                        for (u, (x, y)) in row[3..].iter_mut().zip(a.1.iter().zip(b)) {
                            *u = (x + y) * 0.5;
                        }
                    }
                }
            }
        }
        offset += n;
    }
}
#[no_mangle]
pub unsafe extern "C" fn subdivide_cage(
    ptr: *mut f64,
    corners: usize,
    stride: usize,
    levels: usize,
) -> usize {
    if !(1..=3).contains(&levels)
        || !(3..=32).contains(&stride)
        || corners == 0
        || corners * 6 * 4usize.pow(levels as u32 - 1) > crate::capacity::FACES * 6
    {
        return 0;
    }
    let rows = std::slice::from_raw_parts(ptr, corners * (stride + 1));
    let mut p = vec![];
    let mut ids = HashMap::new();
    let mut faces = vec![];
    let mut left = 0;
    for row in rows.chunks_exact(stride + 1) {
        if left == 0 {
            left = row[0] as usize;
            if left < 3 || left > corners {
                return 0;
            }
            faces.push(vec![]);
        }
        let x: P = row[1..4].try_into().unwrap();
        let id = *ids
            .entry(x.map(|v| if v == 0. { 0 } else { v.to_bits() }))
            .or_insert_with(|| {
                p.push(x);
                p.len() - 1
            });
        faces.last_mut().unwrap().push((id, row[4..].to_vec()));
        left -= 1;
    }
    if left != 0 {
        return 0;
    }
    drop(ids);
    for _ in 1..levels {
        faces = refine_creased(&mut p, faces, stride, &mut HashMap::new());
    }
    let count = corners * 6 * 4usize.pow(levels as u32 - 1);
    let output = std::slice::from_raw_parts_mut(ptr, count * stride);
    draw_surface(&mut p, &faces, stride, output);
    count
}

// Nearest rest-space vertex, including deterministic tie breaking.
fn split(ids: &mut [usize], src: &[f64], axis: usize) {
    if ids.is_empty() {
        return;
    }
    let (a, _, b) = ids.select_nth_unstable_by(ids.len() / 2, |i, j| {
        src[i * 3 + axis].total_cmp(&src[j * 3 + axis])
    });
    split(a, src, (axis + 1) % 3);
    split(b, src, (axis + 1) % 3);
}
fn nearest(ids: &[usize], src: &[f64], q: &[f64], axis: usize, best: &mut (f64, usize)) {
    if ids.is_empty() {
        return;
    }
    let (a, r) = ids.split_at(ids.len() / 2);
    let (&i, b) = r.split_first().unwrap();
    let d = q[axis] - src[i * 3 + axis];
    let dist = (0..3).map(|j| (q[j] - src[i * 3 + j]).powi(2)).sum();
    if (dist, i) < *best {
        *best = (dist, i)
    }
    let (a, b) = if d < 0. { (a, b) } else { (b, a) };
    nearest(a, src, q, (axis + 1) % 3, best);
    if d * d <= best.0 {
        nearest(b, src, q, (axis + 1) % 3, best)
    }
}
#[no_mangle]
pub unsafe extern "C" fn weight_neighbors(ptr: *mut f64, n: usize, m: usize) {
    let (src, dst) = std::slice::from_raw_parts_mut(ptr, (n + m) * 3).split_at_mut(n * 3);
    let mut ids: Vec<_> = (0..n).collect();
    split(&mut ids, src, 0);
    for q in dst.chunks_exact_mut(3) {
        let mut best = (f64::INFINITY, 0);
        nearest(&ids, src, q, 0, &mut best);
        q[0] = best.1 as f64;
    }
}

#[cfg(target_arch = "wasm32")]
#[path = "subdivision_preview.rs"]
mod preview;

#[cfg(target_arch = "wasm32")]
#[path = "gpu_surface.rs"]
pub(crate) mod gpu_surface;
