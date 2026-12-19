// Editable text is authoritative. Raster readings remain advisory.
mod oriented;
mod reader;
use super::{delta, Frame, Rgb};
use serde_json::{json, Value};
use std::collections::HashSet;

type Rect = [usize; 4];
#[derive(Clone, Copy, Debug)]
struct Glyph {
    rect: Rect,
    ink: Rgb,
    complex: bool,
}

// Flood equal-ink runs, not individual pixels. Memory is proportional to
// image area and the current frontier, even for large flat paint layers.
fn components(frame: &Frame, seeds: &mut Vec<Glyph>) -> Vec<Glyph> {
    let n = frame.n;
    let mut seen = vec![false; n * n];
    let mut todo = Vec::new();
    let mut glyphs = Vec::new();
    for seed in 0..n * n {
        if seen[seed] {
            continue;
        }
        let ink = frame.color(seed);
        let same = |i: usize| delta(frame.color(i), ink) <= 36;
        let (mut left, mut top, mut right, mut bottom) = (n, n, 0, 0);
        let (mut area, mut longest, mut runs) = (0, 0, 0);
        todo.push(seed);
        while let Some(i) = todo.pop() {
            if seen[i] {
                continue;
            }
            let (x, y) = (i % n, i / n);
            let row = y * n;
            let mut a = x;
            let mut b = x + 1;
            while a > 0 && !seen[row + a - 1] && same(row + a - 1) {
                a -= 1;
            }
            while b < n && !seen[row + b] && same(row + b) {
                b += 1;
            }
            seen[row + a..row + b].fill(true);
            left = left.min(a);
            right = right.max(b);
            top = top.min(y);
            bottom = bottom.max(y + 1);
            area += b - a;
            longest = longest.max(b - a);
            runs += 1;
            for next in [y.wrapping_sub(1), y + 1] {
                if next >= n {
                    continue;
                }
                let mut inside = false;
                for j in next * n + a.saturating_sub(1)..next * n + (b + 1).min(n) {
                    let hit = !seen[j] && same(j);
                    if hit && !inside {
                        todo.push(j);
                    }
                    inside = hit;
                }
            }
        }
        let (w, h) = (right - left, bottom - top);
        // Rotated strokes may not pass the upright run and contrast tests.
        if w.max(h) >= 10
            && w.max(h) <= n / 3
            && w.min(h) >= 3
            && area >= 28
            && area * 100 >= w * h * 9
        {
            seeds.push(Glyph {
                rect: [left, top, right, bottom],
                ink,
                complex: runs > h + h / 6 && area * 10 < w * h * 9,
            });
        }
        // Reject dust, underlines, solid bars and thin diagonal hazard stripes.
        if w < 3
            || h < 7
            || h > n / 3
            || w > n / 2
            || w > h * 4
            || h > w * 12
            || area < 14
            || area * 100 < w * h * 10
            || area * 100 > w * h * 93
        {
            continue;
        }
        let complex = runs >= h + h.div_ceil(6);
        if !complex && longest * 4 < w * 3 {
            continue;
        }
        let mut contrast = 0;
        for (x, y) in [
            (left.saturating_sub(2), top),
            (right.min(n - 1), top),
            (left, bottom.min(n - 1)),
            (right.min(n - 1), bottom.min(n - 1)),
        ] {
            if delta(frame.color(y * n + x), ink) > 62 {
                contrast += 1;
            }
        }
        if contrast < 2 {
            continue;
        }
        glyphs.push(Glyph {
            rect: [left, top, right, bottom],
            ink,
            complex,
        });
    }
    glyphs
}

fn groups(mut glyphs: Vec<Glyph>, n: usize) -> Vec<([f64; 4], Vec<Glyph>)> {
    glyphs.sort_by_key(|g| g.rect[0]);
    let mut used = vec![false; glyphs.len()];
    let mut result = vec![];
    for (i, first) in glyphs.iter().enumerate() {
        if used[i] {
            continue;
        }
        let [l, mut t, mut r, mut b] = first.rect;
        let h = b - t;
        let mut complex = first.complex;
        let mut indices = vec![i];
        for (j, g) in glyphs.iter().enumerate().skip(i + 1) {
            let [x, y, u, v] = g.rect;
            if x > r + h * 5 / 4 {
                break;
            }
            if used[j]
                || x + 1 < r
                || delta(first.ink, g.ink) > 45
                || y.abs_diff(first.rect[1]) > h / 4
                || v.abs_diff(first.rect[3]) > h / 4
                || (v - y).abs_diff(h) > h / 3
            {
                continue;
            }
            indices.push(j);
            complex |= g.complex;
            t = t.min(y);
            b = b.max(v);
            r = r.max(u);
        }
        if indices.len() < 2
            || r - l < h / 4
            || (!complex
                && indices.iter().all(|&j| {
                    let [x, _, u, _] = glyphs[j].rect;
                    u - x < h / 3
                }))
        {
            continue;
        }
        let mut letters = vec![];
        for j in indices {
            letters.push(glyphs[j]);
            used[j] = true;
        }
        result.push(([l, t, r, b].map(|x| x as f64 / n as f64), letters));
    }
    result.sort_by(|(a, _), (b, _)| a[1].total_cmp(&b[1]).then(a[0].total_cmp(&b[0])));
    result
}

