//! Resolve normals only in smooth fans reached by a newly welded, two-sided edge.
use std::collections::{BTreeSet, HashMap, HashSet};

type Normal = [f64; 3];
type Corner = (usize, usize);
type Edge = [usize; 2];
pub type Face = (usize, Vec<(usize, Option<Normal>)>);
#[derive(Default, serde::Serialize)]
pub struct Shading {
    pub normals: Vec<(usize, usize, Normal)>,
    pub sharp: Vec<Edge>,
}

fn unit(v: Normal) -> Option<Normal> {
    let len = v[0].hypot(v[1]).hypot(v[2]);
    (len > 1e-12).then(|| v.map(|x| x / len))
}

pub fn resolve(
    faces: &[Face],
    merges: &HashMap<usize, usize>,
    kept: &[(usize, Vec<usize>)],
    mark_sharp: bool,
    existing: &[Edge],
) -> Shading {
    let mut result = Shading::default();
    if merges.is_empty() || faces.is_empty() {
        return result;
    }
    let welded: HashSet<_> = merges.values().copied().collect();
    // A newly joined edge may have only one welded endpoint. Include the original
    // smooth fan around its other endpoint when blending corner normals.
    let mut fan_vertices = welded.clone();
    let mapped = |id: &usize| *merges.get(id).unwrap_or(id);
    for (_, corners) in faces {
        if corners.iter().any(|(id, _)| welded.contains(&mapped(id))) {
            fan_vertices.extend(corners.iter().map(|(id, _)| mapped(id)));
        }
    }
    let kept: HashMap<_, _> = kept.iter().map(|(id, v)| (*id, v)).collect();
    let existing: HashSet<_> = existing.iter().copied().collect();
    let mut edges = Vec::new();
    for (f, (id, verts)) in faces.iter().enumerate() {
        let indices = kept.get(id);
        let len = indices.map_or(verts.len(), |v| v.len());
        let at = |i| indices.map_or(i, |v| v[i]);
        for i in 0..len {
            let a = at(i);
            let b = at((i + 1) % len);
            let map = |j: usize| *merges.get(&verts[j].0).unwrap_or(&verts[j].0);
            let (x, y) = (map(a), map(b));
            if fan_vertices.contains(&x) || fan_vertices.contains(&y) {
                let mut edge = [x, y];
                edge.sort_unstable();
                edges.push((edge, [(f, a), (f, b)]));
            }
        }
    }
    let vertex = |(f, i): Corner| faces[f].1[i];
    // Match the former ordered edge table, including the original
    // face/corner order within each edge, without allocating a list per edge.
    edges.sort_unstable_by_key(|&(edge, side)| (edge, side[0]));
    let mut smooth = Vec::new();
    let mut seeds = BTreeSet::new();
    for sides in edges.chunk_by(|a, b| a.0 == b.0) {
        let &[(edge, left), (_, mut right)] = sides else {
            continue;
        };
        let old = |side: [Corner; 2]| {
            let mut ids = side.map(|c| vertex(c).0);
            ids.sort_unstable();
            ids
        };
        if existing.contains(&old(left)) || existing.contains(&old(right)) {
            continue;
        }
        // Require opposite winding, then align the two pairs of face corners.
        let start = vertex(left[0]).0;
        let end = vertex(right[1]).0;
        if merges.get(&start).unwrap_or(&start) != merges.get(&end).unwrap_or(&end) {
            continue;
        }
        right.reverse();
        let joined = old(left) != old(right);
        let mut split = false;
        let mut valid = true;
        for i in 0..2 {
            match (
                vertex(left[i]).1.and_then(unit),
                vertex(right[i]).1.and_then(unit),
            ) {
                (Some(a), Some(b)) => {
                    // Squared chord length tolerates float32 round-off in imported unit normals.
                    split |= (0..3).map(|k| (a[k] - b[k]).powi(2)).sum::<f64>() > 1e-8;
                }
                _ => valid = false,
            }
        }
        if !valid {
            continue;
        }
        if split && (!joined || mark_sharp) {
            if joined {
                result.sharp.push(edge);
            }
            continue;
        }
        if !mark_sharp {
            smooth.push((left, right));
            if joined && split {
                seeds.extend(left);
            }
        }
    }
    // Most welds do not join two distinct authored normal fans.
    if seeds.is_empty() {
        return result;
    }
    drop(edges);
    let mut links = HashMap::<Corner, Vec<Corner>>::new();
    for (left, right) in smooth {
        for i in 0..2 {
            links.entry(left[i]).or_default().push(right[i]);
            links.entry(right[i]).or_default().push(left[i]);
        }
    }
    let mut seen = HashSet::new();
    for seed in seeds {
        let mut stack = vec![seed];
        let mut fan = Vec::new();
        let mut sum = [0.; 3];
        while let Some(c) = stack.pop() {
            if !seen.insert(c) {
                continue;
            }
            fan.push(c);
            let n = unit(vertex(c).1.unwrap()).unwrap();
            for k in 0..3 {
                sum[k] += n[k];
            }
            stack.extend(links[&c].iter().copied());
        }
        if !fan.is_empty() {
            let n = unit(sum).unwrap_or_else(|| unit(vertex(seed).1.unwrap()).unwrap());
            for (f, i) in fan {
                result.normals.push((faces[f].0, i, n));
            }
        }
    }
    result
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn welded_corners_blend_or_stay_sharp_without_crossing_an_authored_split() {
        let z = Some([0., 0., 1.]);
        let y = Some([0., 1., 0.]);
        let faces = [
            (1, vec![(0, z), (1, z), (2, z)]),
            (2, vec![(4, y), (3, y), (5, y)]),
        ];
        let merges = HashMap::from([(3, 0), (4, 1)]);
        let blend = resolve(&faces, &merges, &[], false, &[]);
        assert_eq!(blend.normals.len(), 4);
        for (_, _, [x, y, z]) in blend.normals {
            assert_eq!(x, 0.);
            assert_eq!(y, z);
            assert!((y - std::f64::consts::FRAC_1_SQRT_2).abs() < 1e-12);
        }
        let sharp = resolve(&faces, &merges, &[], true, &[]);
        assert_eq!(sharp.sharp, [[0, 1]]);
        assert!(sharp.normals.is_empty());
        let marked = resolve(&faces, &merges, &[], false, &[[3, 4]]);
        assert!(marked.normals.is_empty());
    }
}
