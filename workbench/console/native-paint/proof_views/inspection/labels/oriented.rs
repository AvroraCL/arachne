use super::{delta, overlap, reader, Frame, Glyph};
use serde_json::{json, Value};

// Only deskew local ink clusters. Bound neighbour searches, patch size and
// total sampling work even when a material is full of repeating patterns.
fn near(a: Glyph, b: Glyph) -> bool {
    let [x, y, u, v] = a.rect;
    let [l, t, r, d] = b.rect;
    let h = (u - x).max(v - y);
    let k = (r - l).max(d - t);
    let distance = (x + u).abs_diff(l + r).pow(2) + (y + v).abs_diff(t + d).pow(2);
    h.min(k) * 3 >= h.max(k) && distance <= (4 * h.max(k)).pow(2) && delta(a.ink, b.ink) <= 49
}

fn clusters(mut seeds: Vec<Glyph>) -> Vec<Glyph> {
    seeds.sort_by_key(|g| g.rect[0] + g.rect[2]);
    let mut links = vec![Vec::new(); seeds.len()];
    for (i, &a) in seeds.iter().enumerate() {
        let [x, y, u, v] = a.rect;
        for (j, &b) in seeds.iter().enumerate().skip(i + 1).take(48) {
            if b.rect[0] + b.rect[2] > x + u + 12 * (u - x).max(v - y) {
                break;
            }
            if near(a, b) {
                links[i].push(j);
                links[j].push(i);
            }
        }
    }
    let mut used = vec![false; seeds.len()];
    let mut result = Vec::new();
    for i in 0..seeds.len() {
        if used[i] || links[i].is_empty() {
            continue;
        }
        used[i] = true;
        let mut stack = vec![i];
        let mut bounds = seeds[i];
        let mut area = 0;
        while let Some(k) = stack.pop() {
            let [l, t, r, b] = seeds[k].rect;
            let [x, y, u, v] = bounds.rect;
            bounds.rect = [l.min(x), t.min(y), r.max(u), b.max(v)];
            if (r - l) * (b - t) > area {
                area = (r - l) * (b - t);
                bounds.ink = seeds[k].ink;
            }
            for &j in &links[k] {
                if !used[j] {
                    used[j] = true;
                    stack.push(j);
                }
            }
        }
        result.push(bounds);
    }
    result
}

// Project the endpoints of the ink runs. The narrowest strip estimates
// the baseline independently of spacing and without rotating a full atlas.
struct Patch<'a> {
    frame: &'a Frame,
    glyph: Glyph,
    hull: Vec<(f64, f64)>,
}
impl Patch<'_> {
    fn ink(&self, x: usize, y: usize) -> bool {
        let [l, t, r, b] = self.glyph.rect;
        x >= l
            && y >= t
            && x < r
            && y < b
            && delta(self.frame.color(y * self.frame.n + x), self.glyph.ink) <= 64
    }
    fn bounds(&self, s: f64, c: f64) -> [i32; 4] {
        let (mut l, mut t, mut r, mut b) = (
            f64::INFINITY,
            f64::INFINITY,
            f64::NEG_INFINITY,
            f64::NEG_INFINITY,
        );
        for &(x, y) in &self.hull {
            let (u, v) = (x * c + y * s, y * c - x * s);
            l = l.min(u);
            t = t.min(v);
            r = r.max(u);
            b = b.max(v);
        }
        [
            l.floor() as i32,
            t.floor() as i32,
            r.floor() as i32 + 1,
            b.floor() as i32 + 1,
        ]
    }
    fn read(&self, angle: i32) -> Option<(String, u32)> {
        let (s, c) = (angle as f64).to_radians().sin_cos();
        let [l, t, r, b] = self.bounds(s, c);
        let (w, h) = ((r - l) as usize, (b - t) as usize);
        if h < 10 || w < h || w > h * 48 {
            return None;
        }
        let pixel = |x: usize, y: usize| {
            let (u, v) = (l as f64 + x as f64 + 0.5, t as f64 + y as f64 + 0.5);
            let (xx, yy) = (u * c - v * s, u * s + v * c);
            xx >= 0. && yy >= 0. && self.ink(xx as usize, yy as usize)
        };
        let mut shapes = Vec::new();
        let (mut start, mut top, mut bottom) = (0, h, 0);
        for x in 0..=w {
            let mut hit = false;
            if x < w {
                for y in 0..h {
                    if pixel(x, y) {
                        top = top.min(y);
                        bottom = bottom.max(y + 1);
                        hit = true;
                    }
                }
            }
            if hit {
                continue;
            }
            if top < bottom {
                let (u, v) = (x - start, bottom - top);
                if v * 3 <= h && u * 4 >= h && (top + bottom).abs_diff(h) < h / 2 {
                    if shapes.is_empty() || matches!(shapes.last(), Some(None)) {
                        return None;
                    }
                    shapes.push(None);
                } else {
                    if v * 4 < h * 3 || u < 4 {
                        return None;
                    }
                    shapes.push(Some(reader::normalize(u, v, |i, j| {
                        pixel(start + i, top + j)
                    })));
                }
            }
            start = x + 1;
            top = h;
            bottom = 0;
        }
        if !(2..=48).contains(&shapes.len()) || matches!(shapes.last(), Some(None)) {
            return None;
        }
        reader::recognize(&shapes)
    }
}

