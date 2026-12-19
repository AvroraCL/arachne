// SPDX-License-Identifier: GPL-3.0-only
//! Chart routing adapted from HAREKAZE-467/Chromove (38580bf).
//! One mesh per call. Corner records are xyz followed by top-left UV.
use std::{collections::HashMap, slice};

type Face = [[f64; 5]; 3];

fn root(ids: &mut [u32], mut i: usize) -> usize {
    while ids[i] as usize != i {
        ids[i] = ids[ids[i] as usize];
        i = ids[i] as usize;
    }
    i
}

fn aligned(face: &Face, code: usize) -> [&[f64; 5]; 2] {
    let edge = code / 2 % 3;
    let a = &face[edge];
    let b = &face[(edge + 1) % 3];
    if code & 1 == 0 {
        [a, b]
    } else {
        [b, a]
    }
}

fn same(a: &[f64; 5], b: &[f64; 5]) -> bool {
    (a[3] - b[3]).hypot(a[4] - b[4]) <= 1e-7
}

// Each undirected edge records the first oriented half-edge, then the
// seam offset (or a sentinel for an already joined chart). The third
// incident face invalidates a crossing. Keep encounter order for ties.
fn solve(faces: &[Face], out: &mut [u32]) -> Option<usize> {
    const SINGLE: u32 = u32::MAX;
    const JOINED: u32 = u32::MAX - 1;
    let (charts, seams) = out.split_at_mut(faces.len());
    let mut points = HashMap::with_capacity(faces.len());
    let mut edges = HashMap::with_capacity(2 * faces.len());
    let mut len = 0;
    for (i, f) in faces.iter().enumerate() {
        charts[i] = i as u32;
        let mut ids = [0; 3];
        for (id, v) in ids.iter_mut().zip(f) {
            if !v.iter().all(|x| x.is_finite()) {
                return None;
            }
            let key = [v[0], v[1], v[2]].map(|x| if x == 0. { 0 } else { x.to_bits() });
            let next = points.len() as u32;
            *id = *points.entry(key).or_insert(next);
        }
        for j in 0..3 {
            let (a, b) = (ids[j], ids[(j + 1) % 3]);
            if a == b {
                continue;
            }
            let key = (a.min(b), a.max(b));
            let code = (i * 3 + j) * 2 + usize::from(a > b);
            let Some(&mut (old, ref mut state)) = edges.get_mut(&key) else {
                edges.insert(key, (code, SINGLE));
                continue;
            };
            if *state != SINGLE {
                if *state != JOINED {
                    seams[*state as usize] = SINGLE;
                }
                continue;
            }
            let [p, q] = aligned(&faces[old / 6], old);
            let [u, v] = aligned(f, code);
            if same(p, u) && same(q, v) {
                let l = root(charts, old / 6);
                charts[l] = root(charts, i) as u32;
                *state = JOINED;
            } else {
                *state = len as u32;
                seams[len] = old as u32;
                seams[len + 1] = code as u32;
                len += 2;
            }
        }
    }
    for i in 0..charts.len() {
        charts[i] = root(charts, i) as u32;
    }
    let mut write = 0;
    for i in (0..len).step_by(2) {
        if seams[i] != SINGLE {
            seams[write] = seams[i];
            seams[write + 1] = seams[i + 1];
            write += 2;
        }
    }
    Some(faces.len() + write)
}

/// # Safety
/// Caller supplies n faces followed by space for n chart ids and up to
/// 3*n oriented half-edge ids. Each half-edge can participate at most once.
#[no_mangle]
pub unsafe extern "C" fn seam_topology(ptr: *const Face, out: *mut u32, n: usize) -> usize {
    let faces = unsafe { slice::from_raw_parts(ptr, n) };
    solve(faces, unsafe { slice::from_raw_parts_mut(out, 4 * n) }).unwrap_or(0)
}
