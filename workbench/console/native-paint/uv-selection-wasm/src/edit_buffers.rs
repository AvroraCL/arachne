//! GLB edit buffers. Preserve the first accessor index as the topological
//! identity, without stringifying positions or merging split UV corners.
use crate::mesh_vectors::{cross, difference, dot, Point};
use std::{collections::HashMap, slice};

/// # Safety
/// Caller supplies count initialized positions and count disjoint output IDs.
#[no_mangle]
pub unsafe extern "C" fn edit_vertex_ids(p: *const Point, out: *mut u32, count: usize) -> bool {
    let points = unsafe { slice::from_raw_parts(p, count) };
    let ids = unsafe { slice::from_raw_parts_mut(out, count) };
    let mut seen = HashMap::with_capacity(count);
    for (i, (&point, id)) in points.iter().zip(ids).enumerate() {
        if !point.iter().all(|x| x.is_finite()) {
            return false;
        }
        let key = point.map(|x| if x == 0. { 0 } else { x.to_bits() });
        *id = *seen.entry(key).or_insert(i as u32);
    }
    true
}

/// # Safety
/// Input holds three rows per triangle (xyz, normal, uv, normal present).
/// The output holds eight floats per corner in separate GLB attribute planes.
#[no_mangle]
pub unsafe extern "C" fn edit_triangles(
    input: *const [[f64; 9]; 3],
    out: *mut f32,
    triangles: usize,
) -> u32 {
    let faces = unsafe { slice::from_raw_parts(input, triangles) };
    let output = unsafe { slice::from_raw_parts_mut(out, triangles * 24) };
    let (pos, rest) = output.split_at_mut(triangles * 9);
    let (norm, uv) = rest.split_at_mut(triangles * 9);
    for (t, face) in faces.iter().enumerate() {
        let [a, b, c] = face.map(|v| [v[0], v[1], v[2]]);
        let normal = cross(difference(b, a), difference(c, a));
        let length = dot(normal, normal);
        if length < 1e-26 {
            return 1;
        }
        let factor = 1. / length.sqrt();
        for (j, row) in face.iter().enumerate() {
            let i = 3 * t + j;
            for k in 0..3 {
                pos[3 * i + k] = row[k] as f32;
                norm[3 * i + k] = if row[8] != 0. {
                    row[k + 3]
                } else {
                    normal[k] * factor
                } as f32;
            }
            uv[2 * i] = row[6] as f32;
            uv[2 * i + 1] = row[7] as f32;
        }
    }
    if output.iter().all(|v| v.is_finite()) {
        0
    } else {
        2
    }
}

/// Validate the source before emitting shared-index copies. Never weld UV or
/// split-normal rows, even when the geometric positions are equal.
///
/// # Safety
/// xyz has vertices rows. indices has copies * faces rows, the first faces
/// initialized by the host. Both are aligned, non-overlapping allocations.
#[no_mangle]
pub unsafe extern "C" fn edit_repeat_indices(
    xyz: *const [f32; 3],
    vertices: usize,
    indices: *mut [u32; 3],
    faces: usize,
    copies: usize,
    mirror: bool,
) -> u32 {
    if faces == 0
        || copies == 0
        || vertices.checked_mul(copies).is_none()
        || faces.checked_mul(copies).is_none()
    {
        return 2;
    }
    let points = unsafe { slice::from_raw_parts(xyz, vertices) };
    let rows = unsafe { slice::from_raw_parts_mut(indices, faces * copies) };
    let (source, rest) = rows.split_at_mut(faces);
    for tri in source.iter() {
        if tri.iter().any(|&i| i as usize >= vertices) {
            return 2;
        }
        let [a, b, c] = tri.map(|i| points[i as usize].map(f64::from));
        let n = cross(difference(b, a), difference(c, a));
        let d = dot(n, n);
        if !d.is_finite() {
            return 2;
        }
        if d < 1e-26 {
            return 1;
        }
    }
    for (j, chunk) in rest.chunks_exact_mut(faces).enumerate() {
        let base = ((j + 1) * vertices) as u32;
        for (src, dst) in source.iter().zip(chunk) {
            *dst = src.map(|i| i + base);
            if mirror {
                dst.reverse();
            }
        }
    }
    0
}

