//! Nearest selected point in world coordinates or shortest path along real
//! polygon boundaries. Hidden triangulation diagonals are never shortcuts.
use super::super::Rows;
use super::{difference, dot, Edge, HashMap, HashSet, Point};
use std::cmp::Reverse;
use std::collections::BinaryHeap;

fn squared(a: Point, b: Point) -> f64 {
    let d = difference(a, b);
    dot(d, d)
}

fn build(points: &mut [(Point, u32)], axis: usize) {
    if points.len() <= 8 {
        return;
    }
    let mid = points.len() / 2;
    let (left, _, right) =
        points.select_nth_unstable_by(mid, |a, b| a.0[axis].total_cmp(&b.0[axis]));
    build(left, (axis + 1) % 3);
    build(right, (axis + 1) % 3);
}
// Break equal-distance ties by source ID, independent of HashMap iteration order.
fn nearest(points: &[(Point, u32)], query: Point, axis: usize, limit: (f64, u32)) -> (f64, u32) {
    let compare = |best, (p, id)| {
        let hit = (squared(p, query), id);
        if hit < best {
            hit
        } else {
            best
        }
    };
    if points.len() <= 8 {
        return points.iter().copied().fold(limit, compare);
    }
    let (left, rest) = points.split_at(points.len() / 2);
    let pivot = rest[0];
    let delta = query[axis] - pivot.0[axis];
    let (a, b) = if delta < 0. {
        (left, &rest[1..])
    } else {
        (&rest[1..], left)
    };
    let next = (axis + 1) % 3;
    let best = nearest(a, query, next, compare(limit, pivot));
    if delta * delta <= best.0 {
        nearest(b, query, next, best)
    } else {
        best
    }
}

pub(super) fn field(
    points: HashMap<u32, Point>,
    mut edges: Vec<Edge>,
    selected: &HashSet<u32>,
    connected: bool,
) -> HashMap<u32, (f64, u32)> {
    if !connected {
        let mut seeds: Vec<_> = selected.iter().map(|id| (points[id], *id)).collect();
        build(&mut seeds, 0);
        return points
            .iter()
            .map(|(&id, &p)| {
                (
                    id,
                    if selected.contains(&id) {
                        (0., id)
                    } else {
                        let (d, seed) = nearest(&seeds, p, 0, (f64::INFINITY, u32::MAX));
                        (d.sqrt(), seed)
                    },
                )
            })
            .collect();
    }
    // Resolve sparse authored IDs once. Distances and contiguous neighbour
    // ranges then scale with actual vertices, never the largest imported ID.
    let count = points.len();
    let mut slots = Rows {
        dense: vec![None; count],
        sparse: HashMap::new(),
    };
    let mut vertices = Vec::with_capacity(count);
    for (id, point) in points {
        slots.row(id, || vertices.len() as u32);
        vertices.push((id, point));
    }
    let mut starts = vec![0usize; count + 1];
    for id in edges.as_flattened_mut() {
        *id = slots.get(*id).unwrap();
        starts[*id as usize] += 1;
    }
    // Accumulate end offsets, then fill each range backwards to leave
    // its starting offset in place. The sentinel remains the total length.
    let mut total = 0;
    for end in &mut starts {
        total += *end;
        *end = total;
    }
    let mut links = vec![0; total];
    for [a, b] in edges {
        for (from, to) in [(a, b), (b, a)] {
            let at = &mut starts[from as usize];
            *at -= 1;
            links[*at] = to;
        }
    }
    let mut best = vec![None; count];
    let mut pinned = vec![false; count];
    let mut queue = BinaryHeap::new();
    for &id in selected {
        let row = slots.get(id).unwrap() as usize;
        pinned[row] = true;
        best[row] = Some((0., id));
        queue.push(Reverse((0u64, id, row)));
    }
    drop(slots);
    // Non-negative f64 values have the same order as their unsigned bit patterns.
    while let Some(Reverse((bits, seed, row))) = queue.pop() {
        let prev = f64::from_bits(bits);
        if best[row] != Some((prev, seed)) {
            continue;
        }
        for &other in &links[starts[row]..starts[row + 1]] {
            let other = other as usize;
            if pinned[other] {
                continue;
            }
            let d = prev + squared(vertices[row].1, vertices[other].1).sqrt();
            if best[other].is_none_or(|cost| (d, seed) < cost) {
                best[other] = Some((d, seed));
                queue.push(Reverse((d.to_bits(), seed, other)));
            }
        }
    }
    vertices
        .into_iter()
        .zip(best)
        .filter_map(|((id, _), cost)| cost.map(|value| (id, value)))
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn connected_ties_use_authored_ids_and_preserve_coincident_seeds() {
        let high = u32::MAX - 1;
        let nodes = HashMap::from([
            (high, [-1., 0., 0.]),
            (1, [0.; 3]),
            (5, [1., 0., 0.]),
            (9, [1., 0., 0.]),
        ]);
        let edges = vec![[high, 1], [1, high], [1, 5], [5, 9]];
        let seeds = HashSet::from([high, 5, 9]);
        let along = field(nodes, edges, &seeds, true);
        assert_eq!(along[&1], (1., 5));
        for id in seeds {
            assert_eq!(along[&id], (0., id));
        }
    }

    #[test]
    fn connected_excludes_nearby_isolated_surfaces() {
        let nodes = HashMap::from([
            (0, [0.; 3]),
            (1, [1., 0., 0.]),
            (2, [1., 1., 0.]),
            (3, [0., 0., 0.1]),
        ]);
        let path = vec![[0, 1], [1, 2]];
        let seeds = HashSet::from([0]);
        let along = field(nodes.clone(), path, &seeds, true);
        let direct = field(nodes, Vec::new(), &seeds, false);
        assert_eq!(along[&2], (2., 0));
        assert!(!along.contains_key(&3));
        assert_eq!(direct[&3], (0.1, 0));
        assert_eq!(direct[&2], (2f64.sqrt(), 0));
    }
}
