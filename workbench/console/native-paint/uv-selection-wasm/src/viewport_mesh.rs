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

/// # Safety
/// Positions and welds have vertices rows. Triangles has n triples. Out
/// reserves three disjoint pairs per triangle, also used for sorting.
#[no_mangle]
pub unsafe extern "C" fn viewport_crease_edges(
    positions: *const [f64; 3],
    welds: *const u32,
    vertices: usize,
    triangles: *const [u32; 3],
    n: usize,
    threshold: f64,
    out: *mut [u32; 2],
) -> usize {
    use crate::mesh_vectors::{cross, difference, dot};

    let points = unsafe { slice::from_raw_parts(positions, vertices) };
    let aliases = unsafe { slice::from_raw_parts(welds, vertices) };
    let tris = unsafe { slice::from_raw_parts(triangles, n) };
    let dst = unsafe { slice::from_raw_parts_mut(out, 3 * n) };
    if tris.iter().flatten().any(|&i| i as usize >= vertices)
        || aliases.iter().any(|&i| i as usize >= vertices)
    {
        return usize::MAX;
    }

    let edges = |tri: &[u32; 3]| {
        let [a, b, c] = tri.map(|i| aliases[i as usize]);
        [(a, b), (b, c), (c, a)].map(|(a, b)| (a.min(b) as usize, a.max(b)))
    };
    let mut starts = vec![0usize; vertices + 1];
    for tri in tris {
        for (a, b) in edges(tri) {
            if a != b as usize {
                starts[a] += 1;
            }
        }
    }
    let mut end = 0;
    for offset in &mut starts {
        end += *offset;
        *offset = end;
    }
    for (face, tri) in tris.iter().enumerate() {
        for (side, (a, b)) in edges(tri).into_iter().enumerate() {
            if a != b as usize {
                starts[a] -= 1;
                dst[starts[a]] = [b, (3 * face + side) as u32];
            }
        }
    }

    let normal = |side: u32| {
        let [a, b, c] = tris[side as usize / 3].map(|i| points[i as usize]);
        let v = cross(difference(c, a), difference(b, a));
        let length = dot(v, v).sqrt();
        if length > 1e-12 {
            v.map(|x| x / length)
        } else {
            [0.0; 3]
        }
    };
    // A seam can have different local indices on each side. Mark the
    // earliest original occurrence to preserve orientation and draw order.
    let mut keep = vec![0u8; n];
    for range in starts.windows(2) {
        let row = &mut dst[range[0]..range[1]];
        row.sort_unstable();
        for group in row.chunk_by(|a, b| a[0] == b[0]) {
            let side = group[0][1];
            if group.len() != 2 || dot(normal(side), normal(group[1][1])) < threshold {
                keep[side as usize / 3] |= 1 << (side % 3);
            }
        }
    }
    let mut used = 0;
    for (tri, mask) in tris.iter().zip(keep) {
        for side in 0..3 {
            if mask & (1 << side) != 0 {
                dst[used] = [tri[side], tri[(side + 1) % 3]];
                used += 1;
            }
        }
    }
    2 * used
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
    fn crease_edges_use_original_seam_rows_and_keep_winding_changes() {
        let p = [
            [0., 0., 0.],
            [1., 0., 0.],
            [0., 1., 0.],
            [1., 0., 0.],
            [1., 1., 0.],
            [0., 1., 0.],
        ];
        let welds = [0, 1, 2, 1, 4, 2];
        let draw = |triangles: &[[u32; 3]]| {
            let mut pairs = vec![[0u32; 2]; triangles.len() * 3];
            let used = unsafe {
                viewport_crease_edges(
                    p.as_ptr(),
                    welds.as_ptr(),
                    p.len(),
                    triangles.as_ptr(),
                    triangles.len(),
                    1f64.to_radians().cos(),
                    pairs.as_mut_ptr(),
                )
            };
            assert!(used <= pairs.len() * 2);
            pairs.truncate(used / 2);
            pairs
        };
        let flat = [[0, 1, 2], [3, 4, 5]];
        assert_eq!(draw(&flat), [[0, 1], [2, 0], [3, 4], [4, 5]]);
        assert_eq!(
            draw(&[[0, 1, 2], [5, 4, 3]]),
            [[0, 1], [1, 2], [2, 0], [5, 4], [4, 3]]
        );
        assert_eq!(
            draw(&[[0, 1, 2], [3, 4, 5], [3, 4, 5]]),
            [[0, 1], [1, 2], [2, 0]]
        );
        assert!(draw(&[[1, 3, 1]]).is_empty());
    }

    #[test]
    fn crease_edges_reject_bad_indices_before_writing() {
        let p = [[0.; 3]; 3];
        for (welds, t) in [([0, 1, 2], [0, 3, 2]), ([0, u32::MAX, 2], [0, 1, 2])] {
            let mut out = [[99; 2]; 3];
            let used = unsafe {
                viewport_crease_edges(p.as_ptr(), welds.as_ptr(), 3, &t, 1, 0.99, out.as_mut_ptr())
            };
            assert_eq!(used, usize::MAX);
            assert_eq!(out, [[99; 2]; 3]);
        }
    }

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
        model_origin_groups(
            edges.as_ptr(),
            edges.len(),
            groups.as_mut_ptr(),
            groups.len(),
        )
    });
    assert_eq!(groups, [0, 0, 0, 3, 4, 3]);
}

/// Associate loose endpoints with unambiguous logical surface vertices on the
/// same object. Multiple UV rows are fine; distinct coincident shells are not.
/// Unmatched endpoints receive IDs outside the surface range.
/// # Safety
/// Both arrays contain surface_count + wire_count rows. The last wire_count
/// IDs are writable, and do not overlap the read-only coordinates.
#[no_mangle]
pub unsafe extern "C" fn model_wire_sources(
    coordinates: *const [f64; 3],
    sources: *mut i32,
    surface_count: usize,
    wire_count: usize,
) -> bool {
    use std::collections::HashMap;
    let count = surface_count + wire_count;
    let points = unsafe { slice::from_raw_parts(coordinates, count) };
    let ids = unsafe { slice::from_raw_parts_mut(sources, count) };
    let (surface, wire) = ids.split_at_mut(surface_count);
    let key = |p: [f64; 3]| p.map(|x| if x == 0.0 { 0 } else { (x as f32).to_bits() });
    let mut bindings = HashMap::with_capacity(wire_count);
    for &p in &points[surface_count..] {
        bindings.insert(key(p), None);
    }
    let mut last = -1;
    for (&p, &id) in points.iter().zip(surface.iter()) {
        last = last.max(id);
        if let Some(slot) = bindings.get_mut(&key(p)) {
            *slot = Some(match *slot {
                Some(prev) if prev != id => -1,
                _ => id,
            });
        }
    }
    if wire_count > (i32::MAX as i64 - last as i64) as usize {
        return false;
    }
    for (&p, out) in points[surface_count..].iter().zip(wire) {
        *out = match bindings[&key(p)] {
            Some(id) if id >= 0 => id,
            _ => {
                last += 1;
                last
            }
        };
    }
    true
}

#[test]
fn loose_bindings_respect_seams_and_ambiguous_coincident_points() {
    let points = [
        [1.; 3], [1.; 3], [2.; 3], [2.; 3], [1.; 3], [2.; 3], [3.; 3],
    ];
    let mut ids = [8, 8, 2, 5, -1, -1, -1];
    assert!(unsafe { model_wire_sources(points.as_ptr(), ids.as_mut_ptr(), 4, 3) });
    assert_eq!(ids, [8, 8, 2, 5, 8, 9, 10]);
}
