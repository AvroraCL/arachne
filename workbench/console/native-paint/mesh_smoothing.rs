//! Smooth authored polygon boundaries while keeping seam aliases and face orientation.

use crate::mesh_vectors::{cross, difference, dot, Point};

#[repr(C)]
#[derive(Clone, Copy, Default)]
pub struct Link {
    from: u32,
    to: u32,
    ordinal: u32,
    count: u32,
}

fn neighbors<'a>(
    edges: &[[u32; 2]],
    selected: &[u8],
    links: &'a mut [Link],
    keep_boundary: bool,
) -> &'a [Link] {
    let mut count = 0;
    for &[a, b] in edges {
        if a == b {
            continue;
        }
        for (from, to) in [(a, b), (b, a)] {
            if selected[from as usize] != 0 {
                links[count] = Link {
                    from,
                    to,
                    ordinal: count as u32,
                    count: 1,
                };
                count += 1;
            }
        }
    }
    let links = &mut links[..count];
    links.sort_unstable_by_key(|link| (link.from, link.to, link.ordinal));
    let mut unique = 0;
    for index in 0..links.len() {
        let link = links[index];
        if unique > 0 && (links[unique - 1].from, links[unique - 1].to) == (link.from, link.to) {
            links[unique - 1].count += 1;
        } else {
            links[unique] = link;
            unique += 1;
        }
    }
    let links = &mut links[..unique];
    // Match the editor's first encounter order when summing a polygon fan.
    links.sort_unstable_by_key(|link| (link.from, link.ordinal));
    if !keep_boundary {
        return links;
    }
    let mut start = 0;
    let mut end = 0;
    while start < links.len() {
        let next = start + links[start..].partition_point(|link| link.from == links[start].from);
        if links[start..next].iter().all(|link| link.count == 2) {
            links.copy_within(start..next, end);
            end += next - start;
        }
        start = next;
    }
    &links[..end]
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
    let mut scratch = vec![Link::default(); edges.len() * 2];
    let links = neighbors(edges, selected, &mut scratch, keep_boundary);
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
