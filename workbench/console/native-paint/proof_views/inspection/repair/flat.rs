// Corrections are expressed on the native grid. A pixel sampled at 2K
// sees the four adjacent 4K texels, not just the closest one.
use super::{delta, inside, owners, point, protected, Face, Filtered, Frame, Line, Rgb};
use std::collections::{BTreeMap, BTreeSet};

type Cells = BTreeMap<usize, usize>; // texel -> side of the seam

// Enumerate the intervals between grid crossings on either trace. Fixed
// steps can miss a texel near a corner or bias votes toward the denser island.
fn trace(f: &Frame, lines: [Line; 2]) -> Vec<[usize; 2]> {
    let mut breaks = vec![0., 1.];
    for [x, y, u, v] in lines {
        for (a, b) in [(x, u), (y, v)] {
            let (a, b) = (a * f.n as f64, b * f.n as f64);
            let start = (a.min(b).floor() as usize).min(f.n) + 1;
            let end = (a.max(b).ceil() as usize).min(f.n);
            for i in start..end {
                breaks.push((i as f64 - a) / (b - a));
            }
        }
    }
    breaks.sort_unstable_by(f64::total_cmp);
    breaks
        .windows(2)
        .filter(|ts| ts[1] > ts[0])
        .map(|ts| lines.map(|l| f.sample(l, (ts[0] + ts[1]) * 0.5)))
        .collect()
}

fn dominant(f: &Frame, pairs: &[[usize; 2]], side: usize) -> Option<Rgb> {
    let cells: BTreeSet<_> = pairs.iter().map(|p| p[side]).collect();
    if cells.len() < 5 {
        return None;
    }
    let mut histogram = BTreeMap::new();
    for &i in &cells {
        *histogram.entry(f.color(i)).or_insert(0usize) += 1;
    }
    let (color, count) = histogram.into_iter().max_by_key(|(_, count)| *count)?;
    (count * 3 >= cells.len() * 2).then_some(color)
}

fn outliers(f: &Frame, pairs: &[[usize; 2]], base: Rgb) -> Option<Cells> {
    let mut out = Cells::new();
    for &pair in pairs {
        let colors = pair.map(|p| f.color(p));
        if colors[0] == colors[1] {
            continue;
        }
        // Don't repaint two different markings to force a match.
        if !colors.contains(&base) {
            return None;
        }
        let side = usize::from(colors[0] == base);
        out.insert(pair[side], side);
    }
    Some(out)
}

fn footprint(low: &Frame, high: &Frame, small: &Cells, mut big: Cells, base: Rgb) -> Option<Cells> {
    for (&i, &side) in small {
        let top = 2 * (i % low.n) + 2 * (i / low.n) * high.n;
        for child in [top, top + 1, top + high.n, top + high.n + 1] {
            if big.insert(child, side).is_some_and(|s| s != side) {
                return None;
            }
        }
    }
    // A high-only correction must blend over the same color in the preview.
    for &i in big.keys() {
        let parent = (i % high.n) / 2 + (i / high.n) / 2 * low.n;
        if !small.contains_key(&parent) && low.color(parent) != base {
            return None;
        }
    }
    Some(big)
}

fn verify(f: &mut Frame, edges: [Line; 2], pairs: &[[usize; 2]], cells: &Cells, base: Rgb) -> bool {
    let before = Filtered::inspect(f, edges);
    let saved: Vec<_> = cells.keys().map(|&i| (i, f.color(i))).collect();
    for &i in cells.keys() {
        let off = i * f.stride;
        f.bytes[off..off + 3].copy_from_slice(&base);
    }
    let after = Filtered::inspect(f, edges);
    let matches = pairs.iter().all(|&[a, b]| f.color(a) == f.color(b));
    for (i, rgb) in saved {
        let off = i * f.stride;
        f.bytes[off..off + 3].copy_from_slice(&rgb);
    }
    matches && after.mean <= before.mean + 0.05 && after.peak <= before.peak + 0.25
}

