//! Selection targets in authored topology, including split material primitives.

use std::{collections::HashSet, slice::from_raw_parts};

pub struct ModelAliases {
    starts: Vec<u32>,
    spans: Vec<[u32; 2]>,
    members: Vec<u32>,
    output: Vec<u32>,
}

impl ModelAliases {
    fn new(starts: &[u32], sources: &[i32], welds: &[u32]) -> Self {
        let mut index = Self {
            starts: starts.to_vec(),
            spans: vec![[0, 0]; sources.len()],
            members: Vec::with_capacity(sources.len()),
            output: Vec::new(),
        };
        let mut order: Vec<_> = (0..sources.len() as u32)
            .filter(|&row| sources[row as usize] >= 0)
            .collect();
        order.sort_unstable_by_key(|&row| (sources[row as usize], row));
        for group in order.chunk_by(|&a, &b| sources[a as usize] == sources[b as usize]) {
            index.insert(group, |_| true);
        }
        order.clear();
        order.extend((0..welds.len() as u32).filter(|&row| welds[row as usize] != u32::MAX));
        order.sort_unstable_by_key(|&row| (welds[row as usize], row));
        for group in order.chunk_by(|&a, &b| welds[a as usize] == welds[b as usize]) {
            // A missing source ID uses every coincident local vertex, including
            // known IDs. A known ID still expands through authored topology.
            let missing = |row| sources[row as usize] < 0;
            if group.iter().copied().any(missing) {
                index.insert(group, missing);
            }
        }
        index
    }

    fn insert(&mut self, group: &[u32], matches: impl Fn(u32) -> bool) {
        let start = self.members.len() as u32;
        self.members.extend_from_slice(group);
        let end = self.members.len() as u32;
        for &row in group {
            if matches(row) {
                self.spans[row as usize] = [start, end];
            }
        }
    }

    fn targets(&mut self, seeds: &[u32]) {
        let parts = self.starts.len() - 1;
        let mut by_part = vec![Vec::new(); parts];
        let mut part_order = Vec::new();
        let mut seen_groups = HashSet::new();
        let mut seen_vertices = HashSet::new();
        for &seed in seeds {
            let [start, end] = self.spans[seed as usize];
            if start == end || !seen_groups.insert(start) {
                continue;
            }
            for &vertex in &self.members[start as usize..end as usize] {
                if !seen_vertices.insert(vertex) {
                    continue;
                }
                let part = self.starts.partition_point(|&start| start <= vertex) - 1;
                if by_part[part].is_empty() {
                    part_order.push(part);
                }
                by_part[part].push(vertex - self.starts[part]);
            }
        }
        self.output.clear();
        for part in part_order {
            let vertices = &by_part[part];
            self.output.extend([part as u32, vertices.len() as u32]);
            self.output.extend_from_slice(vertices);
        }
    }
}

/// # Safety
/// Starts has one entry per primitive plus a final vertex count. Sources and
/// welds each have vertex_count entries. The caller owns the returned handle.
#[no_mangle]
pub unsafe extern "C" fn open_model_aliases(
    starts: *const u32,
    part_count: usize,
    sources: *const i32,
    welds: *const u32,
    vertex_count: usize,
) -> *mut ModelAliases {
    Box::into_raw(Box::new(ModelAliases::new(
        unsafe { from_raw_parts(starts, part_count + 1) },
        unsafe { from_raw_parts(sources, vertex_count) },
        unsafe { from_raw_parts(welds, vertex_count) },
    )))
}

/// # Safety
/// The handle is live and seeds are valid vertex rows. The returned range is
/// borrowed from the handle until the next call or close.
#[no_mangle]
pub unsafe extern "C" fn model_alias_targets(
    index: &mut ModelAliases,
    seeds: *const u32,
    count: usize,
) -> u64 {
    index.targets(unsafe { from_raw_parts(seeds, count) });
    ((index.output.len() as u64) << 32) | u64::from(index.output.as_ptr() as u32)
}

/// # Safety
/// The handle was returned by open_model_aliases and has not been freed.
#[no_mangle]
pub unsafe extern "C" fn close_model_aliases(index: *mut ModelAliases) {
    drop(unsafe { Box::from_raw(index) });
}
