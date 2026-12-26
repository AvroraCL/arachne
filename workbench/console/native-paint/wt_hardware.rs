//! Discover disconnected fittings in a wt-assets object once per worker scene.
//! UV cuts split render vertices. Match panel edges in object space instead,
//! keeping objects separate even when they touch or reuse the same UVs.
use super::{panel::key, Mesh, STATE};
use std::collections::{BTreeMap, HashMap};

fn root(parents: &mut [i32], mut i: usize) -> usize {
    while parents[i] >= 0 {
        let next = parents[i] as usize;
        if parents[next] >= 0 {
            parents[i] = parents[next];
        }
        i = next;
    }
    i
}

fn measure(meshes: &mut [Mesh], group: &[usize], rows: &mut Vec<[u32; 6]>) {
    let n: usize = group.iter().map(|&i| meshes[i].triangles.len()).sum();
    let mut parents = vec![-1; n];
    let mut edges = HashMap::new();
    let mut vertices = HashMap::new();
    let mut face = 0;
    for &i in group {
        let m = &meshes[i];
        let ids: Vec<_> = m
            .vertices
            .iter()
            .map(|&v| {
                let next = vertices.len() as u32;
                *vertices.entry(key(v)).or_insert(next)
            })
            .collect();
        for t in &m.triangles {
            let tri = t.map(|v| ids[v as usize]);
            for j in 0..3 {
                let (a, b) = (tri[j], tri[(j + 1) % 3]);
                if a == b {
                    continue;
                }
                let first = *edges.entry((a.min(b), a.max(b))).or_insert(face);
                if first == face {
                    continue;
                }
                let (mut x, mut y) = (root(&mut parents, first), root(&mut parents, face));
                if x != y {
                    if parents[x] > parents[y] {
                        std::mem::swap(&mut x, &mut y);
                    }
                    parents[x] += parents[y];
                    parents[y] = x as i32;
                }
            }
            face += 1;
        }
    }
    drop(edges);
    drop(vertices);
    let mut labels = vec![usize::MAX; n];
    let mut bounds = Vec::new();
    let offset = rows.len();
    face = 0;
    for &i in group {
        let m = &mut meshes[i];
        m.components.reserve(m.triangles.len());
        for t in &m.triangles {
            let label = &mut labels[root(&mut parents, face)];
            if *label == usize::MAX {
                *label = bounds.len();
                bounds.push(([f32::INFINITY; 3], [f32::NEG_INFINITY; 3]));
                rows.push([m.index as u32, 0, 0, 0, 0, 0]);
            }
            let id = offset + *label;
            m.components.push(id as u32);
            rows[id][1] += 1;
            let (lo, hi) = &mut bounds[*label];
            for &v in t {
                let p = m.vertices[v as usize];
                for j in 0..3 {
                    lo[j] = lo[j].min(p[j]);
                    hi[j] = hi[j].max(p[j]);
                }
            }
            face += 1;
        }
    }
    for (row, (lo, hi)) in rows[offset..].iter_mut().zip(bounds) {
        let mut size: [f32; 3] = std::array::from_fn(|j| hi[j] - lo[j]);
        size.sort_unstable_by(|a, b| b.total_cmp(a));
        row[2..5].copy_from_slice(&size.map(f32::to_bits));
    }
}

// Output 14: object, triangle count, three descending spans (metres), class.
// The plug-in supplies the class using the same rules as coverage preflight.
#[cfg_attr(target_arch = "wasm32", no_mangle)]
pub extern "C" fn assist_hardware() -> usize {
    STATE.with_borrow_mut(|s| {
        if s.hardware.is_empty() {
            let mut groups = BTreeMap::<usize, Vec<usize>>::new();
            for (i, m) in s.meshes.iter().enumerate() {
                if m.flags & 1 != 0 {
                    groups.entry(m.index).or_default().push(i);
                }
            }
            for group in groups.values() {
                measure(&mut s.meshes, group, &mut s.hardware);
            }
        }
        s.hardware.len()
    })
}

#[cfg_attr(target_arch = "wasm32", no_mangle)]
pub extern "C" fn assist_protected_pick() -> bool {
    STATE.with_borrow(|s| s.protected_pick)
}