// One row contains the polygon size, atlas cell (x,y,width), and up to
// four XYZ corners. Keep the projection in f64 through the final UV fit.
fn project_edit_face(row: &mut [f64; 16], size: f64, flip_v: bool) -> bool {
    let count = row[0] as usize;
    if !(3..=4).contains(&count) || !row[..4 + count * 3].iter().all(|x| x.is_finite()) {
        return false;
    }
    let points = row[4..4 + count * 3].as_chunks::<3>().0;
    let edge = difference(points[1], points[0]);
    let third = difference(points[2], points[0]);
    let mut normal = cross(edge, third);
    if count == 4 {
        let second = cross(third, difference(points[3], points[0]));
        normal = std::array::from_fn(|i| normal[i] + second[i]);
    }
    let length = dot(normal, normal);
    if length < 1e-26 || !length.is_finite() {
        return false;
    }
    let normal_scale = 1. / length.sqrt();
    let edge_scale = 1. / dot(edge, edge).sqrt();
    if !edge_scale.is_finite() {
        return false;
    }
    let u = edge.map(|x| x * edge_scale);
    let mut v = cross(normal.map(|x| x * normal_scale), u);
    if flip_v {
        v = v.map(|x| -x);
    }
    let mut uv = [[0.; 2]; 4];
    let mut min = [f64::INFINITY; 2];
    let mut max = [f64::NEG_INFINITY; 2];
    for (out, &p) in uv.iter_mut().zip(points) {
        *out = [dot(p, u), dot(p, v)];
        for i in 0..2 {
            min[i] = min[i].min(out[i]);
            max[i] = max[i].max(out[i]);
        }
    }
    let width = row[3];
    let gap = 0.125f64.min(width * 0.25);
    let span = (max[0] - min[0]).max(max[1] - min[1]).max(1e-15);
    let scale = (width - 2. * gap) / size / span;
    for (i, pair) in uv[..count].iter().enumerate() {
        for axis in 0..2 {
            row[4 + i * 2 + axis] = (pair[axis] - min[axis]) * scale + (row[1 + axis] + gap) / size;
        }
    }
    true
}

/// # Safety
/// The buffer holds count writable, initialized 16-word rows. Each row
/// returns a zero corner count if the original polygon path is required.
#[no_mangle]
pub unsafe extern "C" fn project_edit_faces(
    buffer: *mut [f64; 16],
    count: usize,
    size: f64,
    flip_v: bool,
) {
    for row in unsafe { slice::from_raw_parts_mut(buffer, count) } {
        if !project_edit_face(row, size, flip_v) {
            row[0] = 0.;
        }
    }
}

#[test]
fn fit_thin_oblique_caps_and_skip_degenerate_faces() {
    let cap = [
        3., 4., 7., 1., 0., 0., 0., 3., 0., 4., 1.5, 1e-8, 2., 0., 0., 0.,
    ];
    let mut rows = [cap, cap, cap, cap];
    rows[1][11] = 0.;
    rows[2][0] = 0.; // A charted wall has its own coordinates.
    rows[3][0] = 4.;
    rows[3][14] = 1e-8;
    unsafe { project_edit_faces(rows.as_mut_ptr(), rows.len(), 128., false) };
    assert_eq!(rows[1][0], 0.);
    assert_eq!(rows[2][0], 0.);
    let low = 7.125 / 128.;
    let high = low + 1e-8 * (0.75 / 128. / 5.);
    let expected = [4.125 / 128., low, 4.875 / 128., low, 4.5 / 128., high];
    assert_eq!(&rows[0][4..10], &expected);
    assert_eq!(&rows[3][4..10], &expected);
    assert_eq!(&rows[3][10..12], &[expected[0], high]);
    let mut flipped = cap;
    assert!(project_edit_face(&mut flipped, 128., true));
    assert_eq!([flipped[5], flipped[7], flipped[9]], [high, high, low]);
}

/// Mark boundary half-edges in traversal order without allocating JS keys.
/// Each pair's second ID becomes a boundary flag. A reversed second visit
/// cancels the first; any other repeat is invalid winding or non-manifold.
///
/// # Safety
/// The buffer must hold count initialized, writable vertex ID pairs.
#[no_mangle]
pub unsafe extern "C" fn edit_boundary(edges: *mut [u32; 2], count: usize) -> bool {
    use std::collections::hash_map::Entry;
    let edges = unsafe { slice::from_raw_parts_mut(edges, count) };
    let mut seen = HashMap::with_capacity(count / 2);
    for i in 0..count {
        let [a, b] = edges[i];
        match seen.entry([a.min(b), a.max(b)]) {
            Entry::Vacant(entry) => {
                entry.insert(i);
                edges[i][1] = 1;
            }
            Entry::Occupied(entry) => {
                let first = &mut edges[*entry.get()];
                if first[1] == 0 || first[0] == a {
                    return false;
                }
                first[1] = 0;
                edges[i][1] = 0;
            }
        }
    }
    true
}

#[test]
fn ordered_half_edges_reject_winding_and_non_manifold_conflicts() {
    let valid = |edges: &mut [[u32; 2]]| unsafe { edit_boundary(edges.as_mut_ptr(), edges.len()) };
    let mut pair = [[3, 2], [2, 7], [7, 3], [7, 2], [2, 0], [0, 7]];
    assert!(valid(&mut pair));
    assert_eq!(pair.map(|e| e[1]), [1, 0, 1, 0, 1, 1]);
    assert!(!valid(&mut [[0, 4], [0, 4]]));
    assert!(!valid(&mut [[4, 0], [0, 4], [0, 4]]));
}

