//! Same-object face adjacency, original UV seams, and projection view choice.

use std::collections::hash_map::Entry;
use std::collections::HashMap;
use std::mem::MaybeUninit;
use std::slice::{from_raw_parts, from_raw_parts_mut};

type Point = [f64; 3];
type Triangle = [Point; 3];
type Texcoords = [[f64; 2]; 3];
type WeldedCorner = [i64; 3];

#[derive(Clone, Copy)]
struct FaceEdge {
    face: usize,
    corners: [usize; 2],
}

enum EdgePair {
    One(FaceEdge),
    Two(FaceEdge, FaceEdge),
    NonManifold,
}

fn welded(value: f64) -> i64 {
    let value = (value * 100_000.0).round_ties_even();
    if (-9223372036854775808.0..9223372036854775808.0).contains(&value) {
        value as i64
    } else {
        i64::MIN
    }
}

fn ordered_edges<P: Copy + Into<f64>>(points: &[[[P; 3]; 3]], objects: &[i32]) -> Vec<EdgePair> {
    let mut keys: HashMap<(i32, WeldedCorner, WeldedCorner), usize> = HashMap::with_capacity(points.len());
    let mut edges = Vec::with_capacity(points.len());
    for (face, (&triangle, &object)) in points.iter().zip(objects).enumerate() {
        let corners = triangle.map(|point| point.map(|value| welded(value.into())));
        for [a, b] in [[0, 1], [1, 2], [2, 0]] {
            if corners[a] == corners[b] {
                continue;
            }
            let ordered = if corners[a] < corners[b] { [a, b] } else { [b, a] };
            let edge = FaceEdge { face, corners: ordered };
            let [left, right] = ordered.map(|corner| corners[corner]);
            match keys.entry((object, left, right)) {
                Entry::Vacant(entry) => {
                    entry.insert(edges.len());
                    edges.push(EdgePair::One(edge));
                }
                Entry::Occupied(entry) => {
                    let pair = &mut edges[*entry.get()];
                    *pair = match *pair {
                        EdgePair::One(first) => EdgePair::Two(first, edge),
                        _ => EdgePair::NonManifold,
                    };
                }
            }
        }
    }
    // Iterating the vector preserves the first appearance of each edge.
    edges
}

#[derive(Default)]
pub(crate) struct LegacyEdges {
    pub(crate) pairs: Vec<[i32; 2]>,
    pub(crate) xyz: Vec<[[f32; 3]; 2]>,
    pub(crate) uv: Vec<[[f32; 2]; 4]>,
    pub(crate) seams: Vec<u8>,
    pub(crate) nonmanifold: usize,
}

pub(crate) fn legacy_edges(
    positions: &[[[f32; 3]; 3]], uv: &[[[f32; 2]; 3]], normals: &[[f32; 3]],
    objects: &[i32], materials: &[i16],
) -> LegacyEdges {
    let mut result = LegacyEdges::default();
    for edge in ordered_edges(positions, objects) {
        let (a, b) = match edge {
            EdgePair::One(_) => continue,
            EdgePair::Two(a, b) => (a, b),
            EdgePair::NonManifold => { result.nonmanifold += 1; continue; }
        };
        let [i, j] = [a.face, b.face];
        // Blender's Vector.dot rounds the products to float32 and sums them
        // in double precision. Preserve the sign on nearly perpendicular faces.
        let [x, y, z] = std::array::from_fn(|axis| f64::from(normals[i][axis] * normals[j][axis]));
        if i == j || x + y + z < 0.0 { continue; }
        let [a0, a1] = a.corners.map(|corner| uv[i][corner]);
        let [b0, b1] = b.corners.map(|corner| uv[j][corner]);
        let close = |left: [f32; 2], right: [f32; 2]| left.into_iter().zip(right)
            .all(|(a, b)| (a - b).abs() <= 1e-5 + 1e-5 * b.abs());
        result.pairs.push([i as i32, j as i32]);
        result.xyz.push(a.corners.map(|corner| positions[i][corner]));
        result.uv.push([a0, a1, b0, b1]);
        result.seams.push(u8::from(materials[i] != materials[j] || !close(a0, b0) || !close(a1, b1)));
    }
    result
}

fn uv_seam(a: FaceEdge, b: FaceEdge, uv: &[Texcoords]) -> bool {
    a.corners.into_iter().zip(b.corners).any(|(left, right)| {
        uv[a.face][left].into_iter().zip(uv[b.face][right])
            .any(|(a, b)| !((a - b).abs() <= 1e-5 + 1e-5 * b.abs()))
    })
}

