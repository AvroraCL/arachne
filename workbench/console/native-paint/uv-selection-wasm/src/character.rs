//! Shared local-space kernels for direct mesh editing and rig initialization.
use std::collections::HashMap;

type Point = [f64; 3];
fn sub(a: Point, b: Point) -> Point {
    std::array::from_fn(|i| a[i] - b[i])
}
fn add(a: Point, b: Point) -> Point {
    std::array::from_fn(|i| a[i] + b[i])
}
fn mul(a: Point, s: f64) -> Point {
    a.map(|v| v * s)
}
fn dot(a: Point, b: Point) -> f64 {
    a.iter().zip(b).map(|(x, y)| x * y).sum()
}
fn unit(a: Point) -> Point {
    mul(a, 1. / dot(a, a).sqrt().max(1e-15))
}
fn point(x: &[f64]) -> Point {
    [x[0], x[1], x[2]]
}

// Input rows contain position, normal and mask. Use the same displacement for
// duplicate positions across a UV seam without changing indices or UVs.
pub fn dab(rows: &mut [[f64; 7]], triangles: &[[f64; 3]], args: &[f64; 13], tool: u32) {
    let mut center = point(args);
    let mut delta = point(&args[3..]);
    let mut normal = unit(point(&args[6..]));
    let [radius, strength, symmetric, clip] = args[9..].try_into().unwrap();
    if radius <= 0. || tool > 8 {
        return;
    }
    if symmetric > 0. && center[0] < 0. {
        center[0] *= -1.;
        delta[0] *= -1.;
        normal[0] *= -1.;
    }
    let mut surface = HashMap::new();
    let key = |p: Point| p.map(|v| if v == 0. { 0 } else { v.to_bits() });
    let distance = |mut p: Point| {
        if symmetric > 0. {
            p[0] = p[0].abs();
        }
        let d = sub(p, center);
        dot(d, d)
    };
    if tool == 2 || tool == 3 {
        for row in rows.iter() {
            let p = point(row);
            if distance(p) < radius * radius {
                let entry = surface.entry(key(p)).or_insert(([0.; 3], 0.));
                if tool == 3 {
                    entry.0 = add(entry.0, point(&row[3..]));
                }
            }
        }
        if tool == 2 {
            for tri in triangles {
                let ids = tri.map(|v| v as usize);
                if ids.iter().any(|&i| i >= rows.len()) {
                    continue;
                }
                let pts = ids.map(|i| point(&rows[i]));
                for j in 0..3 {
                    if let Some((sum, count)) = surface.get_mut(&key(pts[j])) {
                        *sum = add(*sum, add(pts[(j + 1) % 3], pts[(j + 2) % 3]));
                        *count += 2.;
                    }
                }
            }
        }
    }
    for row in rows {
        let p = point(row);
        let r = distance(p).sqrt() / radius;
        if r >= 1. {
            continue;
        }
        let falloff = (1. - r).powi(2) * (1. + 2. * r);
        if tool == 5 {
            row[6] = (row[6] + strength * falloff).clamp(0., 1.);
            continue;
        }
        let f = falloff * (1. - row[6]) * strength;
        if f == 0. {
            continue;
        }
        let reflect = |mut v: Point| {
            if symmetric > 0. && p[0] < 0. {
                v[0] *= -1.;
            }
            v
        };
        let axis = reflect(normal);
        let move_by = match tool {
            0 => reflect(delta),
            1 => {
                // Plane just above the surface: build up clay without spikes.
                let depth = dot(sub(p, reflect(center)), axis) * strength.signum();
                mul(axis, (radius * 0.16 - depth).clamp(0., radius * 0.26))
            }
            2 => {
                let Some(&(sum, n)) = surface.get(&key(p)) else {
                    continue;
                };
                if n == 0. {
                    continue;
                }
                sub(mul(sum, 1. / n), p)
            }
            3 => mul(unit(surface[&key(p)].0), radius * 0.12),
            6 => mul(axis, dot(sub(reflect(center), p), axis)),
            7 => mul(axis, radius * 0.12),
            8 => {
                let d = sub(p, reflect(center));
                mul(
                    [
                        axis[1] * d[2] - axis[2] * d[1],
                        axis[2] * d[0] - axis[0] * d[2],
                        axis[0] * d[1] - axis[1] * d[0],
                    ],
                    if symmetric > 0. && p[0] < 0. {
                        -0.35
                    } else {
                        0.35
                    },
                )
            }
            _ => {
                let d = sub(reflect(center), p);
                mul(sub(d, mul(axis, dot(d, axis))), 0.38)
            }
        };
        let mut q = add(p, mul(move_by, f));
        if symmetric > 0. && (p[0] == 0. || (clip > 0. && (p[0] * q[0] < 0. || q[0].abs() <= clip)))
        {
            q[0] = 0.;
        }
        row[..3].copy_from_slice(&q);
    }
}

// Compact support avoids weak influences from distant bones. Caller reserves
// any locked weights first. Keep at most four new influences per vertex.
pub fn weights(points: &[Point], bones: &[[f64; 6]], out: &mut [f64], radius: f64) {
    if bones.is_empty() || radius <= 0. {
        return;
    }
    for (&p, row) in points.iter().zip(out.chunks_exact_mut(bones.len())) {
        let mut best = [(f64::INFINITY, 0usize); 4];
        for (i, b) in bones.iter().enumerate() {
            let a = point(b);
            let ab = sub(point(&b[3..]), a);
            let ap = sub(p, a);
            let d = sub(
                ap,
                mul(ab, (dot(ap, ab) / dot(ab, ab).max(1e-24)).clamp(0., 1.)),
            );
            let mut pair = (dot(d, d).sqrt(), i);
            for slot in &mut best {
                if pair.0 < slot.0 {
                    std::mem::swap(slot, &mut pair);
                }
            }
        }
        row.fill(0.);
        let mut total = 0.;
        for (d, i) in best {
            let t = (1. - (d - best[0].0) / radius).max(0.);
            if t <= 0. {
                break;
            }
            let w = t * t * (3. - 2. * t);
            row[i] = w;
            total += w;
        }
        if total > 0. {
            for w in row {
                *w /= total;
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn seam_and_mask() {
        let mut rows = [
            [0.2, 0., 0., 0., 0., 1., 0.],
            [-0.2, 0., 0., 0., 0., 1., 0.],
            [0., 0., 0., 0., 0., 1., 1.],
        ];
        dab(
            &mut rows,
            &[],
            &[0.2, 0., 0., -0.4, 0., 0., 0., 0., 1., 1., 1., 1., 0.001],
            0,
        );
        assert!(rows.iter().all(|r| r[0] == 0.));
        assert_eq!(rows[2][6], 1.);
    }
    #[test]
    fn separate_jaw() {
        let mut result = [0.; 6];
        weights(
            &[[0., 0., 1.], [0., 0., -1.], [0.; 3]],
            &[[0., 0., 0., 0., 0., 1.], [0., 0., 0., 0., 0., -1.]],
            &mut result,
            0.2,
        );
        assert_eq!(result, [1., 0., 0., 1., 0.5, 0.5]);
    }
}
