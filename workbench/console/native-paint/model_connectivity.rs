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
        // Source IDs join across materials. Local weld keys only join rows
        // of their own primitive, even when a key names an authored row.
        let all_sources = sources;
        // Strictly increasing source IDs cannot contain duplicates.
        let unique =
            sources.first().is_none_or(|&v| v >= 0.) && sources.windows(2).all(|v| v[0] < v[1]);
        let base = if unique {
            Some(0.)
        } else {
            let (mut lo, mut hi) = (f64::INFINITY, 0f64);
            for &value in sources {
                if value >= 0. {
                    lo = lo.min(value);
                    hi = hi.max(value);
                    if value.trunc() != value {
                        hi = f64::INFINITY;
                        break;
                    }
                }
            }
            (hi - lo < sources.len() as f64).then_some(lo)
        };
        let mut authored_rows = vec![u32::MAX; if unique { 0 } else { sources.len() }];
        let mut labels = Vec::with_capacity(sources.len());
        let mut parts = HashMap::new();
        let mut parents = Vec::new();

        while let Some(([mesh, count, elements, authored, welded], tail)) =
            input.split_first_chunk::<5>()
        {
            let count = *count as usize;
            let indexed = *elements != u32::MAX;
            let source_start = all_sources.len() - sources.len();
            let (source_ids, remaining_sources) =
                sources.split_at_checked(if *authored == 0 { 0 } else { count })?;
            sources = remaining_sources;
            let (welds, tail) = tail.split_at_checked(if *welded == 0 { 0 } else { count })?;
            let (indices, rest) =
                tail.split_at_checked(if indexed { *elements as usize } else { 0 })?;
            input = rest;

            let start = parents.len();
            let end = start.checked_add(count)?;
            if end > i32::MAX as usize || parts.insert(*mesh, start..end).is_some() {
                return None;
            }
            if count != 0 && source_ids.is_empty() && welds.is_empty() {
                return None;
            }
            parents.resize(end, -1);
            labels.resize(end, u32::MAX);
            for vertex in 0..count {
                let source = source_ids.get(vertex).copied().unwrap_or(-1.0);
                let first = if source >= 0.0 {
                    if unique {
                        continue;
                    }
                    let Some(base) = base else {
                        authored_rows[source_start + vertex] = (start + vertex) as u32;
                        continue;
                    };
                    &mut authored_rows[(source - base) as usize]
                } else {
                    let weld = *welds.get(vertex)? as usize;
                    if weld >= count {
                        return None;
                    }
                    &mut labels[start + weld]
                };
                if *first == u32::MAX {
                    *first = (start + vertex) as u32;
                } else {
                    join(&mut parents, *first as usize, start + vertex);
                }
            }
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

        // Sort only when sparse or fractional IDs cannot index the dense table.
        if base.is_none() {
            let mut sparse: Vec<_> = (0..all_sources.len() as u32)
                .filter(|&i| all_sources[i as usize] >= 0.)
                .collect();
            sparse.sort_unstable_by(|&a, &b| {
                all_sources[a as usize].total_cmp(&all_sources[b as usize])
            });
            for pair in sparse.windows(2) {
                let (a, b) = (pair[0] as usize, pair[1] as usize);
                if all_sources[a] == all_sources[b] {
                    join(
                        &mut parents,
                        authored_rows[a] as usize,
                        authored_rows[b] as usize,
                    );
                }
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

#[cfg(test)]
mod tests {
    use super::*;

    fn component(input: &[u32], sources: &[f64], mesh: u32, seed: u32) -> Vec<(u32, usize)> {
        let mut state = ModelConnectivity::from_parts(input, sources).unwrap();
        let seeds = [mesh, 1, seed];
        assert!(unsafe { select_model_components(&mut state, seeds.as_ptr(), seeds.len()) });
        let mut result = Vec::new();
        for (&mesh, part) in &state.parts {
            let selected = state.filter(mesh);
            for row in 0..part.len() {
                if selected(row as u32) {
                    result.push((mesh, row));
                }
            }
        }
        result.sort_unstable();
        result
    }

    #[test]
    fn source_ids_match_across_materials_at_dense_and_sparse_offsets() {
        let parts = [1, 3, 0, 1, 0, 2, 2, 0, 1, 0];
        for (a, b) in [(0., 1.), (1e12, 1e12 + 2.), (0.5, 0.75), (0., 1e120)] {
            let sources = [a, b, b, b, a];
            assert_eq!(component(&parts, &sources, 2, 0), [(1, 1), (1, 2), (2, 0)]);
            assert_eq!(component(&parts, &sources, 1, 0), [(1, 0), (2, 1)]);
        }
        assert_eq!(component(&parts, &[0., 1., 2., 3., 4.], 2, 0), [(2, 0)]);
    }

    #[test]
    fn local_weld_keys_never_select_authored_or_other_primitive_rows() {
        let parts = [1, 3, 0, 1, 1, 1, 1, 1, 2, 2, 0, 0, 1, 1, 1];
        assert_eq!(component(&parts, &[-1., 1., -1.], 1, 0), [(1, 0), (1, 2)]);
        assert_eq!(component(&parts, &[-1., 1., -1.], 2, 0), [(2, 0), (2, 1)]);
        assert!(ModelConnectivity::from_parts(&[3, 1, 0, 0, 1, 1], &[]).is_none());
        assert!(ModelConnectivity::from_parts(&[3, 1, 0, 0, 0], &[]).is_none());
    }
}
