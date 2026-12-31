//! Selection targets in authored topology, including split material primitives.

use std::{collections::HashMap, ptr::null_mut, slice::from_raw_parts};

// Both keys are offsets into validated arrays. Track each group and
// each vertex separately, since authored and local groups can overlap.
pub(super) fn first_visit(seen: &mut [u32], offset: u32) -> bool {
    let word = &mut seen[(offset / 32) as usize];
    let mask = 1u32 << (offset % 32);
    let first = (*word & mask) == 0;
    *word |= mask;
    first
}

/// Return the first occurrence of each mesh-local vertex. A dense face or
/// edge selection can contain the same row many times before UV expansion.
/// # Safety
/// `rows` holds `count` writable indices. Sparse inputs are left unchanged.
/// A dense input containing an invalid row returns usize::MAX.
#[no_mangle]
pub unsafe extern "C" fn compact_model_vertex_picks(
    rows: *mut u32,
    count: usize,
    vertices: usize,
) -> usize {
    if count <= vertices || vertices == 0 {
        return count;
    }
    let rows = unsafe { std::slice::from_raw_parts_mut(rows, count) };
    let mut seen = vec![0; vertices.div_ceil(32)];
    let mut used = 0;
    for i in 0..rows.len() {
        let index = rows[i];
        if index as usize >= vertices {
            return usize::MAX;
        }
        if first_visit(&mut seen, index) {
            rows[used] = index;
            used += 1;
        }
    }
    used
}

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
        let mut seen_groups = vec![0; self.members.len().div_ceil(32)];
        let mut seen_vertices = vec![0; self.spans.len().div_ceil(32)];
        while let Some(([mesh, count], tail)) = records.split_first_chunk::<2>() {
            let Some((picks, tail)) = tail.split_at_checked(*count as usize) else {
                return;
            };
            records = tail;
            let Some(&part) = self.part_by_mesh.get(mesh) else {
                continue;
            };
            let Part {
                start: base, count, ..
            } = self.parts[part];
            for &pick in picks.iter().filter(|&&pick| pick < count) {
                let seed = base + pick;
                let [start, end] = self.spans[seed as usize];
                if start == end || !first_visit(&mut seen_groups, start) {
                    continue;
                }
                for &vertex in &self.members[start as usize..end as usize] {
                    if !first_visit(&mut seen_vertices, vertex) {
                        continue;
                    }
                    let part = if (base..base + count).contains(&vertex) {
                        part
                    } else {
                        self.parts.partition_point(|part| part.start <= vertex) - 1
                    };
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn dense_vertex_picks_keep_first_visit_across_bitmap_words() {
        let mut rows = [32u32; 40];
        rows[..7].copy_from_slice(&[32, 31, 32, 0, 31, 33, 2]);
        let compact = |rows: &mut [u32]| unsafe {
            compact_model_vertex_picks(rows.as_mut_ptr(), rows.len(), 34)
        };
        let mut sparse = [2, 2, 0];
        assert_eq!(compact(&mut sparse), 3);
        assert_eq!(sparse, [2, 2, 0]);
        let used = compact(&mut rows);
        assert_eq!(&rows[..used], &[32, 31, 0, 33, 2]);
        rows[39] = 34;
        assert_eq!(compact(&mut rows), usize::MAX);
    }

    #[test]
    fn overlapping_local_welds_and_material_aliases_keep_first_hit_order() {
        let mut input = vec![7, 34, 34, 34];
        input.extend((0..34).map(|row| if row == 32 { u32::MAX } else { row }));
        input.extend((0..34).map(|row| if row == 32 { 31 } else { row }));
        input.extend([9, 3, 3, 0, 31, 33, 100]);
        let mut aliases = ModelAliases::from_parts(&input).unwrap();
        // Row 32 welds locally with 31. An explicit pick of 31 must still
        // include its split on material 9 without repeating the first row.
        aliases.targets(&[7, 5, 32, 0, 31, 32, 33]);
        assert_eq!(aliases.output, [7, 4, 31, 32, 0, 33, 9, 2, 0, 1]);
        aliases.targets(&[9, 3, 0, 0, u32::MAX]);
        assert_eq!(aliases.output, [7, 1, 31, 9, 1, 0]);
        aliases.targets(&[9, 2, 0]);
        assert!(aliases.output.is_empty());
    }
}