pub(super) fn propose(
    low: &mut Frame,
    high: &mut Frame,
    row: &mut serde_json::Value,
    labels: &[([f64; 4], serde_json::Value)],
    faces: &[usize],
    uv: &[Face],
) -> Option<serde_json::Value> {
    let lines: [Line; 2] = serde_json::from_value(row["samples"].clone()).ok()?;
    let edges: [Line; 2] = serde_json::from_value(row["edges"].clone()).ok()?;
    let tri: [Face; 2] = serde_json::from_value(row["uvFaces"].clone()).ok()?;
    if high.n != low.n * 2 {
        return None;
    }
    let a = trace(low, lines);
    let b = trace(high, lines);
    let peak = b
        .iter()
        .map(|&[i, j]| delta(high.color(i), high.color(j)))
        .max()?;
    row["maxDelta4k"] = peak.into();
    // Keep the regularized fit for textured seams. Once both sides
    // look flat, never bypass a native-resolution veto with a 2K fit.
    let [Some(color), Some(other)] = [0, 1].map(|side| dominant(low, &a, side)) else {
        return super::fit(low, row, labels, faces, uv);
    };
    if color != other || [0, 1].iter().any(|&s| dominant(high, &b, s) != Some(color)) {
        return None;
    }
    let small = outliers(low, &a, color)?;
    if small.is_empty() {
        return None;
    }
    let big = footprint(low, high, &small, outliers(high, &b, color)?, color)?;
    if big.len() > 1024 {
        return None;
    }
    for (n, cells) in [(low.n, &small), (high.n, &big)] {
        if cells
            .iter()
            .any(|(&i, &side)| !inside(tri[side], point(i, n)) || protected(i, n, labels))
        {
            return None;
        }
        let mut counts = cells.keys().map(|&i| (i, 0)).collect();
        owners(n, faces, uv, &mut counts);
        if counts.values().any(|&count| count != 1) {
            return None;
        }
    }
    if !verify(low, edges, &a, &small, color) || !verify(high, edges, &b, &big, color) {
        return None;
    }
    let pixels: Vec<_> = big.keys().map(|&i| (i, color)).collect();
    Some(
        serde_json::json!({"side":high.n,"scale":super::texel_scale(high.n),"pixels":pixels,"previewPixels":small.len()}),
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{json, Value};

    fn scene() -> (Frame, Frame, Value, [Face; 2]) {
        let frame = |n| Frame {
            n,
            stride: 3,
            bytes: vec![200; n * n * 3],
        };
        let mut low = frame(16);
        low.bytes[3 * (4 * 16 + 6)] = 90;
        let tri = [0.15, 0.65].map(|y| [[0., y], [1., y], [0.5, y + 0.34]]);
        let uv = tri.map(|t| t.map(|[u, v]| [u, 1. - v]));
        let row = json!({
            "samples":[[0.22,0.25,0.78,0.25],[0.22,0.75,0.78,0.75]],
            "edges":[[0.22,0.15,0.78,0.15],[0.22,0.65,0.78,0.65]],
            "uvFaces":tri
        });
        (low, frame(32), row, uv)
    }

    #[test]
    fn covers_preview_footprint_and_native_outlier_without_mutating_frames() {
        let (mut low, mut high, mut row, uv) = scene();
        for x in [12, 19] {
            high.bytes[3 * (8 * 32 + x)] = 50;
        }
        let saved = (low.bytes.clone(), high.bytes.clone());
        let patch = propose(&mut low, &mut high, &mut row, &[], &[0, 1], &uv).unwrap();
        assert_eq!(row["maxDelta4k"], 150);
        assert_eq!(patch["previewPixels"], 1);
        let indices: Vec<_> = patch["pixels"]
            .as_array()
            .unwrap()
            .iter()
            .map(|p| p[0].as_u64().unwrap())
            .collect();
        assert_eq!(indices, [268, 269, 275, 300, 301]);
        assert_eq!((low.bytes, high.bytes), saved);
    }

    #[test]
    fn clean_native_line_stays_clean_and_protected_texels_veto_repair() {
        let (mut low, mut high, mut row, uv) = scene();
        let patch = propose(&mut low, &mut high, &mut row, &[], &[0, 1], &uv).unwrap();
        assert_eq!(row["maxDelta4k"], 0);
        assert_eq!(patch["pixels"].as_array().unwrap().len(), 4);
        let labels = [([0.37, 0.24, 0.42, 0.31], Value::Null)];
        assert!(propose(&mut low, &mut high, &mut row, &labels, &[0, 1], &uv).is_none());
        assert!(propose(
            &mut low,
            &mut high,
            &mut row,
            &[],
            &[0, 1, 2],
            &[uv[0], uv[1], uv[0]]
        )
        .is_none());
        high.bytes[3 * 24 * 32..3 * 25 * 32].fill(10);
        assert!(propose(&mut low, &mut high, &mut row, &[], &[0, 1], &uv).is_none());
    }

    #[test]
    fn grid_trace_includes_short_intervals_in_both_directions() {
        let f = Frame {
            n: 4,
            stride: 3,
            bytes: vec![0; 48],
        };
        let lines = [[0., 0., 1., 0.99], [1., 0.9, 0., 0.9]];
        let pairs = trace(&f, lines);
        assert_eq!(
            pairs,
            [
                [0, 15],
                [1, 14],
                [5, 14],
                [6, 13],
                [10, 13],
                [11, 12],
                [15, 12]
            ]
        );
    }
}
