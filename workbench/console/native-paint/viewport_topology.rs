//! Group source polygons, UV seam aliases and their visible boundary edges.

use core::slice::{from_raw_parts, from_raw_parts_mut};

const EMPTY: u32 = u32::MAX;

#[repr(C)]
#[derive(Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub struct Record {
    key: [i32; 2],
    row: u32,
}

#[inline(never)]
fn sort_records(records: &mut [Record]) {
    records.sort_unstable();
}

fn order_by(records: &mut [Record], key: impl Fn(u32) -> [i32; 2]) {
    for (row, record) in records.iter_mut().enumerate() {
        *record = Record { key: key(row as u32), row: row as u32 };
    }
    sort_records(records);
}

fn edge_key(source: &[i32], [a, b]: [u32; 2]) -> [i32; 2] {
    let (left, right) = (source[a as usize], source[b as usize]);
    [left.min(right), left.max(right)]
}

/// Produce one span at the representative of every source alias group.
///
/// # Safety
/// Source IDs, order and records have count elements. Spans has count pairs.
/// The caller-owned buffers are disjoint.
#[no_mangle]
pub unsafe extern "C" fn group_viewport_aliases(
    source: *const i32, count: usize, order: *mut u32, spans: *mut [u32; 2], records: *mut Record,
) {
    let (source, order, spans, records) = unsafe {
        (from_raw_parts(source, count), from_raw_parts_mut(order, count), from_raw_parts_mut(spans, count),
         from_raw_parts_mut(records, count))
    };
    order_by(records, |row| [source[row as usize], 0]);
    spans.fill([0, 0]);
    for (index, record) in order.iter_mut().zip(records.iter()) {
        *index = record.row;
    }
    let mut start = 0;
    for group in records.chunk_by(|a, b| a.key == b.key) {
        let first = group[0].row as usize;
        if source[first] >= 0 {
            spans[first] = [start as u32, group.len() as u32];
        }
        start += group.len();
    }
}

fn polygon_vertices(
    source: &[i32], triangles: &[u32], order: &mut [Record], first: &mut [u32], out: &mut [u32],
) -> usize {
    order_by(order, |row| [source[triangles[row as usize] as usize], 0]);
    first.fill(EMPTY);
    for group in order.chunk_by(|a, b| a.key == b.key) {
        // Keep first encounter order but use the last local seam alias.
        first[group[0].row as usize] = triangles[group[group.len() - 1].row as usize];
    }
    let mut count = 0;
    for &index in first.iter().filter(|&&index| index != EMPTY) {
        out[count] = index;
        count += 1;
    }
    count
}

fn polygon_edges(
    source: &[i32], triangles: &[u32], order: &mut [Record], first: &mut [u32], out: &mut [u32],
) -> usize {
    let pair = |row: u32| {
        let row = row as usize;
        let next = if row % 3 == 2 { row - 2 } else { row + 1 };
        [triangles[row], triangles[next]]
    };
    order_by(order, |row| edge_key(source, pair(row)));
    first.fill(EMPTY);
    for group in order.chunk_by(|a, b| a.key == b.key) {
        if group.len() == 1 {
            first[group[0].row as usize] = group[0].row;
        }
    }
    let mut count = 0;
    for &row in first.iter().filter(|&&row| row != EMPTY) {
        out[count..count + 2].copy_from_slice(&pair(row));
        count += 2;
    }
    count
}

fn unique_edges(source: &[i32], edges: &[u32], order: &mut [Record], first: &mut [u32], out: &mut [u32]) -> usize {
    let pair = |row: u32| [edges[2 * row as usize], edges[2 * row as usize + 1]];
    order_by(order, |row| edge_key(source, pair(row)));
    first.fill(EMPTY);
    for group in order.chunk_by(|a, b| a.key == b.key) {
        first[group[0].row as usize] = group[group.len() - 1].row;
    }
    let mut count = 0;
    for &row in first.iter().filter(|&&row| row != EMPTY) {
        out[count..count + 2].copy_from_slice(&pair(row));
        count += 2;
    }
    count
}

