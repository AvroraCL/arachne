//! Selection targets in authored topology, including split material primitives.

use std::{
    collections::{HashMap, HashSet},
    ptr::null_mut,
    slice::from_raw_parts,
};

struct Part {
    mesh: u32,
    start: u32,
    count: u32,
}

pub struct ModelAliases {
    parts: Vec<Part>,
    part_by_mesh: HashMap<u32, usize>,
    spans: Vec<[u32; 2]>,
    members: Vec<u32>,
    output: Vec<u32>,
}

impl ModelAliases {
    fn from_parts(mut input: &[u32]) -> Option<Self> {
        let mut vertex_count = 0u32;
        let mut index = Self {
            parts: Vec::new(),
            part_by_mesh: HashMap::new(),
            spans: Vec::new(),
            members: Vec::new(),
            output: Vec::new(),
        };
        let mut order = Vec::new();
        let mut source_data = Vec::new();
        while let Some(([mesh, count, source_count, weld_count], tail)) =
            input.split_first_chunk::<4>()
        {
            if source_count > count
                || weld_count > count
                || index
                    .part_by_mesh
                    .insert(*mesh, index.parts.len())
                    .is_some()
            {
                return None;
            }
            let (sources, tail) = tail.split_at_checked(*source_count as usize)?;
            let (welds, tail) = tail.split_at_checked(*weld_count as usize)?;
            input = tail;
            let start = vertex_count;
            vertex_count = vertex_count.checked_add(*count)?;
            for (row, &source) in sources.iter().enumerate() {
                if (source as i32) >= 0 {
                    order.push([source, start + row as u32]);
                }
            }
            index.parts.push(Part {
                mesh: *mesh,
                start,
                count: *count,
            });
            source_data.push((sources, welds));
        }
        if !input.is_empty() {
            return None;
        }
        index.spans.resize(vertex_count as usize, [0, 0]);
        index.members.reserve(vertex_count as usize);
        order.sort_unstable();
        for group in order.chunk_by(|a, b| a[0] == b[0]) {
            index.insert(group, |_| true);
        }
        for (slot, (sources, welds)) in source_data.into_iter().enumerate() {
            let start = index.parts[slot].start;
            // A missing source ID uses every coincident local vertex, including
            // known IDs. A known ID still expands through authored topology.
            let missing = |row: u32| {
                sources
                    .get((row - start) as usize)
                    .is_none_or(|id| (*id as i32) < 0)
            };
            order.clear();
            order.extend(welds.iter().enumerate().filter_map(|(row, &weld)| {
                (weld != u32::MAX).then_some([weld, start + row as u32])
            }));
            order.sort_unstable();
            for group in order.chunk_by(|a, b| a[0] == b[0]) {
                if group.iter().any(|&[_, row]| missing(row)) {
                    index.insert(group, missing);
                }
            }
        }
        Some(index)
    }

    fn insert(&mut self, group: &[[u32; 2]], matches: impl Fn(u32) -> bool) {
        let start = self.members.len() as u32;
        self.members.extend(group.iter().map(|row| row[1]));
        let end = self.members.len() as u32;
        for &[_, row] in group {
            if matches(row) {
                self.spans[row as usize] = [start, end];
            }
        }
    }

    fn targets(&mut self, mut records: &[u32]) {
        self.output.clear();
        let mut by_part = vec![Vec::new(); self.parts.len()];
        let mut part_order = Vec::new();
        let mut seen_groups = HashSet::new();
        let mut seen_vertices = HashSet::new();
        while let Some(([mesh, count], tail)) = records.split_first_chunk::<2>() {
            let Some((picks, tail)) = tail.split_at_checked(*count as usize) else {
                return;
            };
            records = tail;
            let Some(&part) = self.part_by_mesh.get(mesh) else {
                continue;
            };
            let Part { start, count, .. } = self.parts[part];
            for &pick in picks.iter().filter(|&&pick| pick < count) {
                let seed = start + pick;
                let [start, end] = self.spans[seed as usize];
                if start == end || !seen_groups.insert(start) {
                    continue;
                }
                for &vertex in &self.members[start as usize..end as usize] {
                    if !seen_vertices.insert(vertex) {
                        continue;
                    }
                    let part = self.parts.partition_point(|part| part.start <= vertex) - 1;
                    if by_part[part].is_empty() {
                        part_order.push(part);
                    }
                    by_part[part].push(vertex - self.parts[part].start);
                }
            }
        }
        if !records.is_empty() {
            return;
        }
        for part in part_order {
            let vertices = &by_part[part];
            self.output
                .extend([self.parts[part].mesh, vertices.len() as u32]);
            self.output.extend_from_slice(vertices);
        }
    }
}

/// # Safety
/// Input holds length initialized words. Each part begins with a mesh ID,
/// vertex count, and source and weld counts. Local source IDs and welds
/// follow in that order. The caller owns the returned handle.
#[no_mangle]
pub unsafe extern "C" fn open_model_aliases(input: *const u32, length: usize) -> *mut ModelAliases {
    let parts = unsafe { from_raw_parts(input, length) };
    ModelAliases::from_parts(parts)
        .map_or_else(null_mut, |aliases| Box::into_raw(Box::new(aliases)))
}

/// # Safety
/// The handle is live. The input has count initialized words with each mesh
/// ID and seed count followed by mesh-local indices. The borrowed result uses
/// the same layout and is valid until the next call or close.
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
