//! Nearest selected point in world coordinates or shortest path along real
//! polygon boundaries. Hidden triangulation diagonals are never shortcuts.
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
    points: &HashMap<u32, Point>,
    faces: &[Vec<Edge>],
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
    let mut graph: HashMap<u32, Vec<(u32, f64)>> = HashMap::new();
    for &[a, b] in faces.iter().flatten() {
        let length = squared(points[&a], points[&b]).sqrt();
        graph.entry(a).or_default().push((b, length));
        graph.entry(b).or_default().push((a, length));
    }
    let mut distances = HashMap::new();
    let mut queue = BinaryHeap::new();
    for &id in selected {
        distances.insert(id, (0., id));
        queue.push(Reverse((0u64, id, id)));
    }
    // Non-negative f64 values have the same order as their unsigned bit patterns.
    while let Some(Reverse((bits, seed, id))) = queue.pop() {
        let prev = f64::from_bits(bits);
        if (prev, seed) != distances[&id] {
            continue;
        }
        for &(other, w) in graph.get(&id).into_iter().flatten() {
            let d = prev + w;
            if !selected.contains(&other)
                && distances.get(&other).is_none_or(|&best| (d, seed) < best)
            {
                distances.insert(other, (d, seed));
                queue.push(Reverse((d.to_bits(), seed, other)));
            }
        }
    }
    distances
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn connected_excludes_nearby_isolated_surfaces() {
        let nodes = HashMap::from([
            (0, [0.; 3]),
            (1, [1., 0., 0.]),
            (2, [1., 1., 0.]),
            (3, [0., 0., 0.1]),
        ]);
        let path = vec![vec![[0, 1], [1, 2]]];
        let seeds = HashSet::from([0]);
        let along = field(&nodes, &path, &seeds, true);
        let direct = field(&nodes, &path, &seeds, false);
        assert_eq!(along[&2], (2., 0));
        assert!(!along.contains_key(&3));
        assert_eq!(direct[&3], (0.1, 0));
        assert_eq!(direct[&2], (2f64.sqrt(), 0));
    }
}
