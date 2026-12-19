//! Temporary index buffers only. Never rewrite GLB vertex or face ids.
use std::slice;

/// # Safety
/// triangles contains n triples. out has room for 6*n disjoint u32s.
#[no_mangle]
pub unsafe extern "C" fn viewport_edges(
    triangles: *const [u32; 3],
    n: usize,
    vertices: usize,
    out: *mut u32,
) -> usize {
    let tris = unsafe { slice::from_raw_parts(triangles, n) };
    let dst = unsafe { slice::from_raw_parts_mut(out, 6 * n) };
    let mut starts = vec![0usize; vertices + 1];
    let edges = |&[a, b, c]: &[u32; 3]| {
        [(a, b), (b, c), (c, a)].map(|(a, b)| (a.min(b) as usize, a.max(b)))
    };
    for t in tris {
        for (a, b) in edges(t) {
            if b as usize >= vertices {
                return usize::MAX;
            }
            starts[a] += 1;
        }
    }
    let mut total = 0;
    for end in &mut starts {
        total += *end;
        *end = total;
    }
    // Fill buckets backwards. Their ends become starts. Sort locally so even
    // a high-valence fan never needs quadratic scans or a hash per edge.
    let mut neighbors = vec![0u32; 3 * n];
    for t in tris {
        for (a, b) in edges(t) {
            starts[a] -= 1;
            neighbors[starts[a]] = b;
        }
    }
    let mut used = 0;
    for a in 0..vertices {
        let row = &mut neighbors[starts[a]..starts[a + 1]];
        row.sort_unstable();
        let mut last = a as u32;
        for &b in row.iter() {
            if b != last {
                dst[used] = a as u32;
                dst[used + 1] = b;
                used += 2;
                last = b;
            }
        }
    }
    used
}

fn root(ids: &mut [u32], mut i: usize) -> usize {
    while ids[i] as usize != i {
        ids[i] = ids[ids[i] as usize];
        i = ids[i] as usize;
    }
    i
}

/// Collapse only connected corners in the same cell. Separate shells, UV
/// splits and hard-normal islands cannot weld through proximity.
/// # Safety
/// p has vertices positions and t has n disjoint, writable triangles.
#[no_mangle]
pub unsafe extern "C" fn viewport_lod(
    p: *const [f32; 3],
    vertices: usize,
    t: *mut [u32; 3],
    n: usize,
) -> usize {
    let points = unsafe { slice::from_raw_parts(p, vertices) };
    let tris = unsafe { slice::from_raw_parts_mut(t, n) };
    let mut lo = [f32::INFINITY; 3];
    let mut hi = [f32::NEG_INFINITY; 3];
    for p in points {
        for k in 0..3 {
            if !p[k].is_finite() {
                return 0;
            }
            lo[k] = lo[k].min(p[k]);
            hi[k] = hi[k].max(p[k]);
        }
    }
    let size = (0..3).map(|k| hi[k] - lo[k]).fold(0f32, f32::max);
    if !size.is_finite() || size <= 0. {
        return 0;
    }
    let cell: Vec<_> = points
        .iter()
        .map(|p| {
            (0..3).fold(0u32, |v, k| {
                v * 256 + (((p[k] - lo[k]) / size * 160.).round() as u32)
            })
        })
        .collect();
    let mut ids: Vec<_> = (0..vertices as u32).collect();
    for &[a, b, c] in tris.iter() {
        if a.max(b).max(c) as usize >= vertices {
            return 0;
        }
        for (u, v) in [(a, b), (b, c), (c, a)] {
            if cell[u as usize] == cell[v as usize] {
                let (x, y) = (root(&mut ids, u as usize), root(&mut ids, v as usize));
                ids[x.max(y)] = x.min(y) as u32;
            }
        }
    }
    let mut used = 0;
    for i in 0..n {
        let [a, b, c] = tris[i].map(|v| root(&mut ids, v as usize) as u32);
        if a != b && b != c && a != c {
            tris[used] = [a, b, c];
            used += 1;
        }
    }
    used
}
