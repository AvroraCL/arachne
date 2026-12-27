// Jacobi relaxation on UV vertices. A seam is two vertices even when XYZ agrees.
#[allow(dead_code)]
#[path = "texel_density.rs"]
mod texel_density;
use serde::{Deserialize, Serialize};
use std::{
    collections::BTreeMap,
    io::{Read, Write},
};
#[derive(Deserialize)]
struct Input {
    points: Vec<[f64; 2]>,
    positions: Vec<[f64; 3]>,
    matrix: Option<[f64; 16]>,
    corners: Vec<usize>,
    movable: Vec<usize>,
    pins: Vec<usize>,
    preview: Option<[u32; 2]>,
    #[serde(default)]
    adaptive: bool,
}
fn area(p: &[[f64; 2]], t: &[usize]) -> f64 {
    let [a, b, c] = [p[t[0]], p[t[1]], p[t[2]]];
    (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])
}
pub fn run(input: impl Read, output: impl Write) -> Result<(), Box<dyn std::error::Error>> {
    let Input {
        mut points,
        mut positions,
        matrix,
        corners,
        movable,
        pins,
        preview,
        adaptive,
    } = serde_json::from_reader(input)?;
    let n = points.len();
    if positions.len() != n
        || corners.len() % 3 != 0
        || corners.iter().chain(&movable).chain(&pins).any(|&i| i >= n)
    {
        return Err("UV 选区已改变".into());
    }
    // Inverse-length weights use the evaluated mesh's world metric. Omit
    // translation to avoid subtracting nearly equal, large world coordinates.
    if let Some(m) = matrix {
        for position in &mut positions {
            let [x, y, z] = *position;
            *position = std::array::from_fn(|i| m[i] * x + m[4 + i] * y + m[8 + i] * z);
            if !position.iter().all(|v| v.is_finite()) {
                return Err("UV 网格变换无效".into());
            }
        }
    }
    let mut edges = BTreeMap::new();
    let mut fixed = vec![true; n];
    for i in movable {
        fixed[i] = false
    }
    for i in pins {
        fixed[i] = true
    }
    for t in corners.chunks_exact(3) {
        for j in 0..3 {
            let (a, b) = (t[j], t[(j + 1) % 3]);
            let edge = (a.min(b), a.max(b));
            let (count, sides) = edges.entry(edge).or_insert((0u8, 0u8));
            *count = count.saturating_add(1);
            // Both faces of a folded or double-sided sheet can occupy the
            // same side of the UV edge. Such an edge is still a boundary.
            let signed = area(&points, &[edge.0, edge.1, t[(j + 2) % 3]]);
            if signed > 0. {
                *sides |= 1;
            } else if signed < 0. {
                *sides |= 2;
            }
        }
    }
    let mut neighbors = vec![Vec::new(); n];
    for ((a, b), (count, sides)) in edges {
        if count != 2 || sides != 3 {
            fixed[a] = true;
            fixed[b] = true;
        }
        let w = 1.
            / (0..3)
                .map(|k| (positions[a][k] - positions[b][k]).powi(2))
                .sum::<f64>()
                .sqrt()
                .max(1e-9);
        neighbors[a].push((b, w));
        neighbors[b].push((a, w));
    }
    let original = preview.map(|_| points.clone());
    let mut next = points.clone();
    for _ in 0..12 {
        for i in 0..n {
            if fixed[i] || neighbors[i].is_empty() {
                continue;
            }
            let sum = neighbors[i].iter().map(|v| v.1).sum::<f64>();
            for k in 0..2 {
                let target = neighbors[i]
                    .iter()
                    .map(|&(j, w)| points[j][k] * w)
                    .sum::<f64>()
                    / sum;
                next[i][k] = (points[i][k] + target) * 0.5;
            }
        }
        // Backtrack to avoid flips or collapsing small faces.
        let mut accepted = false;
        for _ in 0..10 {
            if corners.chunks_exact(3).all(|t| {
                let a = area(&points, t);
                a == 0. || area(&next, t) / a > 0.05
            }) {
                accepted = true;
                break;
            }
            for (p, q) in next.iter_mut().zip(&points) {
                for k in 0..2 {
                    p[k] = (p[k] + q[k]) * 0.5;
                }
            }
        }
        if !accepted {
            break;
        }
        std::mem::swap(&mut points, &mut next);
    }
    if let (Some(size), Some(original)) = (preview, original) {
        if !size.iter().all(|n| (1..=65536).contains(n)) {
            return Err("贴图尺寸无效".into());
        }
        drop(neighbors);
        let size = size.map(f64::from);
        let mut changes = measure(&positions, &corners, &original, &mut points, size);
        if adaptive && !changes.points.is_empty() {
            next.copy_from_slice(&original);
            adapt(&positions, &corners, &mut next, &points, size);
            changes.adaptive = Some(Box::new(measure(
                &positions, &corners, &original, &mut next, size,
            )));
        }
        return Ok(serde_json::to_writer(output, &changes)?);
    }
    Ok(serde_json::to_writer(output, &points)?)
}

