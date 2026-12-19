//! Render-only corner normals. Join fans across UV seams, never at a lone vertex.
use super::surface_cache::Plans;
use std::{cell::RefCell, collections::HashMap};
type Edge = [usize; 4];
thread_local! {
    static LINKS: RefCell<Plans<Vec<u32>, Vec<Edge>>> = const { RefCell::new(Plans::new(12<<20)) };
}

use crate::mesh_vectors::{cross, difference as sub, dot, unit, Point};
use crate::model_weld::position_aliases;

fn root(parent: &mut [usize], mut i: usize) -> usize {
    while parent[i] != i {
        parent[i] = parent[parent[i]];
        i = parent[i];
    }
    i
}

/// # Safety
/// Input and output point to disjoint buffers of `count` corners.
#[no_mangle]
pub unsafe extern "C" fn shade_mesh_corners(
    input: *const Point,
    output: *mut [f32; 3],
    count: usize,
    degrees: f64,
) {
    let points = std::slice::from_raw_parts(input, count);
    let normals = std::slice::from_raw_parts_mut(output, count);
    let faces: Vec<_> = points
        .chunks_exact(3)
        .map(|p| unit(cross(sub(p[1], p[0]), sub(p[2], p[0]))))
        .collect();
    if degrees < 0.0 {
        for (tri, n) in normals.chunks_exact_mut(3).zip(faces) {
            tri.fill(n.map(|x| x as f32));
        }
        return;
    }
    let threshold = degrees.to_radians().cos() - 1e-10;
    let mut parents: Vec<_> = (0..count).collect();
    // A third incident face makes the edge non-manifold. Keep it sharp.
    let mut aliases = vec![0; count];
    position_aliases(points, &mut aliases);
    for (tri, n) in aliases.chunks_exact_mut(3).zip(&faces) {
        if *n == [0.; 3] {
            tri.fill(u32::MAX);
        }
    }
    let links = LINKS.with(|cache| cache.borrow_mut().get(aliases, adjacency));
    for &[a, b, c, d] in links.iter() {
        if dot(faces[a / 3], faces[c / 3]) < threshold {
            continue;
        }
        for (i, j) in [(a, c), (b, d)] {
            let x = root(&mut parents, i);
            let y = root(&mut parents, j);
            parents[x] = y;
        }
    }
    // Corner angles prevent triangulation diagonals biasing the result.
    // Compress fan sums to one double-precision vector per welded fan.
    for i in 0..count {
        parents[i] = root(&mut parents, i);
    }
    let mut group = vec![usize::MAX; count];
    let mut sums = Vec::new();
    for i in &mut parents {
        if group[*i] == usize::MAX {
            group[*i] = sums.len();
            sums.push([0.; 3]);
        }
        *i = group[*i];
    }
    drop(group);
    for (face, p) in points.chunks_exact(3).enumerate() {
        let n = faces[face];
        for i in 0..3 {
            let a = sub(p[(i + 1) % 3], p[i]);
            let b = sub(p[(i + 2) % 3], p[i]);
            let angle = dot(cross(a, b), n).atan2(dot(a, b));
            let sum = &mut sums[parents[face * 3 + i]];
            for axis in 0..3 {
                sum[axis] += n[axis] * angle;
            }
        }
    }
    for n in &mut sums {
        *n = unit(*n);
    }
    for (i, out) in normals.iter_mut().enumerate() {
        let n = sums[parents[i]];
        *out = if n == [0.0; 3] { faces[i / 3] } else { n }.map(|x| x as f32);
    }
}

fn adjacency(aliases: &Vec<u32>) -> (Vec<Edge>, usize) {
    let mut edges = HashMap::new();
    for (face, keys) in aliases.chunks_exact(3).enumerate() {
        if keys[0] == u32::MAX {
            continue;
        }
        for i in 0..3 {
            let j = (i + 1) % 3;
            let (a, b) = if keys[i] < keys[j] { (i, j) } else { (j, i) };
            let pair = (face * 3 + a, face * 3 + b);
            edges
                .entry((keys[a], keys[b]))
                .and_modify(|entry: &mut (_, Option<_>)| {
                    entry.1 = Some(if entry.1.is_some() { entry.0 } else { pair });
                })
                .or_insert((pair, None));
        }
    }
    let links: Vec<_> = edges
        .into_values()
        .filter_map(|((a, b), other)| {
            let (c, d) = other?;
            (a != c).then_some([a, b, c, d])
        })
        .collect();
    let bytes = aliases.capacity() * 4 + links.capacity() * std::mem::size_of::<Edge>();
    (links, bytes)
}