pub(crate) fn adjacent<'a>(
    points: &[Triangle], uv: &'a [Texcoords], normals: &'a [Point], objects: &[i32], materials: &'a [i32],
) -> impl Iterator<Item = ([i32; 2], u8)> + 'a {
    ordered_edges(points, objects).into_iter().filter_map(move |edge| {
        let EdgePair::Two(a, b) = edge else { return None };
        let (i, j) = (a.face, b.face);
        let [x, y, z] = std::array::from_fn(|axis| normals[i][axis] * normals[j][axis]);
        if i == j || x + y + z < 0.0 { return None; }
        Some(([i as i32, j as i32], u8::from(materials[i] != materials[j] || uv_seam(a, b, uv))))
    })
}

/// Compute ordered adjacent face pairs and seam flags.
/// # Safety
/// All input buffers have face_count aligned entries. Both separate writable
/// outputs hold at least floor(face_count * 3 / 2) entries each.
#[no_mangle]
pub unsafe extern "C" fn arachne_registration_edges_v1(
    points: *const Triangle,
    uv: *const Texcoords,
    normals: *const Point,
    objects: *const i32,
    materials: *const i32,
    face_count: usize,
    pairs: *mut MaybeUninit<[i32; 2]>,
    seams: *mut MaybeUninit<u8>,
) -> usize {
    let (points, uv, normals, objects, materials, pairs, seams) = unsafe {
        (
            from_raw_parts(points, face_count),
            from_raw_parts(uv, face_count),
            from_raw_parts(normals, face_count),
            from_raw_parts(objects, face_count),
            from_raw_parts(materials, face_count),
            from_raw_parts_mut(pairs, face_count * 3 / 2),
            from_raw_parts_mut(seams, face_count * 3 / 2),
        )
    };
    let mut count = 0;
    for (pair, seam) in adjacent(points, uv, normals, objects, materials) {
        pairs[count].write(pair);
        seams[count].write(seam);
        count += 1;
    }
    count
}

#[derive(Clone, Copy, Default)]
struct Neighbors {
    faces: [usize; 3],
    count: usize,
}

pub(crate) fn choose_views(
    scores: &[f32],
    candidates: &[u8],
    view_count: usize,
    pairs: &[[i32; 2]],
    smooth: bool,
    margin: f32,
    choices: &mut [i16],
) -> bool {
    if view_count == 0 || view_count > i16::MAX as usize + 1 { return false; }
    for ((score, eligible), choice) in scores.chunks_exact(view_count)
        .zip(candidates.chunks_exact(view_count)).zip(choices.iter_mut())
    {
        if eligible.iter().all(|&value| value == 0) {
            *choice = -1;
            continue;
        }
        let mut best = 0;
        for view in 1..view_count {
            if !score[best].is_nan() && (score[view] > score[best] || score[view].is_nan()) {
                best = view;
            }
        }
        *choice = best as i16;
    }
    if !smooth {
        return true;
    }
    let mut neighbors = vec![Neighbors::default(); choices.len()];
    for &[a, b] in pairs {
        for (current, other) in [(a as usize, b as usize), (b as usize, a as usize)] {
            let Some(neighbor) = neighbors.get_mut(current) else { return false };
            let Some(slot) = neighbor.faces.get_mut(neighbor.count) else { return false };
            *slot = other;
            neighbor.count += 1;
        }
    }
    let mut votes = vec![0_u8; view_count];
    for _ in 0..2 {
        for (face, neighbor) in neighbors.iter().enumerate() {
            let current = choices[face];
            if current < 0 || neighbor.count == 0 {
                continue;
            }
            let start = face * view_count;
            let score = &scores[start..start + view_count];
            let eligible = &candidates[start..start + view_count];
            let threshold = score.iter().copied().fold(f32::NEG_INFINITY, f32::max) - margin;
            votes.fill(0);
            for &other in &neighbor.faces[..neighbor.count] {
                let vote = choices[other];
                if vote >= 0 {
                    votes[vote as usize] += 1;
                }
            }
            let mut best = None;
            for view in 0..view_count {
                if eligible[view] == 0 || !(score[view] >= threshold) {
                    continue;
                }
                if best.is_none_or(|b| votes[view] > votes[b] || (votes[view] == votes[b] && score[view] > score[b])) {
                    best = Some(view);
                }
            }
            let Some(best) = best else { return false };
            if votes[best] > votes[current as usize] {
                choices[face] = best as i16;
            }
        }
    }
    true
}