#[derive(Serialize, Default)]
struct Stretch {
    sum: f64,
    peak: f64,
    severe: usize,
    invalid: usize,
}
impl Stretch {
    fn add(&mut self, xyz: [[f64; 3]; 3], uv: [[f64; 2]; 3], size: [f64; 2]) {
        let pixels = uv.map(|[u, v]| [u * size[0], v * size[1]]);
        let ratio = texel_density::stretch(xyz, pixels).map(|s| s.0);
        if let Some(r) = ratio.filter(|s| s.is_finite()) {
            self.sum += r;
            self.peak = self.peak.max(r);
            self.severe += ((r * 1000.).round() >= 1500.) as usize;
        } else {
            self.invalid += 1;
        }
    }
}

#[derive(Serialize, Default)]
struct Preview {
    points: Vec<(usize, f64, f64)>,
    faces: usize,
    before: Stretch,
    after: Stretch,
    #[serde(skip_serializing_if = "Option::is_none")]
    adaptive: Option<Box<Preview>>,
}

// Compare only incident triangles. Averaging over the entire texture set
// hides local changes, especially when moving a single interior vertex.
fn measure(
    positions: &[[f64; 3]],
    corners: &[usize],
    original: &[[f64; 2]],
    relaxed: &mut [[f64; 2]],
    size: [f64; 2],
) -> Preview {
    let mut out = Preview::default();
    for (i, (old, new)) in original.iter().zip(relaxed.iter_mut()).enumerate() {
        // Match the edit threshold and glTF float32 write path.
        if (old[0] - new[0]).abs() + (old[1] - new[1]).abs() <= 1e-7 {
            *new = *old;
        } else {
            *new = new.map(|x| x as f32 as f64);
        }
        if old != new {
            out.points.push((i, new[0], new[1]));
        }
    }
    for tri in corners.chunks_exact(3) {
        let ids = [tri[0], tri[1], tri[2]];
        if ids.iter().all(|&i| original[i] == relaxed[i]) {
            continue;
        }
        let xyz = ids.map(|i| positions[i]);
        out.faces += 1;
        out.before.add(xyz, ids.map(|i| original[i]), size);
        out.after.add(xyz, ids.map(|i| relaxed[i]), size);
    }
    out
}

