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
    // The caller reserves six output indices per face. Bucket the three
    // end points in the back half, then stream pairs from the front.
    // After consuming k ends we have written at most 2k entries, never
    // beyond the next unread end at 3n + k. No second 12 MB/Mface arena.
    let base = 3 * n;
    for t in tris {
        for (a, b) in edges(t) {
            starts[a] -= 1;
            dst[base + starts[a]] = b;
        }
    }
    let mut used = 0;
    for a in 0..vertices {
        let row = base + starts[a]..base + starts[a + 1];
        dst[row.clone()].sort_unstable();
        let mut last = a as u32;
        for i in row {
            let b = dst[i];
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
    unsafe { viewport_lod_bounds(p, vertices, t, n, std::ptr::null_mut(), 1) }
}

/// Also return the source AABB so preview copies and their highlights never
/// need another pass over the same positions to initialize frustum culling.
/// # Safety
/// Same inputs as viewport_lod. If non-null, bounds is a disjoint output
/// buffer for two triples. Bounds are valid only for a nonempty result.
#[no_mangle]
pub unsafe extern "C" fn viewport_lod_bounds(
    p: *const [f32; 3],
    vertices: usize,
    t: *mut [u32; 3],
    n: usize,
    bounds: *mut [f32; 3],
    copies: usize,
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
    if !bounds.is_null() {
        unsafe {
            bounds.write(lo);
            bounds.add(1).write(hi);
        }
    }
    // The original surface, every copy and its wire overlay are drawn in
    // the same frame. Cap only the transient copy preview, not ordinary
    // navigation. Bound geometric error to one cell per axis.
    let cells = match copies {
        0 | 1 => 160.,
        2 => 128.,
        _ => 112.,
    };
    let cell: Vec<_> = points
        .iter()
        .map(|p| {
            (0..3).fold(0u32, |v, k| {
                v * 256 + (((p[k] - lo[k]) / size * cells).round() as u32)
            })
        })
        .collect();
    let mut ids: Vec<_> = (0..vertices as u32).collect();
    // Any triangle with two corners in the same cell necessarily
    // collapses. Union only the matching edges, then discard that face
    // immediately. When all three match, two unions suffice.
    let mut kept = 0;
    for i in 0..n {
        let [a, b, c] = tris[i].map(|v| v as usize);
        if a.max(b).max(c) >= vertices {
            return 0;
        }
        let mut join = |u, v| {
            let (x, y) = (root(&mut ids, u), root(&mut ids, v));
            if x != y {
                ids[x.max(y)] = x.min(y) as u32;
            }
        };
        if cell[a] == cell[b] {
            join(a, b);
            if cell[a] == cell[c] {
                join(a, c);
            }
        } else if cell[b] == cell[c] {
            join(b, c);
        } else if cell[c] == cell[a] {
            join(c, a);
        } else {
            tris[kept] = tris[i];
            kept += 1;
        }
    }
    if kept == 0 {
        return 0;
    }
    // Each union links to a smaller id. One ascending pass therefore
    // resolves every parent, independent of triangle traversal order.
    for i in 0..vertices {
        ids[i] = ids[ids[i] as usize];
    }
    // Different cells can never share a root. All remaining faces
    // survive, including faces referencing vertices merged in later rows.
    for tri in &mut tris[..kept] {
        *tri = tri.map(|v| ids[v as usize]);
    }
    kept
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::BTreeSet;

    #[test]
    fn in_place_bucket_expansion_never_overwrites_pending_edges() {
        for step in [0, 1, 2, 3, 13] {
            let tris: Vec<_> = (0..4096u32)
                .map(|i| [i * step, i * step + 1, i * step + 2])
                .collect();
            let expected: Vec<_> = tris
                .iter()
                .flat_map(|&[a, b, c]| [[a, b], [b, c], [a, c]])
                .collect::<BTreeSet<_>>()
                .into_iter()
                .flatten()
                .collect();
            let mut out = vec![u32::MAX; tris.len() * 6];
            let n = unsafe { viewport_edges(tris.as_ptr(), tris.len(), 65536, out.as_mut_ptr()) };
            assert_eq!(&out[..n], expected.as_slice());
        }
    }

    #[test]
    fn retained_faces_follow_late_unions_and_source_bounds() {
        let p = [
            [0., 0., 0.],
            [0.001, 0., 0.],
            [0.002, 0., 0.],
            [1., 0., 0.],
            [0., 1., 0.],
            [-1., 0., 0.],
        ];
        let mut t = [[2, 3, 4], [0, 1, 2], [3, 1, 0], [4, 1, 3], [1, 3, 2]];
        let mut bounds = [[0.; 3]; 2];
        let kept = unsafe {
            viewport_lod_bounds(
                p.as_ptr(),
                p.len(),
                t.as_mut_ptr(),
                t.len(),
                bounds.as_mut_ptr(),
                2,
            )
        };
        assert_eq!(&t[..kept], &[[0, 3, 4], [4, 0, 3]]);
        assert_eq!(bounds, [[-1., 0., 0.], [1., 1., 0.]]);
    }
}

/// Each input index represents one selected topological vertex, after seam aliases.
/// # Safety
/// links contains n pairs, labels has room for count disjoint u32 values.
#[no_mangle]
pub unsafe extern "C" fn model_origin_groups(
    links: *const [u32; 2],
    n: usize,
    labels: *mut u32,
    count: usize,
) -> bool {
    let ids = slice::from_raw_parts_mut(labels, count);
    for (i, id) in ids.iter_mut().enumerate() {
        *id = i as u32;
    }
    for &[a, b] in slice::from_raw_parts(links, n) {
        if a as usize >= count || b as usize >= count {
            return false;
        }
        let x = root(ids, a as usize);
        let y = root(ids, b as usize);
        ids[x.max(y)] = x.min(y) as u32;
    }
    for i in 0..count {
        ids[i] = root(ids, i) as u32;
    }
    true
}

#[test]
fn individual_origins_keep_disconnected_and_isolated_picks() {
    let edges = [[2, 1], [3, 5], [0, 2]];
    let mut groups = [0; 6];
    assert!(unsafe {
        model_origin_groups(edges.as_ptr(), edges.len(), groups.as_mut_ptr(), groups.len())
    });
    assert_eq!(groups, [0, 0, 0, 3, 4, 3]);
}