pub(super) fn detect(f: &Frame, seeds: Vec<Glyph>, found: &mut Vec<([f64; 4], Value)>) {
    let mut budget = 2 * f.n * f.n;
    for glyph in clusters(seeds) {
        let [l, t, r, b] = glyph.rect;
        let area = (r - l) * (b - t);
        if area < 144 || area > budget || area > 1024 * 1024 {
            continue;
        }
        let rect = glyph.rect.map(|x| x as f64 / f.n as f64);
        if found
            .iter()
            .any(|(bounds, v)| v["content"].is_string() && overlap(*bounds, rect))
        {
            continue;
        }
        budget -= area;
        let mut patch = Patch {
            frame: f,
            glyph,
            hull: vec![],
        };
        for y in t..b {
            if let Some(x) = (l..r).find(|&x| patch.ink(x, y)) {
                let last = (x..r).rfind(|&x| patch.ink(x, y)).unwrap();
                for q in [x, last] {
                    patch.hull.push((q as f64 + 0.5, y as f64 + 0.5));
                }
            }
        }
        if patch.hull.len() < 12 {
            continue;
        }
        let angle = (0i32..180)
            .min_by_key(|&angle| {
                let (s, c) = (angle as f64).to_radians().sin_cos();
                let [_, t, _, b] = patch.bounds(s, c);
                b - t
            })
            .unwrap();
        let mut best = None;
        for shift in [0, -1, 1, -2, 2, -3, 3] {
            for direction in [0, 180] {
                let a = (angle + shift + direction).rem_euclid(360);
                if let Some((content, score)) = patch.read(a) {
                    if best.as_ref().is_none_or(|&(_, prev, _)| score > prev) {
                        best = Some((content, score, a));
                    }
                }
            }
        }
        if let Some((content, score, a)) = best {
            // Snap near-axis estimates to a right angle only when that
            // orientation reads the same ink, not just from its bounding box.
            let axis = ((a + 45) / 90 * 90) % 360;
            let a = if a != axis
                && (a - axis).abs().min(360 - (a - axis).abs()) <= 1
                && patch.read(axis).is_some_and(|(text, _)| text == content)
            {
                axis
            } else {
                a
            };
            found.retain(|(bounds, _)| !overlap(*bounds, rect));
            found.push((rect,json!({"source":"raster","review":true,"content":content,"similarity":score,"rotation":a})));
        }
    }
}