// Reuse the Jacobi directions. Each corner is visited a bounded number of
// times, including on highly connected meshes. Score candidates against the
// latest accepted neighbors, so improvements cannot cancel in the final mesh.
fn adapt(
    positions: &[[f64; 3]],
    corners: &[usize],
    current: &mut [[f64; 2]],
    targets: &[[f64; 2]],
    size: [f64; 2],
) {
    let mut incident = vec![Vec::new(); current.len()];
    for tri in corners.chunks_exact(3) {
        for &id in tri {
            if current[id] != targets[id] {
                incident[id].push(tri);
            }
        }
    }
    // Edits can rebalance distortion within one patch, but cannot borrow
    // a higher peak from a disconnected island or a distant selection.
    let mut caps = vec![0.; current.len()];
    let mut patch = Vec::new();
    for (first, fan) in incident.iter().enumerate() {
        if fan.is_empty() || caps[first] != 0. {
            continue;
        }
        patch.clear();
        patch.push(first);
        caps[first] = 1.;
        let mut peak = Stretch::default();
        let mut j = 0;
        while j < patch.len() {
            let v = patch[j];
            j += 1;
            for tri in &incident[v] {
                let ids = [tri[0], tri[1], tri[2]];
                for i in ids {
                    if !incident[i].is_empty() && caps[i] == 0. {
                        patch.push(i);
                        caps[i] = 1.;
                    }
                }
                peak.add(ids.map(|i| positions[i]), ids.map(|i| current[i]), size);
            }
        }
        for &i in &patch {
            caps[i] = peak.peak.max(1.);
        }
    }
    for (id, triangles) in incident.into_iter().enumerate() {
        if triangles.is_empty() {
            continue;
        }
        let origin = current[id];
        let score = |p: [f64; 2]| -> Option<Stretch> {
            let mut stats = Stretch::default();
            for tri in &triangles {
                let ids = [tri[0], tri[1], tri[2]];
                let points = ids.map(|i| if i == id { p } else { current[i] });
                let signed = area(current, tri);
                if signed == 0. || area(&points, &[0, 1, 2]) / signed <= 0.05 {
                    return None;
                }
                stats.add(ids.map(|i| positions[i]), points, size);
            }
            (stats.invalid == 0).then_some(stats)
        };
        let Some(initial) = score(origin) else {
            continue;
        };
        let choose = |goal: [f64; 2]| {
            let (mut best, mut chosen) = (initial.sum, origin);
            for step in [1., 0.5, 0.25, 0.125, 0.0625] {
                let p = std::array::from_fn(|k| {
                    (origin[k] + step * (goal[k] - origin[k])) as f32 as f64
                });
                if (p[0] - origin[0]).abs() + (p[1] - origin[1]).abs() <= 1e-7 {
                    break;
                }
                if let Some(stats) = score(p) {
                    if stats.severe <= initial.severe
                        && stats.peak <= caps[id]
                        && stats.sum < best - 1e-9
                    {
                        best = stats.sum;
                        chosen = p;
                    }
                }
            }
            chosen
        };
        let mut chosen = choose(targets[id]);
        if chosen == origin && initial.severe > 0 {
            if let Some(goal) = descent_goal(id, &triangles, current, size, score) {
                chosen = choose(goal);
            }
        }
        current[id] = chosen;
    }
}

// A weighted neighbor average may point uphill even for all step lengths.
// Probe the same distortion measure in pixel space. Half the minimum
// altitude bounds this second search inside the fan, including narrow UVs.
fn descent_goal(
    id: usize,
    triangles: &[&[usize]],
    uv: &[[f64; 2]],
    size: [f64; 2],
    score: impl Fn([f64; 2]) -> Option<Stretch>,
) -> Option<[f64; 2]> {
    let mut radius = f64::INFINITY;
    for tri in triangles {
        let index = tri.iter().position(|&i| i == id)?;
        let a = uv[tri[(index + 1) % 3]];
        let b = uv[tri[(index + 2) % 3]];
        let edge = ((a[0] - b[0]) * size[0]).hypot((a[1] - b[1]) * size[1]);
        radius = radius.min(0.5 * area(uv, tri).abs() * size[0] * size[1] / edge);
    }
    if !radius.is_finite() || radius <= 0. {
        return None;
    }
    let change = |axis: usize| -> Option<f64> {
        let mut plus = uv[id];
        let mut minus = uv[id];
        plus[axis] += radius * 1e-4 / size[axis];
        minus[axis] -= radius * 1e-4 / size[axis];
        Some(score(minus)?.sum - score(plus)?.sum)
    };
    let direction = [change(0)?, change(1)?];
    let length = direction[0].hypot(direction[1]);
    if length <= 1e-12 || !length.is_finite() {
        return None;
    }
    Some(std::array::from_fn(|k| {
        uv[id][k] + radius * (direction[k] / length) / size[k]
    }))
}
