//! Read-only topology diagnostics and geometry plans. All IDs refer to the
//! supplied cage. The host owns corner attributes, history and material slots.
use serde::Deserialize;
use serde_json::{json, Value};
use std::collections::{BTreeMap, BTreeSet};

type P = [f64; 3];
type Tri = [usize; 3];
fn sub(a: P, b: P) -> P {
    std::array::from_fn(|i| a[i] - b[i])
}
fn dot(a: P, b: P) -> f64 {
    (0..3).map(|i| a[i] * b[i]).sum()
}
fn normal(p: &[P], [a, b, c]: Tri) -> P {
    let (x, y) = (sub(p[b], p[a]), sub(p[c], p[a]));
    [
        x[1] * y[2] - x[2] * y[1],
        x[2] * y[0] - x[0] * y[2],
        x[0] * y[1] - x[1] * y[0],
    ]
}
fn edges([a, b, c]: Tri) -> [(usize, usize); 3] {
    [(a, b), (b, c), (c, a)]
}
fn key(a: usize, b: usize) -> (usize, usize) {
    (a.min(b), a.max(b))
}

#[derive(Deserialize)]
struct Input {
    mode: String,
    points: Vec<P>,
    #[serde(default)]
    triangles: Vec<Tri>,
    #[serde(default)]
    polygons: Vec<usize>,
    #[serde(default)]
    locked: Vec<usize>,
    #[serde(default)]
    slots: Vec<usize>,
    #[serde(default)]
    ratio: f64,
    #[serde(default)]
    curvature: f64,
    #[serde(default)]
    target: usize,
    #[serde(default)]
    quads: Vec<[usize; 4]>,
    #[serde(default)]
    axis: usize,
    #[serde(default)]
    angle: f64,
    #[serde(default)]
    legacy_bend: bool,
}
fn inspect(p: &[P], t: &[Tri], polygons: &[usize], detail: bool) -> Value {
    if !polygons.is_empty() && polygons.len() != t.len() {
        return json!({"error":"多边形与三角面数量不匹配"});
    }
    let mut pos = BTreeMap::new();
    let ids: Vec<_> = p
        .iter()
        .enumerate()
        .map(|(i, v)| {
            *pos.entry(v.map(|c| if c == 0. { 0 } else { c.to_bits() }))
                .or_insert(i)
        })
        .collect();
    let mut used = vec![false; p.len()];
    let mut faces = BTreeMap::new();
    let mut sides = Vec::with_capacity(t.len() * 3);
    let mut duplicates = Vec::new();
    let mut degenerate = Vec::new();
    for (row, &tri) in t.iter().enumerate() {
        for i in tri {
            used[i] = true;
        }
        let f = tri.map(|i| ids[i]);
        let n = normal(p, f);
        if dot(n, n) < 1e-26 {
            degenerate.push(row);
            continue;
        }
        let mut sorted = f;
        sorted.sort_unstable();
        let first = *faces.entry(sorted).or_insert(row);
        if first != row {
            duplicates.push([first, row]);
        }
        let polygon = polygons.get(row).copied().unwrap_or(row);
        for i in 0..3 {
            sides.push((key(f[i], f[(i + 1) % 3]), polygon, row, i));
        }
    }
    let (mut boundary, mut nonmanifold, mut winding) = (Vec::new(), Vec::new(), Vec::new());
    // Group coincident sides by authored polygon before testing incidence.
    // An internal triangulation diagonal cannot be selected in edit mode,
    // even if another material happens to have a real edge at that position.
    sides.sort_unstable();
    for incident in sides.chunk_by(|a, b| a.0 == b.0) {
        let mut counts = [0usize; 2];
        let mut edge = None;
        for polygon in incident.chunk_by(|a, b| a.1 == b.1) {
            let &[(_, _, row, i)] = polygon else { continue };
            let (a, b) = (t[row][i], t[row][(i + 1) % 3]);
            counts[usize::from(ids[a] > ids[b])] += 1;
            edge.get_or_insert([a, b]);
        }
        let Some(edge) = edge else { continue };
        let [a, b] = counts;
        match a + b {
            1 => boundary.push(edge),
            2 if a != b => winding.push(edge),
            2 => {}
            _ => nonmanifold.push(edge),
        }
    }
    let isolated: Vec<_> = used
        .iter()
        .enumerate()
        .filter_map(|(i, &u)| (!u).then_some(i))
        .collect();
    let mut out = json!({"triangles":t.len(),"duplicate":duplicates.len(),"degenerate":degenerate.len(),"nonManifold":nonmanifold.len(),
      "winding":winding.len(),"boundary":boundary.len(),"isolated":isolated.len()});
    if detail {
        out["elements"] = json!({"duplicate":duplicates,"degenerate":degenerate,"nonManifold":nonmanifold,"winding":winding,"boundary":boundary,"isolated":isolated});
    }
    out
}

