//! Parallel BVH triangle self-intersection test for solid boolean inputs.
use std::io::{Read, Write};
use std::sync::atomic::{AtomicBool, Ordering};

const EPS: f64 = 1e-12;

#[derive(Copy, Clone)]
struct Tri {
    ids: [u32; 3],
    v: [[f64; 3]; 3],
    min: [f64; 3],
    max: [f64; 3],
    center: [f64; 3],
}

#[derive(Copy, Clone)]
struct Node {
    min: [f64; 3],
    max: [f64; 3],
    left: u32,
    right: u32,
    start: u32,
    count: u32,
}

#[inline]
fn sub(a: [f64; 3], b: [f64; 3]) -> [f64; 3] {
    [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
}

#[inline]
fn cross(a: [f64; 3], b: [f64; 3]) -> [f64; 3] {
    [
        a[1] * b[2] - a[2] * b[1],
        a[2] * b[0] - a[0] * b[2],
        a[0] * b[1] - a[1] * b[0],
    ]
}

#[inline]
fn dot(a: [f64; 3], b: [f64; 3]) -> f64 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

#[inline]
fn aabb_overlap(a_min: [f64; 3], a_max: [f64; 3], b_min: [f64; 3], b_max: [f64; 3]) -> bool {
    a_min[0] <= b_max[0] + EPS
        && a_max[0] + EPS >= b_min[0]
        && a_min[1] <= b_max[1] + EPS
        && a_max[1] + EPS >= b_min[1]
        && a_min[2] <= b_max[2] + EPS
        && a_max[2] + EPS >= b_min[2]
}

#[inline]
fn shares_vertex(a: [u32; 3], b: [u32; 3]) -> bool {
    a[0] == b[0]
        || a[0] == b[1]
        || a[0] == b[2]
        || a[1] == b[0]
        || a[1] == b[1]
        || a[1] == b[2]
        || a[2] == b[0]
        || a[2] == b[1]
        || a[2] == b[2]
}

#[inline]
fn separated_on_axis(axis: [f64; 3], a: &[[f64; 3]; 3], b: &[[f64; 3]; 3]) -> bool {
    let len_sq = dot(axis, axis);
    if len_sq <= 1e-24 {
        return false;
    }
    let tol = 1e-12 * len_sq.sqrt();
    let a0 = dot(axis, a[0]);
    let a1 = dot(axis, a[1]);
    let a2 = dot(axis, a[2]);
    let a_min = a0.min(a1).min(a2);
    let a_max = a0.max(a1).max(a2);

    let b0 = dot(axis, b[0]);
    let b1 = dot(axis, b[1]);
    let b2 = dot(axis, b[2]);
    let b_min = b0.min(b1).min(b2);
    let b_max = b0.max(b1).max(b2);

    a_max + tol < b_min || b_max + tol < a_min
}

fn triangles_intersect(a: &[[f64; 3]; 3], b: &[[f64; 3]; 3]) -> bool {
    let ea = [sub(a[1], a[0]), sub(a[2], a[1]), sub(a[0], a[2])];
    let eb = [sub(b[1], b[0]), sub(b[2], b[1]), sub(b[0], b[2])];
    let na = cross(ea[0], sub(a[2], a[0]));
    let nb = cross(eb[0], sub(b[2], b[0]));

    if separated_on_axis(na, a, b) || separated_on_axis(nb, a, b) {
        return false;
    }
    for &u in &ea {
        for &v in &eb {
            if separated_on_axis(cross(u, v), a, b) {
                return false;
            }
        }
    }
    // When coplanar, cross(ea, eb) are parallel to the normal; test in-plane edge normals too.
    if dot(cross(na, nb), cross(na, nb)) <= 1e-20 * dot(na, na) * dot(nb, nb) + 1e-28 {
        for &u in &ea {
            if separated_on_axis(cross(na, u), a, b) {
                return false;
            }
        }
        for &v in &eb {
            if separated_on_axis(cross(nb, v), a, b) {
                return false;
            }
        }
    }
    true
}

fn build_bvh(tris: &[Tri], order: &mut [u32], nodes: &mut Vec<Node>, start: usize, count: usize) -> u32 {
    let mut min = [f64::INFINITY; 3];
    let mut max = [f64::NEG_INFINITY; 3];
    let mut cmin = [f64::INFINITY; 3];
    let mut cmax = [f64::NEG_INFINITY; 3];
    for &idx in &order[start..start + count] {
        let t = &tris[idx as usize];
        for axis in 0..3 {
            min[axis] = min[axis].min(t.min[axis]);
            max[axis] = max[axis].max(t.max[axis]);
            cmin[axis] = cmin[axis].min(t.center[axis]);
            cmax[axis] = cmax[axis].max(t.center[axis]);
        }
    }
    let node_index = nodes.len() as u32;
    nodes.push(Node {
        min,
        max,
        left: 0,
        right: 0,
        start: start as u32,
        count: count as u32,
    });
    if count <= 8 {
        return node_index;
    }
    let extent = [cmax[0] - cmin[0], cmax[1] - cmin[1], cmax[2] - cmin[2]];
    let axis = if extent[0] >= extent[1] && extent[0] >= extent[2] {
        0
    } else if extent[1] >= extent[2] {
        1
    } else {
        2
    };
    if extent[axis] <= 1e-12 {
        return node_index;
    }
    let mid = start + count / 2;
    let slice = &mut order[start..start + count];
    slice.select_nth_unstable_by(count / 2, |&a, &b| {
        tris[a as usize].center[axis]
            .total_cmp(&tris[b as usize].center[axis])
    });
    let left = build_bvh(tris, order, nodes, start, mid - start);
    let right = build_bvh(tris, order, nodes, mid, start + count - mid);
    nodes[node_index as usize].left = left;
    nodes[node_index as usize].right = right;
    nodes[node_index as usize].count = 0;
    node_index
}

fn has_self_intersection(tris: &[Tri]) -> bool {
    let n = tris.len();
    if n < 2 {
        return false;
    }
    let mut order: Vec<u32> = (0..n as u32).collect();
    let mut nodes = Vec::with_capacity(n / 2 + 8);
    let root = build_bvh(tris, &mut order, &mut nodes, 0, n);
    let found = AtomicBool::new(false);
    let workers = if n >= 2048 {
        std::thread::available_parallelism().map_or(1, |k| k.get().min(8))
    } else {
        1
    };
    let check_range = |first: usize, last: usize| {
        let mut stack = Vec::<u32>::with_capacity(64);
        for i in first..last {
            if found.load(Ordering::Relaxed) {
                return;
            }
            let a = &tris[i];
            stack.clear();
            stack.push(root);
            while let Some(ni) = stack.pop() {
                let node = &nodes[ni as usize];
                if !aabb_overlap(a.min, a.max, node.min, node.max) {
                    continue;
                }
                if node.count > 0 {
                    let s = node.start as usize;
                    for &j_u32 in &order[s..s + node.count as usize] {
                        let j = j_u32 as usize;
                        if j <= i {
                            continue;
                        }
                        let b = &tris[j];
                        if !aabb_overlap(a.min, a.max, b.min, b.max)
                            || shares_vertex(a.ids, b.ids)
                        {
                            continue;
                        }
                        if triangles_intersect(&a.v, &b.v) {
                            found.store(true, Ordering::Relaxed);
                            return;
                        }
                    }
                } else {
                    stack.push(node.left);
                    stack.push(node.right);
                }
            }
        }
    };
    if workers <= 1 {
        check_range(0, n);
    } else {
        let chunk = n.div_ceil(workers);
        let run = &check_range;
        std::thread::scope(|scope| {
            for start in (0..n).step_by(chunk) {
                let end = (start + chunk).min(n);
                scope.spawn(move || run(start, end));
            }
        });
    }
    found.load(Ordering::Relaxed)
}

pub fn run(mut input: impl Read, mut output: impl Write) -> Result<(), Box<dyn std::error::Error>> {
    let mut header = [0u8; 4];
    input.read_exact(&mut header)?;
    let count = u32::from_le_bytes(header) as usize;
    if count > 4_000_000 {
        return Err("网格三角形数量超出上限".into());
    }
    let ids_len = count.checked_mul(12).ok_or("网格索引长度溢出")?;
    let verts_len = count.checked_mul(72).ok_or("网格顶点长度溢出")?;
    let mut raw = vec![0u8; ids_len + verts_len];
    input.read_exact(&mut raw)?;
    let (id_bytes, vert_bytes) = raw.split_at(ids_len);
    let mut tris = Vec::with_capacity(count);
    for i in 0..count {
        let ib = &id_bytes[i * 12..(i + 1) * 12];
        let ids = [
            u32::from_le_bytes(ib[0..4].try_into().unwrap()),
            u32::from_le_bytes(ib[4..8].try_into().unwrap()),
            u32::from_le_bytes(ib[8..12].try_into().unwrap()),
        ];
        let vb = &vert_bytes[i * 72..(i + 1) * 72];
        let f = |k: usize| f64::from_le_bytes(vb[k * 8..(k + 1) * 8].try_into().unwrap());
        let v = [[f(0), f(1), f(2)], [f(3), f(4), f(5)], [f(6), f(7), f(8)]];
        let mut min = v[0];
        let mut max = v[0];
        for p in &v[1..] {
            for axis in 0..3 {
                min[axis] = min[axis].min(p[axis]);
                max[axis] = max[axis].max(p[axis]);
            }
        }
        let center = [
            (min[0] + max[0]) * 0.5,
            (min[1] + max[1]) * 0.5,
            (min[2] + max[2]) * 0.5,
        ];
        tris.push(Tri { ids, v, min, max, center });
    }
    let intersects = has_self_intersection(&tris);
    writeln!(output, "{}", if intersects { "intersect" } else { "ok" })?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn make_tri(ids: [u32; 3], v: [[f64; 3]; 3]) -> Tri {
        let mut min = v[0];
        let mut max = v[0];
        for p in &v[1..] {
            for axis in 0..3 {
                min[axis] = min[axis].min(p[axis]);
                max[axis] = max[axis].max(p[axis]);
            }
        }
        let center = [(min[0] + max[0]) * 0.5, (min[1] + max[1]) * 0.5, (min[2] + max[2]) * 0.5];
        Tri { ids, v, min, max, center }
    }

    #[test]
    fn adjacent_and_separated_triangles_do_not_intersect() {
        let tris = [
            make_tri([0, 1, 2], [[0.0, 0.0, 0.0], [1.0, 0.0, 0.0], [1.0, 1.0, 0.0]]),
            make_tri([0, 2, 3], [[0.0, 0.0, 0.0], [1.0, 1.0, 0.0], [0.0, 1.0, 0.0]]),
            make_tri([4, 5, 6], [[0.0, 0.0, 1.0], [1.0, 0.0, 1.0], [0.0, 1.0, 1.0]]),
        ];
        assert!(!has_self_intersection(&tris));
    }

    #[test]
    fn piercing_triangles_are_detected() {
        let tris = [
            make_tri([0, 1, 2], [[0.0, 0.0, 0.0], [2.0, 0.0, 0.0], [0.0, 2.0, 0.0]]),
            make_tri([3, 4, 5], [[0.5, 0.5, -1.0], [0.5, 0.5, 1.0], [2.0, 2.0, 0.0]]),
        ];
        assert!(has_self_intersection(&tris));
    }

    #[test]
    fn coplanar_overlapping_non_adjacent_triangles_are_detected() {
        let tris = [
            make_tri([0, 1, 2], [[0.0, 0.0, 0.0], [2.0, 0.0, 0.0], [0.0, 2.0, 0.0]]),
            make_tri([3, 4, 5], [[0.5, 0.5, 0.0], [2.5, 0.5, 0.0], [0.5, 2.5, 0.0]]),
        ];
        assert!(has_self_intersection(&tris));
    }
}
