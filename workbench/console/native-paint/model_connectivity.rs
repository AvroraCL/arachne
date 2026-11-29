//! Shared-source vertex connectivity for linked mesh selection.

use core::slice::{from_raw_parts, from_raw_parts_mut};

fn root(parents: &mut [i32], mut vertex: usize) -> usize {
    while parents[vertex] >= 0 {
        let parent = parents[vertex] as usize;
        if parents[parent] >= 0 {
            parents[vertex] = parents[parent];
        }
        vertex = parent;
    }
    vertex
}

fn join(parents: &mut [i32], first: usize, second: usize) {
    let (mut a, mut b) = (root(parents, first), root(parents, second));
    if a != b {
        if parents[a] > parents[b] {
            core::mem::swap(&mut a, &mut b);
        }
        parents[a] += parents[b];
        parents[b] = a as i32;
    }
}

/// Build component labels for each local vertex. Nonnegative keys are source
/// IDs scoped to one object. Negative keys represent a single mesh's fallback
/// welds. u32::MAX denotes an unindexed primitive.
///
/// # Safety
/// Arrays are disjoint, initialized, and sized according to their counts.
/// Writable buffers each hold vertex_count entries. Parts are in vertex order
/// and consume the concatenated local indices in the same order.
#[no_mangle]
pub unsafe extern "C" fn link_model_vertices(
    keys: *const f64,
    vertex_count: usize,
    parts: *const [u32; 2],
    part_count: usize,
    indices: *const u32,
    index_count: usize,
    parents: *mut i32,
    labels: *mut u32,
) -> bool {
    let (keys, parts, mut indices, parents, labels) = unsafe {
        (
            from_raw_parts(keys, vertex_count),
            from_raw_parts(parts, part_count),
            from_raw_parts(indices, index_count),
            from_raw_parts_mut(parents, vertex_count),
            from_raw_parts_mut(labels, vertex_count),
        )
    };
    parents.fill(-1);
    for (index, label) in labels.iter_mut().enumerate() {
        *label = index as u32;
    }
    labels.sort_unstable_by(|&a, &b| keys[a as usize].total_cmp(&keys[b as usize]));
    for pair in labels.windows(2) {
        let (a, b) = (pair[0] as usize, pair[1] as usize);
        if keys[a] == keys[b] {
            join(parents, a, b);
        }
    }
    let mut start = 0;
    for &[vertices, elements] in parts {
        let end = start + vertices as usize;
        if end > vertex_count {
            return false;
        }
        if elements == u32::MAX {
            for a in (start..end - (vertices as usize % 3)).step_by(3) {
                join(parents, a, a + 1);
                join(parents, a, a + 2);
            }
        } else {
            let Some(part) = indices.get(..elements as usize) else { return false };
            indices = &indices[elements as usize..];
            for triangle in part.chunks_exact(3) {
                let [a, b, c] = [triangle[0], triangle[1], triangle[2]];
                if a.max(b).max(c) >= vertices {
                    return false;
                }
                let (a, b, c) = (start + a as usize, start + b as usize, start + c as usize);
                join(parents, a, b);
                join(parents, a, c);
            }
        }
        start = end;
    }
    if start != vertex_count || !indices.is_empty() {
        return false;
    }
    for (vertex, label) in labels.iter_mut().enumerate() {
        *label = root(parents, vertex) as u32;
    }
    true
}