fn overlap(a: [f64; 4], b: [f64; 4]) -> bool {
    let (w, h) = (
        a[2].min(b[2]) - a[0].max(b[0]),
        a[3].min(b[3]) - a[1].max(b[1]),
    );
    let area = |r: [f64; 4]| (r[2] - r[0]) * (r[3] - r[1]);
    w > 0. && h > 0. && w * h > 0.5 * area(a).min(area(b))
}

pub(super) fn find(stack: &Value, assets: &Value, frame: Option<&Frame>) -> Vec<([f64; 4], Value)> {
    let layers = stack["layers"]
        .as_array()
        .map(Vec::as_slice)
        .unwrap_or_default();
    let mut hidden = HashSet::new();
    for l in layers {
        if l["visible"] == false
            || l["opacity"] == 0.0
            || l["opacity"] == 0
            || l["channels"]["color"] == false
        {
            if let Some(id) = l["id"].as_str() {
                hidden.insert(id);
            }
        }
    }
    // Layer order is not a parent-first traversal.
    loop {
        let count = hidden.len();
        for l in layers {
            if l["parentId"].as_str().is_some_and(|p| hidden.contains(p)) {
                if let Some(id) = l["id"].as_str() {
                    hidden.insert(id);
                }
            }
        }
        if hidden.len() == count {
            break;
        }
    }
    let mut found = vec![];
    for layer in layers {
        let Some(text) = layer["text"]["content"].as_str() else {
            continue;
        };
        if text.trim().is_empty() || layer["id"].as_str().is_some_and(|id| hidden.contains(id)) {
            continue;
        }
        if let Some(rect) = crate::layer_geometry::bounds(layer, assets) {
            found.push((
                rect,
                json!({"source":"text","layerId":layer["id"],"content":text}),
            ));
        }
    }
    if let Some(f) = frame {
        let editable = found.len();
        let mut seeds = vec![];
        for (rect, letters) in groups(components(f, &mut seeds), f.n) {
            if !found[..editable].iter().any(|(r, _)| overlap(*r, rect)) {
                let mut label = json!({"source":"raster","review":true});
                if let Some((content, score)) = reader::read(f, &letters) {
                    label["content"] = json!(content);
                    label["similarity"] = json!(score);
                    label["rotation"] = json!(0);
                }
                found.push((rect, label));
            }
        }
        oriented::detect(f, seeds, &mut found);
    }
    found
}

// Locate every matching object, including shared UV islands. Sweep by the
// centre row so a large model doesn't need a full face walk for every label.
pub(super) fn locate(
    view: &super::ProofViews,
    slot: i32,
    labels: &mut [([f64; 4], Value)],
    faces: &[usize],
) {
    if labels.is_empty() {
        return;
    }
    let mesh = &view.mesh;
    let mut centers = labels
        .iter()
        .enumerate()
        .map(|(i, ([l, t, r, b], _))| (i, [(l + r) * 0.5, 1. - (t + b) * 0.5]))
        .collect::<Vec<_>>();
    centers.sort_by(|a, b| a.1[1].total_cmp(&b.1[1]));
    let mut owners = vec![std::collections::BTreeSet::new(); labels.len()];
    let mut scales = vec![Vec::new(); labels.len()];
    for &face in faces {
        debug_assert_eq!(mesh.materials[face], slot);
        let uv = mesh.uv[face];
        let [a, b, c] = uv.map(|p| p[1]);
        let lo = a.min(b).min(c) - 1e-8;
        let hi = a.max(b).max(c) + 1e-8;
        for &(i, point) in &centers[centers.partition_point(|c| c.1[1] < lo)..] {
            if point[1] > hi {
                break;
            }
            let Some(axes) = crate::text_uv::basis(uv, mesh.positions[face], Some(point)) else {
                continue;
            };
            if let Some(name) = view.objects.get(mesh.objects[face] as usize) {
                owners[i].insert(name);
            }
            scales[i].push(crate::text_uv::axis_ratio(axes).unwrap_or(0.));
        }
    }
    for ((([l, t, r, b], label), names), ratios) in labels.iter_mut().zip(owners).zip(scales) {
        label["objects"] = json!(names);
        let ratio = crate::text_uv::aspect(ratios.into_iter()).map(|s| s * (*r - *l) / (*b - *t));
        label["boxAspect"] = json!(ratio);
    }
}
