//! Shared-source vertex connectivity for linked mesh selection.

use std::{
    collections::{HashMap, HashSet},
    ops::Range,
    ptr::null_mut,
    slice::from_raw_parts,
};

pub(super) fn root(parents: &mut [i32], mut vertex: usize) -> usize {
    while parents[vertex] >= 0 {
        let parent = parents[vertex] as usize;
        if parents[parent] >= 0 {
            parents[vertex] = parents[parent];
        }
        vertex = parent;
    }
    vertex
}

pub(super) fn join(parents: &mut [i32], first: usize, second: usize) {
    let (mut a, mut b) = (root(parents, first), root(parents, second));
    if a != b {
        if parents[a] > parents[b] {
            core::mem::swap(&mut a, &mut b);
        }
        parents[a] += parents[b];
        parents[b] = a as i32;
    }
}

pub struct ModelConnectivity {
    parts: HashMap<u32, Range<usize>>,
    labels: Vec<u32>,
    groups: HashSet<u32>,
}

impl ModelConnectivity {
    fn from_parts(mut input: &[u32], mut sources: &[f64]) -> Option<Self> {
        let mut keys = Vec::new();
        let mut parts = HashMap::new();
        let mut parents = Vec::new();

        while let Some(([mesh, count, elements, authored, welded], tail)) =
            input.split_first_chunk::<5>()
        {
            let count = *count as usize;
            let indexed = *elements != u32::MAX;
            let (source_ids, remaining_sources) =
                sources.split_at_checked(if *authored == 0 { 0 } else { count })?;
            sources = remaining_sources;
            let (welds, tail) = tail.split_at_checked(if *welded == 0 { 0 } else { count })?;
            let (indices, rest) =
                tail.split_at_checked(if indexed { *elements as usize } else { 0 })?;
            input = rest;

            let start = keys.len();
            let end = start.checked_add(count)?;
            if end > i32::MAX as usize || parts.insert(*mesh, start..end).is_some() {
                return None;
            }
            for vertex in 0..count {
                let source = source_ids.get(vertex).copied().unwrap_or(-1.0);
                let key = if source >= 0.0 {
                    source
                } else {
                    let weld = *welds.get(vertex)? as usize;
                    if weld >= count {
                        return None;
                    }
                    -((start + weld + 1) as f64)
                };
                keys.push(key);
            }
            parents.resize(end, -1);
            if indexed {
                for triangle in indices.chunks_exact(3) {
                    let [a, b, c] = [
                        triangle[0] as usize,
                        triangle[1] as usize,
                        triangle[2] as usize,
                    ];
                    if a.max(b).max(c) >= count {
                        return None;
                    }
                    join(&mut parents, start + a, start + b);
                    join(&mut parents, start + a, start + c);
                }
            } else {
                for a in (start..end - count % 3).step_by(3) {
                    join(&mut parents, a, a + 1);
                    join(&mut parents, a, a + 2);
                }
            }
        }
        if !input.is_empty() || !sources.is_empty() {
            return None;
        }

        let mut labels: Vec<_> = (0..keys.len() as u32).collect();
        labels.sort_unstable_by(|&a, &b| keys[a as usize].total_cmp(&keys[b as usize]));
        for pair in labels.windows(2) {
            let (a, b) = (pair[0] as usize, pair[1] as usize);
            if keys[a] == keys[b] {
                join(&mut parents, a, b);
            }
        }
        for (vertex, label) in labels.iter_mut().enumerate() {
            *label = root(&mut parents, vertex) as u32;
        }
        Some(Self {
            parts,
            labels,
            groups: HashSet::new(),
        })
    }

    pub(super) fn filter(&self, mesh: u32) -> impl Fn(u32) -> bool + '_ {
        let labels = self
            .parts
            .get(&mesh)
            .map(|range| &self.labels[range.clone()]);
        move |index| {
            labels
                .and_then(|labels| labels.get(index as usize))
                .is_some_and(|group| self.groups.contains(group))
        }
    }
}

/// # Safety
/// Both arrays hold their declared numbers of initialized values. Each part
/// has a mesh ID, vertex and index counts (MAX for unindexed), and source and
/// weld presence flags, followed by optional welds and local indices.
/// Source IDs for parts with authored IDs are concatenated in part order.
#[no_mangle]
pub unsafe extern "C" fn open_model_connectivity(
    input: *const u32,
    length: usize,
    sources: *const f64,
    source_count: usize,
) -> *mut ModelConnectivity {
    let input = unsafe { from_raw_parts(input, length) };
    let sources = unsafe { from_raw_parts(sources, source_count) };
    ModelConnectivity::from_parts(input, sources)
        .map_or_else(null_mut, |result| Box::into_raw(Box::new(result)))
}

/// # Safety
/// The handle must have been returned by open_model_connectivity and still be live.
#[no_mangle]
pub unsafe extern "C" fn close_model_connectivity(state: *mut ModelConnectivity) {
    drop(unsafe { Box::from_raw(state) });
}

/// # Safety
/// The input points to the declared number of initialized values, consisting
/// of a mesh ID and seed count followed by that mesh's local vertex indices.
#[no_mangle]
pub unsafe extern "C" fn select_model_components(
    state: &mut ModelConnectivity,
    input: *const u32,
    length: usize,
) -> bool {
    let mut input = unsafe { from_raw_parts(input, length) };
    state.groups.clear();
    while let Some(([mesh, count], rest)) = input.split_first_chunk::<2>() {
        let Some((seeds, rest)) = rest.split_at_checked(*count as usize) else {
            return false;
        };
        input = rest;
        if let Some(range) = state.parts.get(mesh) {
            let labels = &state.labels[range.clone()];
            state
                .groups
                .extend(seeds.iter().filter_map(|&seed| labels.get(seed as usize)));
        }
    }
    input.is_empty() && !state.groups.is_empty()
}
