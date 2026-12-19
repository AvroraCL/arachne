//! Render-only corner normals. Join fans across UV seams, never at a lone vertex.
#[path = "smooth_fans.rs"]
pub(crate) mod smooth_fans;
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
    shade(points, normals, degrees, None);
}

pub(super) fn shade(
    points: &[Point],
    normals: &mut [[f32; 3]],
    degrees: f64,
    welded: Option<Vec<u32>>,
) {
    let count = points.len();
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

    // A third incident face makes the edge non-manifold. Keep it sharp.
    let mut aliases = welded.unwrap_or_else(|| {
        let mut ids = vec![0; count];
        compact_positions(points, &mut ids);
        ids
    });
    for (tri, n) in aliases.chunks_exact_mut(3).zip(&faces) {
        if *n == [0.; 3] {
            tri.fill(u32::MAX);
        }
    }
    if degrees == 180.0 {
        smooth_fans::with_roots(aliases, |roots| accumulate(points, normals, &faces, roots));
        return;
    }
    let mut parents: Vec<_> = (0..count).collect();
    let links = LINKS.with(|cache| cache.borrow_mut().get(aliases, compact_edges));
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
    accumulate(points, normals, &faces, &parents);
}
fn accumulate(points: &[Point], normals: &mut [[f32; 3]], faces: &[Point], roots: &[usize]) {
    let mut parents = Vec::with_capacity(roots.len());
    let mut group = vec![usize::MAX; roots.len()];
    let mut sums = Vec::new();
    for i in roots {
        if group[*i] == usize::MAX {
            group[*i] = sums.len();
            sums.push([0.; 3]);
        }
        parents.push(group[*i]);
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
    for (i, out) in normals.chunks_exact_mut(3).flatten().enumerate() {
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

// Only store source indices. Compare original values after hashing, including
// signed zeros. Bound probe cost and use the general maps for collisions.
const MAX_PROBES: usize = 96;
fn mixer(mut x: u64) -> usize {
    x ^= x >> 30;
    x = x.wrapping_mul(0xbf58476d1ce4e5b9);
    x ^= x >> 27;
    x = x.wrapping_mul(0x94d049bb133111eb);
    (x ^ (x >> 31)) as usize
}
pub(super) fn compact_positions(p: &[Point], out: &mut [u32]) {
    if p.iter().flatten().any(|x| x.is_nan()) {
        return position_aliases(p, out);
    }
    let n = (p.len() + p.len() / 2 + 1).next_power_of_two();
    let mut table = vec![u32::MAX; n];
    for (i, q) in p.iter().enumerate() {
        let k = q.map(|x| if x == 0. { 0 } else { x.to_bits() });
        let mut j = mixer(k[0] ^ k[1].rotate_left(21) ^ k[2].rotate_left(42)) & (n - 1);
        let mut steps = 0;
        loop {
            let v = table[j];
            if v == u32::MAX {
                table[j] = i as u32;
                out[i] = i as u32;
                break;
            }
            if p[v as usize] == *q {
                out[i] = v;
                break;
            }
            steps += 1;
            if steps > MAX_PROBES {
                return position_aliases(p, out);
            }
            j = (j + 1) & (n - 1);
        }
    }
}
// A slot stores either the first directed edge, or a tagged index into
// the list of matched edges. A third face cancels the match.
const MATCHED: u32 = 1 << 31;
fn compact_edges(a: &Vec<u32>) -> (Vec<Edge>, usize) {
    let n = (a.len() + a.len() / 2 + 1).next_power_of_two();
    let mut table = vec![[u32::MAX; 2]; n];
    let mut all = Vec::<Edge>::with_capacity(a.len() / 2);
    for (f, keys) in a.chunks_exact(3).enumerate() {
        if keys[0] == u32::MAX {
            continue;
        }
        for i in 0..3 {
            let j = (i + 1) % 3;
            let (x, y) = if keys[i] < keys[j] {
                (f * 3 + i, f * 3 + j)
            } else {
                (f * 3 + j, f * 3 + i)
            };
            let mut h = mixer(((a[x] as u64) << 32) | a[y] as u64) & (n - 1);
            let mut steps = 0;
            loop {
                let [u, v] = table[h];
                if u == u32::MAX {
                    table[h] = [x as u32, y as u32];
                    break;
                }
                let (m, b) = if u >= MATCHED {
                    let row = all[(u & !MATCHED) as usize];
                    (row[0], row[1])
                } else {
                    (u as usize, v as usize)
                };
                if a[m] == a[x] && a[b] == a[y] {
                    if u >= MATCHED {
                        all[(u & !MATCHED) as usize][2] = m;
                    } else {
                        table[h][0] = MATCHED | all.len() as u32;
                        all.push([m, b, x, y]);
                    }
                    break;
                }
                steps += 1;
                if steps > MAX_PROBES {
                    return adjacency(a);
                }
                h = (h + 1) & (n - 1);
            }
        }
    }
    all.retain(|r| r[0] != r[2]);
    let bytes = a.capacity() * 4 + all.capacity() * std::mem::size_of::<Edge>();
    (all, bytes)
}
