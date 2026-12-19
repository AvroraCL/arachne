//! Find the four corners of an opening before constructing a Coons patch.
//! Scoring alone never changes vertices or overwrites a manual span.
use super::{cross, dot, sub, unit, Point, Request, Result};
use serde_json::{json, Value};

fn sample(row: &[Point], w: usize, start: usize, x: usize, y: usize) -> Point {
    let n = row.len();
    let h = n / 2 - w;
    let at = |i| row[(i + start) % n];
    if y == 0 {
        return at(x);
    }
    if x == w {
        return at(w + y);
    }
    if y == h {
        return at(2 * w + h - x);
    }
    if x == 0 {
        return at(n - y);
    }
    let (u, v) = (x as f64 / w as f64, y as f64 / h as f64);
    let edges = [at(x), at(2 * w + h - x), at(n - y), at(w + y)];
    let corners = [at(0), at(w), at(w + h), at(2 * w + h)];
    let a = [1. - v, v, 1. - u, u];
    let b = [(1. - u) * (1. - v), u * (1. - v), u * v, (1. - u) * v];
    std::array::from_fn(|j| {
        (0..4)
            .map(|i| edges[i][j] * a[i] - corners[i][j] * b[i])
            .sum()
    })
}

// Use the worst corner as well as the mean. Reject a fold even if the
// average angles look good. Keep only the last scanline of normals.
fn quality(row: &[Point], w: usize, start: usize) -> Option<f64> {
    let h = row.len() / 2 - w;
    let mut above = vec![[0.; 3]; w];
    let (mut worst, mut total) = (0f64, 0.);
    for y in 0..h {
        let mut left = [0.; 3];
        for (x, up) in above.iter_mut().enumerate() {
            let p = [(x, y), (x + 1, y), (x + 1, y + 1), (x, y + 1)]
                .map(|(i, j)| sample(row, w, start, i, j));
            let n = unit(cross(sub(p[2], p[0]), sub(p[3], p[1])));
            let bend = dot(n, *up).min(dot(n, left));
            if bend < 0. {
                return None;
            }
            if x > 0 {
                total += 1. - dot(n, left);
            }
            if y > 0 {
                total += 1. - dot(n, *up);
            }
            left = n;
            *up = n;
            for i in 0..4 {
                let a = unit(sub(p[(i + 1) % 4], p[i]));
                let b = unit(sub(p[(i + 3) % 4], p[i]));
                let sine = dot(cross(a, b), n);
                if sine <= 1e-6 {
                    return None;
                }
                let cost = 1. - sine;
                total += cost;
                worst = worst.max(cost);
            }
        }
    }
    Some(4. * worst + total / (w * h) as f64)
}

pub(super) fn layout(req: &Request) -> Result<Value> {
    let [face] = req.faces.as_slice() else {
        return Err("需要单个封闭边环");
    };
    let row: Vec<_> = face.iter().map(|c| c.1).collect();
    let n = row.len();
    if n < 4 || n % 2 != 0 {
        return Err("栅格填充需要偶数条边");
    }
    let half = n / 2;
    let turn = |i: usize| {
        let a = unit(sub(row[(i + n - 1) % n], row[i]));
        let b = unit(sub(row[(i + 1) % n], row[i]));
        dot(a, b).abs()
    };
    // Opposite corners are always half a perimeter apart. Rank possible
    // pairs first so large openings never require a quadratic search.
    let mut corners: Vec<_> = (0..half).map(|i| (turn(i) + turn(i + half), i)).collect();
    corners.sort_by(|a, b| a.0.total_cmp(&b.0).then(a.1.cmp(&b.1)));
    corners.truncate(32);
    let mut candidates = Vec::new();
    for (j, &(a, i)) in corners.iter().enumerate() {
        for &(b, k) in &corners[..j] {
            let w = i.abs_diff(k);
            let (width, start) = if w <= half - w {
                (w, i.min(k))
            } else {
                (half - w, i.max(k))
            };
            candidates.push((a + b, width, start));
        }
    }
    candidates.sort_by(|a, b| a.0.total_cmp(&b.0).then(a.2.cmp(&b.2)));
    let mut best = None;
    let mut budget = 1_000_000usize;
    for (turn, w, i) in candidates.into_iter().take(96) {
        let size = w * (half - w);
        if size > crate::capacity::FACES || (size > budget && best.is_some()) {
            continue;
        }
        budget = budget.saturating_sub(size);
        if let Some(cost) = quality(&row, w, i) {
            let score = cost + turn * 0.25;
            if best.is_none_or(|(s, _, _)| score < s - 1e-10) {
                best = Some((score, w, i));
            }
        }
        if budget == 0 {
            break;
        }
    }
    let (_, width, shift) = best.ok_or("自动填充会折叠，请手动指定跨度和偏移或分段填充")?;
    Ok(json!({"width":width,"shift":shift}))
}