/// Select marked half-edges in one pass. Match the parent endpoints but
/// return the actual oriented IDs so both rails of a seam can survive.
///
/// # Safety
/// Buffer holds consecutive origin, seam, sharp and directed edge pairs.
/// The separate mask buffer holds one writable byte per directed edge.
#[no_mangle]
pub unsafe extern "C" fn edit_marked_edges(
    buffer: *mut [u32; 2],
    parents: usize,
    seams: usize,
    sharp: usize,
    count: usize,
    masks: *mut u8,
) -> usize {
    let pairs = unsafe { slice::from_raw_parts_mut(buffer, parents + seams + sharp + count) };
    let masks = unsafe { slice::from_raw_parts_mut(masks, count) };
    let (input, edges) = pairs.split_at_mut(parents + seams + sharp);
    let (origins, marks) = input.split_at(parents);
    let source: HashMap<_, _> = origins.iter().map(|&[id, parent]| (id, parent)).collect();
    let key = |[a, b]: [u32; 2]| [a.min(b), a.max(b)];
    let mut fields = HashMap::with_capacity(marks.len());
    for (i, &pair) in marks.iter().enumerate() {
        *fields.entry(key(pair)).or_insert(0u8) |= if i < seams { 1 } else { 2 };
    }
    let mut n = 0;
    for i in 0..edges.len() {
        let pair = edges[i];
        let original = pair.map(|v| *source.get(&v).unwrap_or(&v));
        if let Some(&mask) = fields.get(&key(original)) {
            edges[n] = pair;
            masks[n] = mask;
            n += 1;
        }
    }
    n
}

#[test]
fn marked_half_edges_follow_exact_origins_and_keep_orientation() {
    let mut pairs = [
        [10, 2],
        [11, 4], // origins
        [2, 4],
        [2, 0], // seams
        [4, 2],
        [4, 5], // sharp
        [10, 11],
        [11, 12],
        [11, 10],
        [2, 0],
        [5, 11],
        [4, 2],
    ];
    let mut masks = [0; 6];
    let n = unsafe { edit_marked_edges(pairs.as_mut_ptr(), 2, 2, 2, 6, masks.as_mut_ptr()) };
    assert_eq!(
        &pairs[6..6 + n],
        &[[10, 11], [11, 10], [2, 0], [5, 11], [4, 2]]
    );
    assert_eq!(&masks[..n], &[3, 3, 1, 2, 3]);
}

/// Accumulate one unnormalized fan normal per polygon, in face order.
/// Each polygon starts with its corner count followed by (id, x, y, z).
///
/// # Safety
/// The input has length initialized f64s. The disjoint vertex sums start
/// at zero and remain writable across all batches, including the last.
#[no_mangle]
pub unsafe extern "C" fn edit_weighted_normals(
    input: *const f64,
    length: usize,
    output: *mut Point,
    vertices: usize,
    last: bool,
) -> bool {
    let mut data = unsafe { slice::from_raw_parts(input, length) };
    let sums = unsafe { slice::from_raw_parts_mut(output, vertices) };
    let xyz = |p: &[f64; 4]| [p[1], p[2], p[3]];
    while let Some((&size, rest)) = data.split_first() {
        let n = size as usize;
        if n < 3 || n as f64 != size || n > rest.len() / 4 {
            return false;
        }
        let (face, tail) = rest.split_at(n * 4);
        data = tail;
        let corners = face.as_chunks::<4>().0;
        let origin = xyz(&corners[0]);
        let mut edge = difference(xyz(&corners[1]), origin);
        let mut normal = [0.; 3];
        for corner in &corners[2..] {
            let next = difference(xyz(corner), origin);
            let area = cross(edge, next);
            for i in 0..3 {
                normal[i] += area[i];
            }
            edge = next;
        }
        for c in corners {
            let id = c[0] as usize;
            if id >= vertices || id as f64 != c[0] {
                return false;
            }
            for i in 0..3 {
                sums[id][i] += normal[i];
            }
        }
    }
    if last {
        for n in sums {
            let length = dot(*n, *n).sqrt();
            if !length.is_finite() {
                return false;
            }
            if length > 0. {
                let scale = 1. / length;
                *n = n.map(|x| x * scale);
            }
        }
    }
    true
}

#[test]
fn weighted_normals_span_batches_and_reject_partial_polygons() {
    let quad = [
        4., 0., 0., 0., 0., 1., 1., 0., 0., 2., 1., 1., 0., 3., 0., 1., 0.,
    ];
    let side = [3., 0., 0., 0., 0., 4., 0., 0., 1., 1., 1., 0., 0.];
    let mut sums = [[0.; 3]; 5];
    let mut run = |data: &[f64], last| unsafe {
        edit_weighted_normals(
            data.as_ptr(),
            data.len(),
            sums.as_mut_ptr(),
            sums.len(),
            last,
        )
    };
    assert!(!run(&quad[..16], false));
    assert!(!run(
        &[3., 9., 1., 1., 1., 1., 1., 1., 1., 1., 1., 1., 1.],
        false
    ));
    assert!(run(&quad, false));
    assert!(run(&side, true));
    assert_eq!(sums[0], [0., 1. / 5f64.sqrt(), 2. / 5f64.sqrt()]);
    assert_eq!(sums[0], sums[1]);
    assert_eq!(sums[2], [0., 0., 1.]);
    assert_eq!(sums[4], [0., 1., 0.]);
}