/// Select the initial view and optionally apply two in-order adjacency passes.
/// # Safety
/// Sources have face_count * view_count entries. Pairs contains pair_count
/// entries. Choices has face_count writable, initialized i16 slots.
#[no_mangle]
pub unsafe extern "C" fn arachne_choose_registration_views_v1(
    scores: *const f32,
    candidates: *const u8,
    face_count: usize,
    view_count: usize,
    pairs: *const [i32; 2],
    pair_count: usize,
    smooth: bool,
    margin: f32,
    choices: *mut i16,
) -> bool {
    if view_count == 0 || view_count > i16::MAX as usize + 1 {
        return false;
    }
    unsafe {
        choose_views(
            from_raw_parts(scores, face_count * view_count),
            from_raw_parts(candidates, face_count * view_count),
            view_count,
            from_raw_parts(pairs, pair_count),
            smooth,
            margin,
            from_raw_parts_mut(choices, face_count),
        )
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn edge_pairs_ignore_other_objects_and_preserve_uv_and_material_seams() {
        let a = [[0., 0., 0.], [1., 0., 0.], [0., 1., 0.]];
        let b = [[1., 0., 0.], [1., 1., 0.], [0., 1., 0.]];
        let points = [a, b, b];
        let uv = [a, b, b].map(|triangle| triangle.map(|[u, v, _]| [u, v]));
        let normals = [[0., 0., 1.]; 3];
        let materials = [0, 1, 1];
        let mut pairs = [MaybeUninit::uninit(); 4];
        let mut seams = [MaybeUninit::uninit(); 4];
        let objects = [0, 0, 1];
        let count = unsafe {
            arachne_registration_edges_v1(points.as_ptr(), uv.as_ptr(), normals.as_ptr(), objects.as_ptr(),
                materials.as_ptr(), points.len(), pairs.as_mut_ptr(), seams.as_mut_ptr())
        };
        assert_eq!(count, 1);
        assert_eq!(unsafe { pairs[0].assume_init() }, [0, 1]);
        assert_eq!(unsafe { seams[0].assume_init() }, 1);
        let left = FaceEdge { face: 0, corners: [2, 1] };
        let right = FaceEdge { face: 1, corners: [2, 0] };
        assert!(!uv_seam(left, right, &uv));
        let mut split = uv;
        split[1][0][0] -= 0.01;
        assert!(uv_seam(left, right, &split));
        assert!(!ordered_edges(&points, &[0, 0, 0]).iter().any(|edge| {
            matches!(edge, EdgePair::Two(first, second) if first.face == 0 || second.face == 0)
        }));
    }

    #[test]
    fn view_updates_respect_margin_and_keep_the_first_equal_score() {
        let scores = [0.90, 0.92, 0.94, 0.93, 0.55, 0.55, 0.0, 0.0];
        let candidates = [1, 1, 1, 1, 1, 1, 0, 0];
        let edges = [[0, 1], [1, 2]];
        let mut choices = [0; 4];
        assert!(choose_views(&scores, &candidates, 2, &edges, false, 0.08, &mut choices));
        assert_eq!(choices, [1, 0, 0, -1]);
        assert!(choose_views(&scores, &candidates, 2, &edges, true, 0.01, &mut choices));
        assert_eq!(choices, [1, 0, 0, -1]);
        assert!(choose_views(&scores, &candidates, 2, &edges, true, 0.08, &mut choices));
        assert_eq!(choices, [0, 0, 0, -1]);
    }

    #[test]
    fn legacy_edges_keep_welded_corner_order_and_measure_nonmanifold_groups() {
        let a = [[0., 0., 0.], [1., 0., 0.], [0., 1., 0.]];
        let b = [[1.000001, 0., 0.], [-0.0, 0., 0.], [0., -1., 0.]];
        let uv_a = [[0., 0.], [1., 0.], [0., 1.]];
        let uv_b = [[0.9, 0.], [0., 0.], [0.5, 1.]];
        let normals = [[0., 0., 1.]; 3];
        let both = legacy_edges(&[a, b], &[uv_a, uv_b], &normals[..2], &[0, 0], &[0, 0]);
        assert_eq!(both.pairs, [[0, 1]]);
        assert_eq!(both.xyz, [[a[0], a[1]]]);
        assert_eq!(both.uv, [[uv_a[0], uv_a[1], uv_b[1], uv_b[0]]]);
        assert_eq!(both.seams, [1]);
        assert_eq!(both.nonmanifold, 0);
        let three = legacy_edges(&[a, b, b], &[uv_a, uv_b, uv_b], &normals, &[0; 3], &[0; 3]);
        assert_eq!(three.nonmanifold, 1);
        assert!(three.pairs.iter().all(|pair| !pair.contains(&0)));
        let separate = legacy_edges(&[a, b], &[uv_a, uv_b], &normals[..2], &[0, 1], &[0, 0]);
        assert!(separate.pairs.is_empty());
        let c = std::f32::consts::FRAC_1_SQRT_2;
        let tangent = [[c, 1e-5, c], [c, -1e-5, -c]];
        let behind = legacy_edges(&[a, b], &[uv_a, uv_b], &tangent, &[0, 0], &[0, 0]);
        assert!(behind.pairs.is_empty());
    }
}