/// Produce polygon spans, grouped triangles, representative vertices,
/// per-face boundaries, and the deduplicated wireframe in editor order.
///
/// # Safety
/// The inputs are disjoint from the result arena of 4 + 28 * count u32s
/// and the scratch buffer of 3 * count records.
/// The polygon ID buffer has count records. Indexed input has 3 * count
/// indices. For unindexed input, that many vertices are available in source.
#[no_mangle]
pub unsafe extern "C" fn build_viewport_polygons(
    source: *const i32, vertices: usize, polygons: *const i32, count: usize,
    indices: *const [u32; 3], indexed: bool, arena: *mut u32, order: *mut Record,
) -> bool {
    let (source, polygons, arena, order) = unsafe {
        (from_raw_parts(source, vertices), from_raw_parts(polygons, count), from_raw_parts_mut(arena, 4 + 28 * count),
         from_raw_parts_mut(order, 3 * count))
    };
    let triangles_in = indexed.then(|| unsafe { from_raw_parts(indices, count) });
    if triangles_in.is_some_and(|indices| indices.iter().flatten().any(|&index| index as usize >= vertices)) {
        return false;
    }
    let (header, arena) = arena.split_at_mut(4);
    let (rows, arena) = arena.split_at_mut(4 * count);
    let (triangles, arena) = arena.split_at_mut(3 * count);
    let (corners, arena) = arena.split_at_mut(3 * count);
    let (boundaries, arena) = arena.split_at_mut(6 * count);
    let (wire, arena) = arena.split_at_mut(6 * count);
    let (polygon_order, arena) = arena.split_at_mut(count);
    let (spans, first) = arena.split_at_mut(2 * count);

    order_by(&mut order[..count], |row| [polygons[row as usize], 0]);
    spans.fill(0);
    for (index, record) in polygon_order.iter_mut().zip(order.iter()) {
        *index = record.row;
    }
    let mut start = 0;
    for group in order[..count].chunk_by(|a, b| a.key == b.key) {
        let row = group[0].row as usize * 2;
        spans[row..row + 2].copy_from_slice(&[start as u32, group.len() as u32]);
        start += group.len();
    }
    let (mut faces, mut tri_end, mut corner_end, mut edge_end) = (0, 0, 0, 0);
    for (row, span) in spans.chunks_exact(2).enumerate() {
        let (from, len) = (span[0] as usize, span[1] as usize);
        if len == 0 {
            continue;
        }
        let size = len * 3;
        let group = &mut triangles[tri_end..tri_end + size];
        for (triangle, &index) in group.chunks_exact_mut(3).zip(&polygon_order[from..from + len]) {
            let indices = triangles_in.map_or_else(|| {
                let a = index * 3;
                [a, a + 1, a + 2]
            }, |indices| indices[index as usize]);
            triangle.copy_from_slice(&indices);
        }
        if size == 3 && {
            let (a, b, c) = (source[group[0] as usize], source[group[1] as usize], source[group[2] as usize]);
            a != b && b != c && c != a
        } {
            corners[corner_end..corner_end + 3].copy_from_slice(group);
            boundaries[edge_end..edge_end + 6].copy_from_slice(&[group[0],group[1],group[1],group[2],group[2],group[0]]);
            corner_end += 3;
            edge_end += 6;
        } else {
            corner_end += polygon_vertices(source, group, &mut order[..size], &mut first[..size], &mut corners[corner_end..]);
            edge_end += polygon_edges(source, group, &mut order[..size], &mut first[..size], &mut boundaries[edge_end..]);
        }
        tri_end += size;
        rows[faces * 4..faces * 4 + 4].copy_from_slice(&[row as u32, tri_end as u32, corner_end as u32, edge_end as u32]);
        faces += 1;
    }
    let edges = edge_end / 2;
    let wire_end = unique_edges(source, &boundaries[..edge_end], &mut order[..edges], &mut first[..edges], wire);
    header.copy_from_slice(&[faces as u32, corner_end as u32, edge_end as u32, wire_end as u32]);
    true
}
