// Catmull-Clark on a welded cage. Face-varying attributes stay on their
// respective side of a seam. Triangulation is deferred to the final pass.
use std::collections::HashMap;
type P = [f64; 3];
type Corner = (usize, Vec<f64>);
fn add(a: P, b: P) -> P {
    std::array::from_fn(|i| a[i] + b[i])
}
fn scale(a: P, k: f64) -> P {
    a.map(|v| v * k)
}
fn pair(a: usize, b: usize) -> (usize, usize) {
    (a.min(b), a.max(b))
}
fn mid(a: &[f64], b: &[f64]) -> Vec<f64> {
    a.iter().zip(b).map(|(x, y)| (x + y) * 0.5).collect()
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
fn refine(p: &mut Vec<P>, faces: Vec<Vec<Corner>>, stride: usize) -> Vec<Vec<Corner>> {
    refine_creased(p, faces, stride, &mut HashMap::new())
}
pub(crate) fn refine_creased(
    p: &mut Vec<P>,
    faces: Vec<Vec<Corner>>,
    stride: usize,
    creases: &mut HashMap<(usize, usize), f64>,
) -> Vec<Vec<Corner>> {
    let old = std::mem::take(creases);
    let base = p.len();
    let mut fans: Vec<Fan> = (0..base).map(|_| Fan::default()).collect();
    let mut edges = HashMap::new();
    let mut keys = Vec::new();
    for f in &faces {
        let c = scale(
            f.iter().fold([0.; 3], |a, x| add(a, p[x.0])),
            1. / f.len() as f64,
        );
        p.push(c);
        for (j, &(a, _)) in f.iter().enumerate() {
            let b = f[(j + 1) % f.len()].0;
            fans[a].faces = add(fans[a].faces, c);
            fans[a].count += 1;
            let k = pair(a, b);
            let e = edges.entry(k).or_insert_with(|| {
                keys.push(k);
                (0, 0, [0.; 3])
            });
            e.1 += 1;
            e.2 = add(e.2, c);
        }
    }
    // Insertion order keeps floating point sums reproducible.
    for (a, b) in keys {
        let e = edges.get_mut(&(a, b)).unwrap();
        e.0 = p.len();
        let m = scale(add(p[a], p[b]), 0.5);
        let w = old.get(&(a, b)).copied().unwrap_or_default();
        if w > 0. {
            creases.insert(pair(a, e.0), w);
            creases.insert(pair(b, e.0), w);
        }
        p.push(if e.1 == 2 {
            add(
                scale(add(add(p[a], p[b]), e.2), 0.25 * (1. - w)),
                scale(m, w),
            )
        } else {
            m
        });
        for (x, y) in [(a, b), (b, a)] {
            let v = &mut fans[x];
            if !old.is_empty() && (w > 0. || e.1 == 1) {
                v.sharp.push((y, if e.1 == 1 { 1. } else { w }));
            }
            v.mids = add(v.mids, m);
            v.edges += 1;
            if e.1 == 1 {
                v.rim = add(v.rim, p[y]);
                v.border += 1;
            }
            if e.1 > 2 {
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
    let mut out = Vec::new();
    for (i, f) in faces.into_iter().enumerate() {
        let n = f.len();
        let c: Vec<_> = (0..stride - 3)
            .map(|j| f.iter().map(|v| v.1[j]).sum::<f64>() / n as f64)
            .collect();
        for j in 0..n {
            let (a, ref va) = f[j];
            let side = |k: usize| (edges[&pair(a, f[k].0)].0, mid(va, &f[k].1));
            out.push(vec![
                f[j].clone(),
                side((j + 1) % n),
                (base + i, c.clone()),
                side((j + n - 1) % n),
            ]);
        }
    }
    out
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
    for _ in 0..levels {
        faces = refine(&mut p, faces, stride);
    }
    let output = std::slice::from_raw_parts_mut(ptr, faces.len() * 6 * stride);
    for (dst, f) in output.chunks_exact_mut(stride * 6).zip(&faces) {
        for (row, k) in dst.chunks_exact_mut(stride).zip([0, 1, 2, 0, 2, 3]) {
            row[..3].copy_from_slice(&p[f[k].0]);
            row[3..].copy_from_slice(&f[k].1);
        }
    }
    faces.len() * 6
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