// Independent one-ring collapses. Keep one original endpoint, so retained
// vertices have exact source UVs, colors and skin weights. Never cross seams.
fn simplify(p: &[P], input: &Input) -> Value {
    let mut tris = input.triangles.clone();
    let target = ((tris.len() as f64 * input.ratio).ceil() as usize).max(1);
    let mut parent: Vec<_> = (0..p.len()).collect();
    let mut fixed: BTreeSet<_> = input.locked.iter().copied().collect();
    // Material interfaces stay fixed even when optional feature protection
    // is disabled. The remaining faces can still simplify on either side.
    if !input.slots.is_empty() {
        if input.slots.len() != tris.len() {
            return json!({"error":"三角面与材质分区数量不一致"});
        }
        let mut owner = vec![None; p.len()];
        for (face, &slot) in tris.iter().zip(&input.slots) {
            for &v in face {
                if *owner[v].get_or_insert(slot) != slot {
                    fixed.insert(v);
                }
            }
        }
    }
    while tris.len() >= target + 2 {
        let mut around = vec![Vec::new(); p.len()];
        let mut adj = vec![BTreeSet::new(); p.len()];
        let mut counts = BTreeMap::new();
        for (i, &f) in tris.iter().enumerate() {
            for (a, b) in edges(f) {
                around[a].push(i);
                adj[a].insert(b);
                adj[b].insert(a);
                *counts.entry(key(a, b)).or_insert(0usize) += 1;
            }
        }
        let mut busy = fixed.clone();
        for (&(a, b), &n) in &counts {
            if n != 2 {
                busy.insert(a);
                busy.insert(b);
            }
        }
        let mut bend = vec![0f64; p.len()];
        if input.curvature > 0. {
            for (i, rows) in around.iter().enumerate() {
                let mut sum = [0.; 3];
                for &f in rows {
                    let n = normal(p, tris[f]);
                    let d = dot(n, n).sqrt().max(1e-20);
                    for j in 0..3 {
                        sum[j] += n[j] / d;
                    }
                }
                bend[i] = 1. - dot(sum, sum).sqrt() / rows.len().max(1) as f64;
            }
        }
        let mut order: Vec<_> = counts
            .keys()
            .map(|&(a, b)| {
                let v = sub(p[a], p[b]);
                (
                    dot(v, v) * (1. + input.curvature * (bend[a] + bend[b])),
                    a,
                    b,
                )
            })
            .collect();
        order.sort_by(|a, b| a.0.total_cmp(&b.0));
        let mut count = 0;
        for (_, a, b) in order {
            if tris.len() - count < target + 2 {
                break;
            }
            if busy.contains(&a) || busy.contains(&b) || adj[a].intersection(&adj[b]).count() != 2 {
                continue;
            }
            let mut seen = BTreeSet::new();
            let mut lost = 0;
            let mut valid = true;
            for &i in around[a].iter().chain(&around[b]) {
                let f = tris[i];
                if f.contains(&a) && f.contains(&b) {
                    lost += 1;
                    continue;
                }
                let g = f.map(|v| if v == b { a } else { v });
                let mut k = g;
                k.sort_unstable();
                let (x, y) = (normal(p, f), normal(p, g));
                if !seen.insert(k)
                    || dot(y, y) < 1e-26
                    || dot(x, y) <= 0.1 * (dot(x, x) * dot(y, y)).sqrt()
                {
                    valid = false;
                    break;
                }
            }
            if !valid || lost != 4 {
                continue;
            }
            parent[b] = a;
            busy.extend(&adj[a]);
            busy.extend(&adj[b]);
            count += 2;
        }
        if count == 0 {
            break;
        }
        for f in &mut tris {
            *f = f.map(|i| parent[i]);
        }
        tris.retain(|f| f[0] != f[1] && f[1] != f[2] && f[0] != f[2]);
    }
    for v in 0..parent.len() {
        while parent[v] != parent[parent[v]] {
            parent[v] = parent[parent[v]];
        }
    }
    json!({"parent":parent,"faces":tris.len()})
}
pub(super) fn process(bytes: &[u8]) -> Value {
    let Ok(input) = serde_json::from_slice::<Input>(bytes) else {
        return json!({"error":"网格参数无效"});
    };
    let (p, t) = (&input.points, &input.triangles);
    if p.is_empty() || t.iter().flatten().any(|&i| i >= p.len()) {
        return json!({"error":"网格索引越界"});
    }
    match input.mode.as_str() {
        "strips"
            if input.quads.iter().flatten().all(|&i| i < p.len())
                && input.target <= u32::MAX as usize =>
        {
            strips(&input)
        }
        "inspect" | "inspectDetails" => {
            inspect(p, t, &input.polygons, input.mode == "inspectDetails")
        }
        "simplify" if input.ratio > 0. && input.ratio <= 1. => simplify(p, &input),
        "normals" => {
            let mut sums = vec![[0.; 3]; p.len()];
            for &tri in t {
                let n = normal(p, tri);
                for i in tri {
                    for (x, y) in sums[i].iter_mut().zip(n) {
                        *x += y;
                    }
                }
            }
            for v in &mut sums {
                let l = dot(*v, *v).sqrt();
                if l < 1e-13 {
                    return json!({"error":"选区包含退化或相互抵消的法线"});
                }
                for x in v {
                    *x /= l;
                }
            }
            json!(sums)
        }
        "bend" if input.axis < 3 && input.angle.abs() <= 360. => {
            let a = input.axis;
            let b = (a + 1) % 3;
            let (lo, hi) = p
                .iter()
                .map(|q| q[a])
                .fold((f64::INFINITY, f64::NEG_INFINITY), |(l, h), v| {
                    (l.min(v), h.max(v))
                });
            if hi - lo < 1e-12 {
                return json!({"error":"变形轴上没有跨度"});
            }
            if input.angle.abs() < 1e-7 {
                return json!(p);
            }
            let r = (hi - lo) / input.angle.to_radians();
            let m = (hi + lo) * 0.5;
            let points: Vec<_> = p
                .iter()
                .map(|&q| {
                    let mut v = q;
                    let (s, c) = ((q[a] - m) / r).sin_cos();
                    v[a] = m + (r - q[b]) * s;
                    // A shallow bend can have a radius so large that subtracting
                    // two radii erases the input profile. Recover 1-cos(theta)
                    // from sin(theta) without cancellation near zero.
                    v[b] = if !input.legacy_bend && c > 0.5 {
                        q[b] + (r - q[b]) * (s * s / (1. + c))
                    } else {
                        r - (r - q[b]) * c
                    };
                    v
                })
                .collect();
            json!(points)
        }
        _ => json!({"error":"建模参数超出范围"}),
    }
}

