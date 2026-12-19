// A local, regularized fit on pairs of texels interior to the two faces.
// Keep untouched pixels as constraints. Never write a gutter, another
// island, shared texel or a known lettering region.
mod flat;
use super::{delta, filter::Filtered, Frame, Line, Rgb};
use serde_json::{json, Value};
use std::collections::BTreeMap;
type Face = [[f64; 2]; 3];

// The atlas addresses cell centers (i + 0.5) / n, while the decal sampler
// interpolates between endpoint texels i / (n - 1). Match their centers
// exactly for this layer only, including on islands far from the UV center.
fn texel_scale(n: usize) -> f64 {
    (n - 1) as f64 / n as f64
}

fn inside(tri: Face, p: [f64; 2]) -> bool {
    let cross = [0, 1, 2].map(|i| {
        let [x, y] = tri[i];
        let [u, v] = tri[(i + 1) % 3];
        (u - x) * (p[1] - y) - (v - y) * (p[0] - x)
    });
    cross.iter().all(|&d| d > 0.) || cross.iter().all(|&d| d < 0.)
}

fn point(i: usize, n: usize) -> [f64; 2] {
    [(i % n) as f64, (i / n) as f64].map(|a| (a + 0.5) / n as f64)
}
fn protected(i: usize, n: usize, labels: &[([f64; 4], Value)]) -> bool {
    let [x, y] = point(i, n);
    let d = 2. / n as f64;
    labels
        .iter()
        .any(|&([l, t, r, b], _)| x >= l - d && x <= r + d && y >= t - d && y <= b + d)
}
fn owners(n: usize, faces: &[usize], uv: &[Face], candidates: &mut BTreeMap<usize, u8>) {
    // Use a sorted sparse range instead of a full atlas of face IDs.
    for &face in faces {
        let corners = uv[face].map(|[u, v]| [u, 1. - v]);
        let ys = corners.map(|[_, y]| (y * n as f64).clamp(0., n as f64) as usize);
        let lo = *ys.iter().min().unwrap() * n;
        let hi = (*ys.iter().max().unwrap() + 1) * n;
        for (&i, owners) in candidates.range_mut(lo..hi) {
            if inside(corners, point(i, n)) {
                *owners = owners.saturating_add(1);
            }
        }
    }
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

// A low-density texel can face several high-density samples. If both
// flanking texels and the entire opposite run already agree, keep that
// surface intact instead of spreading a single outlier across both islands.
fn isolated(
    f: &Frame,
    pairs: &[[usize; 2]],
    mut values: BTreeMap<usize, Rgb>,
    same_face: impl Fn(usize, usize) -> bool,
) -> BTreeMap<usize, Rgb> {
    let mut links: BTreeMap<usize, Vec<usize>> = BTreeMap::new();
    for &[a, b] in pairs {
        links.entry(a).or_default().push(b);
        links.entry(b).or_default().push(a);
    }
    for (&center, opposite) in &links {
        if opposite.len() < 3 || opposite.iter().any(|i| links[i].len() != 1) {
            continue;
        }
        let first = f.color(opposite[0]);
        if opposite.iter().any(|&i| delta(f.color(i), first) > 2) {
            continue;
        }
        let x = center % f.n;
        let y = center / f.n;
        let flanked = |d| {
            [center - d, center + d]
                .iter()
                .all(|&p| same_face(center, p) && delta(first, f.color(p)) <= 2)
        };
        if !(x > 0 && x + 1 < f.n && flanked(1) || y > 0 && y + 1 < f.n && flanked(f.n)) {
            continue;
        }
        for i in opposite {
            values.remove(i);
        }
        values.insert(center, first);
    }
    values
}

pub(super) fn suggest(
    low: &mut Frame,
    high: Option<&mut Frame>,
    row: &mut Value,
    labels: &[([f64; 4], Value)],
    faces: &[usize],
    uv: &[Face],
) -> Option<Value> {
    match high {
        Some(high) => flat::propose(low, high, row, labels, faces, uv),
        None => fit(low, row, labels, faces, uv),
    }
}

fn fit(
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
    let point = |i: usize| point(i, n);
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
            if protected(i, n, labels) {
                return None;
            }
            candidates.insert(i, 0u8);
        }
        pairs.push(pair);
    }
    if pairs.len() < 3 {
        return None;
    }
    owners(n, faces, uv, &mut candidates);
    pairs.retain(|pair| pair.iter().all(|p| candidates[p] == 1));
    if pairs.len() < 3 {
        return None;
    }
    let values = isolated(f, &pairs, solve(f, &pairs), |center, p| {
        tri.iter()
            .any(|&face| inside(face, point(center)) && inside(face, point(p)))
    });
    let before = Filtered::inspect(f, edges);
    // Recheck the complete segment. A shared texel may improve a selected
    // pair but make a previously quiet neighbour worse.
    let measure = |frame: &Frame| {
        let mut peak = 0;
        let mut error = 0u32;
        // Probe between the original sample centers as well.
        let count = count * 5;
        for k in 0..count {
            let [a, b] =
                lines.map(|line| frame.color(frame.sample(line, (k as f64 + 0.5) / count as f64)));
            let d = delta(a, b);
            peak = peak.max(d);
            error += u32::from(d).pow(2);
        }
        (peak, error)
    };
    let (peak, error) = measure(f);
    let mut saved = vec![];
    let mut patch = vec![];
    for (i, color) in values {
        saved.push((i, f.color(i)));
        f.bytes[i * f.stride..i * f.stride + 3].copy_from_slice(&color);
        patch.push((i, color));
    }
    let after = Filtered::inspect(f, edges);
    let (new_peak, new_error) = measure(f);
    for (i, color) in saved {
        f.bytes[i * f.stride..i * f.stride + 3].copy_from_slice(&color);
    }
    if new_peak > peak
        || new_error >= error
        || after.mean > before.mean + 0.05
        || after.peak > before.peak + 0.25
    {
        return None;
    }
    Some(json!({"side":n,"scale":texel_scale(n),"pixels":patch}))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn correction_lands_on_texel_centers_across_the_atlas() {
        use crate::material_surface::DecalMap;
        for n in [512, 2048, 4096, 8192] {
            let map = DecalMap::prepare([0.5; 2], [1.; 2], texel_scale(n), 0., n, [n; 2], true);
            for i in 0..n {
                let uv = (i as f64 + 0.5) / n as f64;
                let [u, v] = map.at([uv, 1. - uv]).unwrap();
                assert!((u * (n - 1) as f64 - i as f64).abs() < 1e-9);
                assert!((v * (n - 1) as f64 - (n - 1 - i) as f64).abs() < 1e-9);
            }
        }
    }
    #[test]
    fn isolated_outlier_does_not_tint_an_already_uniform_opposite_run() {
        let mut f = Frame {
            stride: 3,
            n: 4,
            bytes: vec![230; 48],
        };
        f.bytes[15..18].fill(150);
        let pairs = [[5, 8], [5, 9], [5, 10]];
        let correct = |f: &Frame| isolated(f, &pairs, solve(f, &pairs), |_, _| true);
        assert_eq!(
            isolated(&f, &pairs, solve(&f, &pairs), |_, _| false),
            solve(&f, &pairs)
        );
        assert_eq!(correct(&f), BTreeMap::from([(5, [230; 3])]));
        f.bytes[30..33].fill(180);
        assert_eq!(correct(&f), solve(&f, &pairs));
    }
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
