//! Smooth authored polygon boundaries while keeping seam aliases and face orientation.

use crate::mesh_vectors::{cross, difference, dot, Point};

#[derive(Clone, Copy, Default, Debug, PartialEq)]
struct Link {
    from: u32,
    to: u32,
}

fn neighbors(edges: &[[u32; 2]], selected: &[u8], keep_boundary: bool) -> Vec<Link> {
    // Only selected origins need a fan. Count its directed edges, then
    // scatter backwards so each fan stays in first encounter order.
    let mut starts = vec![0usize; selected.len() + 1];
    for &[a, b] in edges {
        if a != b {
            for id in [a, b] {
                starts[id as usize] += usize::from(selected[id as usize] != 0);
            }
        }
    }
    let mut total = 0;
    for end in &mut starts {
        total += *end;
        *end = total;
    }
    let mut links = vec![Link::default(); total];
    for &[a, b] in edges.iter().rev() {
        if a == b {
            continue;
        }
        for (from, to) in [(a, b), (b, a)] {
            if selected[from as usize] != 0 {
                let end = &mut starts[from as usize];
                *end -= 1;
                links[*end] = Link { from, to };
            }
        }
    }
    // The source vertex serves as a generation stamp. Deduplicate in
    // place, preserving summation order even on high-valence poles.
    let mut seen = vec![(u32::MAX, 0usize); selected.len()];
    let mut unique = 0;
    for fan in starts.windows(2) {
        let begin = unique;
        for index in fan[0]..fan[1] {
            let link = links[index];
            let entry = &mut seen[link.to as usize];
            if entry.0 != link.from {
                *entry = (link.from, 1);
                links[unique] = link;
                unique += 1;
            } else {
                entry.1 += 1;
            }
        }
        if keep_boundary
            && links[begin..unique]
                .iter()
                .any(|link| seen[link.to as usize].1 != 2)
        {
            unique = begin;
        }
    }
    links.truncate(unique);
    links
}

fn face_normal(points: &[Point], face: [u32; 3]) -> Point {
    let [a, b, c] = face.map(|id| points[id as usize]);
    cross(difference(b, a), difference(c, a))
}

pub(super) struct Settings {
    pub factor: f64,
    pub iterations: usize,
    pub axes: u32,
    pub keep_boundary: bool,
}

/// Apply Jacobi iterations to selected vertices and check the rounded result.
pub(super) fn smooth_model_vertices(
    positions: &[Point],
    selected: &[u8],
    edges: &[[u32; 2]],
    triangles: &[[u32; 3]],
    Settings {
        factor,
        iterations,
        axes,
        keep_boundary,
    }: Settings,
) -> Option<Vec<Point>> {
    let links = neighbors(edges, selected, keep_boundary);
    let mut current = positions.to_vec();
    let mut next = positions.to_vec();

    for _ in 0..iterations {
        for fan in links.chunk_by(|a, b| a.from == b.from) {
            let id = fan[0].from as usize;
            let mut sum = [0.0; 3];
            for link in fan {
                for (total, coordinate) in sum.iter_mut().zip(current[link.to as usize]) {
                    *total += coordinate;
                }
            }
            let reciprocal = 1.0 / fan.len() as f64;
            let before = current[id];
            next[id] = core::array::from_fn(|axis| {
                if axes & (1 << axis) != 0 {
                    before[axis] + factor * (sum[axis] * reciprocal - before[axis])
                } else {
                    before[axis]
                }
            });
        }
        core::mem::swap(&mut current, &mut next);
    }
    for fan in links.chunk_by(|a, b| a.from == b.from) {
        let point = &mut current[fan[0].from as usize];
        *point = point.map(|value| f64::from(value as f32));
    }
    for &face in triangles {
        if !face
            .iter()
            .any(|&id| current[id as usize] != positions[id as usize])
        {
            continue;
        }
        let original = face_normal(positions, face);
        let area = dot(original, original);
        if area == 0.0 {
            continue;
        }
        let updated = face_normal(&current, face);
        if dot(updated, original) <= 0.0 || dot(updated, updated) < area * 1e-12 {
            return None;
        }
    }
    Some(current)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn fan_order_matches_first_incidence_in_both_edge_directions() {
        let edges = [[3, 0], [1, 0], [3, 1], [0, 3], [0, 2], [1, 1], [0, 1]];
        let links = neighbors(&edges, &[1, 1, 0, 0], false);
        let pairs: Vec<_> = links.iter().map(|e| (e.from, e.to)).collect();
        assert_eq!(pairs, [(0, 3), (0, 1), (0, 2), (1, 0), (1, 3)]);
    }

    #[test]
    fn boundary_filter_skips_entire_open_and_nonmanifold_fans() {
        let edges = [
            [1, 0],
            [1, 2],
            [0, 1],
            [2, 1],
            [0, 3],
            [3, 2],
            [2, 3],
            [2, 3],
        ];
        let links = neighbors(&edges, &[1; 4], true);
        let pairs: Vec<_> = links.iter().map(|e| (e.from, e.to)).collect();
        assert_eq!(pairs, [(1, 0), (1, 2)]);
        assert!(neighbors(&edges, &[0; 4], false).is_empty());
    }
}