// Grow along whole quad strips so refinement never leaves a T-junction.
// A second perpendicular cut costs twice as many new faces as the first.
fn strips(input: &Input) -> Value {
    let mut links = BTreeMap::<_, Vec<_>>::new();
    let mut normals = vec![];
    for (i, &q) in input.quads.iter().enumerate() {
        let [a, b, c, _] = q;
        let mut n = normal(&input.points, [a, b, c]);
        let len = dot(n, n).sqrt().max(1e-20);
        for v in &mut n {
            *v /= len
        }
        normals.push(n);
        for j in 0..4 {
            links
                .entry(key(q[j], q[(j + 1) % 4]))
                .or_default()
                .push(2 * i + j % 2);
        }
    }
    let mut score = vec![0.; input.quads.len() * 2];
    let mut graph = vec![Vec::new(); score.len()];
    for ((a, b), rows) in links {
        let v = sub(input.points[a], input.points[b]);
        let crease = if rows.len() == 2 {
            1. - dot(normals[rows[0] / 2], normals[rows[1] / 2]).clamp(-1., 1.)
        } else {
            0.
        };
        for &i in &rows {
            score[i] += dot(v, v).sqrt();
            score[i ^ 1] += dot(v, v).sqrt() * input.curvature * crease;
            if rows.len() == 2 {
                graph[i].push(rows[0] + rows[1] - i);
            }
        }
    }
    let mut seen = vec![false; score.len()];
    let mut strips = Vec::new();
    for i in 0..score.len() {
        if seen[i] {
            continue;
        }
        let mut strip = vec![i];
        seen[i] = true;
        let mut k = 0;
        while k < strip.len() {
            for &j in &graph[strip[k]] {
                if !seen[j] {
                    seen[j] = true;
                    strip.push(j);
                }
            }
            k += 1;
        }
        let priority = strip.iter().map(|&j| score[j]).sum::<f64>() / strip.len() as f64;
        strips.push((priority, strip));
    }
    strips.sort_by(|a, b| b.0.total_cmp(&a.0));
    let mut masks = vec![0u8; input.quads.len()];
    let mut count = masks.len();
    for (_, strip) in strips {
        if count >= input.target {
            break;
        }
        let mut cost = 0;
        for &j in &strip {
            cost += if masks[j / 2] == 0 { 1 } else { 2 };
            masks[j / 2] |= 1 << (j % 2);
        }
        if cost >= 2 * (input.target - count) {
            for &j in &strip {
                masks[j / 2] &= !(1 << (j % 2));
            }
        } else {
            count += cost;
        }
    }
    json!({"masks":masks,"count":count})
}
