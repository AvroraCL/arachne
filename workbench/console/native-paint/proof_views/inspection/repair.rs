// A local, regularized fit on pairs of texels interior to the two faces.
// Keep untouched pixels as constraints. Never write a gutter, another
// island, shared texel or a known lettering region.
use super::{delta, filter::Filtered, Frame, Line, Rgb};
use serde_json::{json, Value};
use std::collections::BTreeMap;
type Face = [[f64; 2]; 3];

fn inside(tri: Face, p: [f64; 2]) -> bool {
    let cross = [0, 1, 2].map(|i| {
        let [x, y] = tri[i];
        let [u, v] = tri[(i + 1) % 3];
        (u - x) * (p[1] - y) - (v - y) * (p[0] - x)
    });
    cross.iter().all(|&d| d > 0.) || cross.iter().all(|&d| d < 0.)
}

fn solve(f: &Frame, pairs: &[[usize; 2]]) -> BTreeMap<usize, Rgb> {
    // Jacobi iterations for sum |a-b|² + lambda * |x-original|².
    // Multiple matches on one side share the same unknown.
    let mut values = BTreeMap::new();
    for _ in 0..12 {
        let mut sums = BTreeMap::new();
        for &[a, b] in pairs {
            for (i, j) in [(a, b), (b, a)] {
                let value = values.get(&j).copied().unwrap_or_else(|| f.color(j));
                let (sum, n) = sums.entry(i).or_insert((f.color(i).map(u32::from), 1u32));
                for c in 0..3 {
                    sum[c] += 4 * value[c] as u32;
                }
                *n += 4;
            }
        }
        for (i, (sum, n)) in sums {
            let prior = values.get(&i).copied().unwrap_or_else(|| f.color(i));
            values.insert(
                i,
                std::array::from_fn(|c| ((prior[c] as u32 * n + sum[c] + n) / (2 * n)) as u8),
            );
        }
    }
    values
}

pub(super) fn propose(
    f: &mut Frame,
    row: &Value,
    labels: &[([f64; 4], Value)],
    faces: &[usize],
    uv: &[Face],
) -> Option<Value> {
    let tri: [Face; 2] = serde_json::from_value(row["uvFaces"].clone()).ok()?;
    let lines: [Line; 2] = serde_json::from_value(row["samples"].clone()).ok()?;
    let edges: [Line; 2] = serde_json::from_value(row["edges"].clone()).ok()?;
    let n = f.n;
    let count = f.steps(lines[0], lines[1]);
    let point = |i: usize| [(i % n) as f64, (i / n) as f64].map(|a| (a + 0.5) / n as f64);
    let mut pairs = Vec::new();
    let mut candidates = BTreeMap::new();
    for k in 0..count {
        let pair = lines.map(|line| f.sample(line, (k as f64 + 0.5) / count as f64));
        if delta(f.color(pair[0]), f.color(pair[1])) <= 24 || pairs.last() == Some(&pair) {
            continue;
        }
        if !(0..2).all(|i| inside(tri[i], point(pair[i]))) {
            continue;
        }
        for i in pair {
            let [x, y] = point(i);
            let d = 2. / n as f64;
            if labels
                .iter()
                .any(|&([l, t, r, b], _)| x >= l - d && x <= r + d && y >= t - d && y <= b + d)
            {
                return None;
            }
            candidates.insert(i, 0u8);
        }
        pairs.push(pair);
    }
    if pairs.len() < 3 {
        return None;
    }
    // Use a sorted sparse range instead of a full atlas of face IDs.
    for &face in faces {
        let corners = uv[face].map(|[u, v]| [u, 1. - v]);
        let ys = corners.map(|[_, y]| (y * n as f64).clamp(0., n as f64) as usize);
        let lo = *ys.iter().min()? * n;
        let hi = (*ys.iter().max()? + 1) * n;
        for (&i, owners) in candidates.range_mut(lo..hi) {
            if inside(corners, point(i)) {
                *owners = owners.saturating_add(1);
            }
        }
    }
    pairs.retain(|pair| pair.iter().all(|p| candidates[p] == 1));
    if pairs.len() < 3 {
        return None;
    }
    let values = solve(f, &pairs);
    let before = Filtered::inspect(f, edges);
    let peak = |f: &Frame| {
        pairs
            .iter()
            .map(|&[x, y]| delta(f.color(x), f.color(y)))
            .max()
            .unwrap_or(0)
    };
    let raw = peak(f);
    let mut saved = vec![];
    let mut patch = vec![];
    for (i, color) in values {
        saved.push((i, f.color(i)));
        f.bytes[i * f.stride..i * f.stride + 3].copy_from_slice(&color);
        patch.push((i, color));
    }
    let after = Filtered::inspect(f, edges);
    let predicted = peak(f);
    for (i, color) in saved {
        f.bytes[i * f.stride..i * f.stride + 3].copy_from_slice(&color);
    }
    if predicted >= raw || after.mean > before.mean + 1.0 || after.peak > before.peak + 3.0 {
        return None;
    }
    Some(json!({"side":n,"pixels":patch}))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn shared_texel_fit_reduces_discontinuity_without_touching_input() {
        let f = Frame {
            stride: 3,
            n: 2,
            bytes: vec![0, 0, 0, 200, 200, 200, 210, 210, 210, 255, 255, 255],
        };
        let out = solve(&f, &[[0, 1], [0, 2]]);
        assert!(delta(out[&0], out[&2]) < 40);
        assert!(!out.contains_key(&3));
        assert_eq!(f.color(0), [0; 3]);
    }
}
