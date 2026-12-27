//! Reconstruct the old UV map over one re-triangulated face. Only the
//! intersecting portions of the old triangles need to cover the target.
//! Work in target barycentric space, where its twice-area is exactly 1.
use super::{Face, UV};

const UNIT: [UV; 3] = [[0., 0.], [1., 0.], [0., 1.]];
const EPS: f64 = 1e-10;
const LIMIT: usize = 64;

fn side(a: UV, b: UV, c: UV) -> f64 {
    (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])
}

// Separating-axis test. Adjacent triangles touching a rim are fine.
// Reject even overlap outside the target between two contributing faces.
fn outside(a: [UV; 3], b: [UV; 3]) -> bool {
    let sign = side(a[0], a[1], a[2]).signum();
    (0..3).any(|k| {
        b.iter()
            .all(|&p| sign * side(a[k], a[(k + 1) % 3], p) <= EPS)
    })
}

// Clip a triangle to the three half-planes of UNIT. Each cut adds at
// most one vertex to a convex polygon, so no heap allocation is needed.
fn clipped_area(tri: [UV; 3]) -> Option<f64> {
    let mut poly = [[0.; 2]; 6];
    poly[..3].copy_from_slice(&tri);
    let mut count = 3;
    for k in 0..3 {
        let prev = poly;
        let mut n = 0;
        for i in 0..count {
            let a = prev[i];
            let b = prev[(i + 1) % count];
            let [da, db] = [a, b].map(|p| side(UNIT[k], UNIT[(k + 1) % 3], p));
            if da >= 0. {
                *poly.get_mut(n)? = a;
                n += 1;
            }
            if (da < 0. && db > 0.) || (da > 0. && db < 0.) {
                let t = da / (da - db);
                *poly.get_mut(n)? = [0, 1].map(|d| a[d] + (b[d] - a[d]) * t);
                n += 1;
            }
        }
        if n < 3 {
            return None;
        }
        count = n;
    }
    Some(
        (2..count)
            .map(|i| side(poly[0], poly[i - 1], poly[i]))
            .sum::<f64>()
            .abs(),
    )
}

// Does any open segment of this old edge lie strictly inside the new
// triangle? Edges along its perimeter can legitimately carry UV seams.
fn crosses(a: UV, b: UV) -> bool {
    let (mut lo, mut hi) = (0f64, 1f64);
    for k in 0..3 {
        let [da, db] = [a, b].map(|p| side(UNIT[k], UNIT[(k + 1) % 3], p) - EPS);
        if da <= 0. && db <= 0. {
            return false;
        }
        if da <= 0. {
            lo = lo.max(da / (da - db));
        }
        if db <= 0. {
            hi = hi.min(da / (da - db));
        }
    }
    lo < hi
}

pub(super) fn recover(
    f: &Face,
    old: &[Face],
    links: &[[Option<usize>; 3]],
    candidates: impl Iterator<Item = usize>,
    used: &mut [bool],
) -> Option<[UV; 3]> {
    let mut pieces = Vec::new();
    let mut corners = [None; 3];
    let mut area = 0.;
    let bounds = [0, 1, 2].map(|k| {
        let [a, b, c] = f.p.map(|p| p[k]);
        (a.min(b).min(c), a.max(b).max(c))
    });
    for i in candidates {
        let t = &old[i];
        if bounds
            .iter()
            .enumerate()
            .any(|(k, &(lo, hi))| t.p.iter().all(|p| p[k] < lo) || t.p.iter().all(|p| p[k] > hi))
        {
            continue;
        }
        let [Some(a), Some(b), Some(c)] = t.p.map(|p| f.bary(p)) else {
            continue;
        };
        let tri = [a, b, c];
        if side(a, b, c).abs() <= EPS || outside(UNIT, tri) || outside(tri, UNIT) {
            continue;
        }
        if pieces.iter().any(|&(j, _)| i == j) {
            continue;
        }
        if pieces.len() == LIMIT {
            return None;
        }
        for &(_, other) in &pieces {
            if !outside(other, tri) && !outside(tri, other) {
                return None;
            }
        }
        for (k, p) in f.p.iter().enumerate() {
            if let Some(j) = t.p.iter().position(|q| q == p) {
                corners[k] = Some(t.uv[j]);
            } else if corners[k].is_none() {
                corners[k] = t.project(*p);
            }
        }
        area += clipped_area(tri)?;
        pieces.push((i, tri));
    }
    if pieces.len() < 2 || (area - 1.).abs() > 1e-6 {
        return None;
    }
    let [Some(a), Some(b), Some(c)] = corners else {
        return None;
    };
    let mapping = Face {
        p: f.p,
        uv: [a, b, c],
    };
    // A continuous boundary alone does not prove that the interiors
    // follow the same affine map. Verify every contributing old vertex.
    for &(i, tri) in &pieces {
        let t = &old[i];
        for k in 0..3 {
            let uv = mapping.sample(tri[k]);
            if (0..2).any(|d| (uv[d] - t.uv[k][d]).abs() > 1e-6) {
                return None;
            }
            let l = (k + 1) % 3;
            if crosses(tri[k], tri[l]) {
                let j = links[i][k]?;
                if !pieces.iter().any(|&(n, _)| n == j) {
                    return None;
                }
                for v in [k, l] {
                    let u = old[j].p.iter().position(|&p| p == t.p[v])?;
                    if old[j].uv[u] != t.uv[v] {
                        return None;
                    }
                }
            }
        }
    }
    for (i, _) in pieces {
        used[i] = true;
    }
    Some(mapping.uv)
}
