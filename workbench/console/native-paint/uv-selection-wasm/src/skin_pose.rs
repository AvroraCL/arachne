//! Sparse morphs precede skinning. Walk influences in binding order to
//! retain the editor's double precision accumulation and residual weights.
use crate::mesh_vectors::Point;
use std::slice;

fn accumulate(out: &mut [f64; 4], [x, y, z]: Point, m: &[f64; 18], weight: f64) {
    let reciprocal = 1. / (m[3] * x + m[7] * y + m[11] * z + m[15]);
    for i in 0..3 {
        out[i] += ((m[i] * x + m[i + 4] * y + m[i + 8] * z + m[i + 12]) * reciprocal) * weight;
    }
    out[3] += weight;
}

fn apply(
    points: &mut [Point],
    sum: &mut [[f64; 4]],
    bones: &[[f64; 18]],
    edits: &[[f64; 2]],
    shapes: &[f64],
    deltas: &[[f64; 5]],
) -> Option<()> {
    for &[idx, shape, x, y, z] in deltas {
        let weight = *shapes.get(shape as usize)?;
        if weight == 0. {
            continue;
        }
        let p = points.get_mut(idx as usize)?;
        for (v, d) in p.iter_mut().zip([x, y, z]) {
            *v += d * weight;
        }
    }
    sum.fill([0.; 4]);
    let mut first = 0;
    for m in bones {
        let end = m[17] as usize;
        let overrides = edits.get(first..end)?;
        first = end;
        if m[16] == 0. {
            for &[id, w] in overrides {
                let i = id as usize;
                if w != 0. {
                    accumulate(sum.get_mut(i)?, *points.get(i)?, m, w);
                }
            }
        } else {
            // Explicit zero overrides must still mask a nonzero default.
            let mut it = overrides.iter().peekable();
            for (i, (dst, &p)) in sum.iter_mut().zip(points.iter()).enumerate() {
                let w = if it.peek().is_some_and(|v| v[0] == i as f64) {
                    it.next()?[1]
                } else {
                    m[16]
                };
                if w != 0. {
                    accumulate(dst, p, m, w);
                }
            }
            if it.next().is_some() {
                return None;
            }
        }
    }
    if first != edits.len() {
        return None;
    }
    for (point, value) in points.iter_mut().zip(sum) {
        let w = value[3];
        for i in 0..3 {
            point[i] = if w > 1. {
                value[i] * (1. / w)
            } else {
                value[i] + point[i] * (1. - w)
            };
        }
    }
    Some(())
}

/// # Safety
/// Caller allocates a single f64 arena of the given length. Counts describe
/// xyz, scratch xyzw, matrices with fallback and end index, sparse edits,
/// blend factors and sparse morph rows in that order.
#[no_mangle]
pub unsafe extern "C" fn apply_skin_pose(
    ptr: *mut f64,
    length: usize,
    n: usize,
    bones: usize,
    edits: usize,
    shapes: usize,
    deltas: usize,
) -> bool {
    let expected =
        n as u64 * 7 + bones as u64 * 18 + edits as u64 * 2 + shapes as u64 + deltas as u64 * 5;
    if expected != length as u64 {
        return false;
    }
    let buf = unsafe { slice::from_raw_parts_mut(ptr, length) };
    let (p, buf) = buf.split_at_mut(n * 3);
    let (sum, buf) = buf.split_at_mut(n * 4);
    let (m, buf) = buf.split_at_mut(bones * 18);
    let (weights, buf) = buf.split_at_mut(edits * 2);
    let (values, delta) = buf.split_at_mut(shapes);
    apply(
        p.as_chunks_mut().0,
        sum.as_chunks_mut().0,
        m.as_chunks().0,
        weights.as_chunks().0,
        values,
        delta.as_chunks().0,
    )
    .is_some()
}
