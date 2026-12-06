//! Stable edit-mode selection across authored vertices and split primitives.

use indexmap::IndexMap;
use std::{
    collections::HashSet,
    hash::{DefaultHasher, Hash, Hasher},
    slice::from_raw_parts,
};

#[derive(Clone, Copy, Eq, Hash, Ord, PartialEq, PartialOrd)]
pub(super) struct VertexKey {
    authored: bool,
    scope: u32,
    vertex: u32,
}

impl VertexKey {
    pub(super) fn new(mesh: u32, owner: u32, authored: i32, weld: u32) -> Self {
        if authored >= 0 {
            Self {
                authored: true,
                scope: owner,
                vertex: authored as u32,
            }
        } else {
            Self {
                authored: false,
                scope: mesh,
                vertex: weld,
            }
        }
    }
}

#[derive(Clone, Copy, Eq, Hash, PartialEq)]
enum Key {
    Vertex(VertexKey),
    Edge([VertexKey; 2]),
    Face(u32, i32),
}

impl Key {
    fn edge(a: VertexKey, b: VertexKey) -> Self {
        Self::Edge(if a <= b { [a, b] } else { [b, a] })
    }
}

#[derive(Default)]
pub struct EditSelection {
    items: IndexMap<Key, [u32; 4]>,
    excluded: HashSet<Key>,
    output: Vec<[u32; 4]>,
}

impl EditSelection {
    fn apply(&mut self, action: u32, key: Key, item: [u32; 4]) {
        match action {
            0 => {
                self.items.insert(key, item);
            }
            1 if !self.items.contains_key(&key) => {
                self.items.insert(key, item);
            }
            3 if !self.excluded.contains(&key) && !self.items.contains_key(&key) => {
                self.items.insert(key, item);
            }
            5 if self.excluded.insert(key) => self.apply(4, key, item),
            6 => { self.excluded.insert(key); }
            4 => {
                if self.items.shift_remove(&key).is_none() {
                    self.items.insert(key, item);
                }
            }
            _ => (),
        }
    }

    fn apply_batch(&mut self, action: u32, entries: impl Iterator<Item = (Key, [u32; 4])>) {
        if action == 2 {
            let removed: HashSet<_> = entries.map(|(key, _)| key).collect();
            if !removed.is_empty() {
                self.items.retain(|key, _| !removed.contains(key));
            }
        } else {
            for (key, item) in entries {
                self.apply(action, key, item);
            }
        }
    }
}

#[no_mangle]
pub extern "C" fn open_model_edit_selection() -> *mut EditSelection {
    Box::into_raw(Box::new(EditSelection::default()))
}

/// The pointer was created by open_model_edit_selection and is still live.
#[no_mangle]
pub unsafe extern "C" fn close_model_edit_selection(state: *mut EditSelection) {
    drop(unsafe { Box::from_raw(state) });
}

#[no_mangle]
pub extern "C" fn reset_model_edit_selection(state: &mut EditSelection, action: u32) {
    match action {
        0 => state.items.clear(),
        1 => state.excluded = std::mem::take(&mut state.items).into_keys().collect(),
        2 => state.excluded.clear(),
        3 => {
            state.items.retain(|key, _| state.excluded.contains(key));
            state.excluded.clear();
        }
        _ => (),
    }
}

#[no_mangle]
pub extern "C" fn model_edit_selection_size(state: &EditSelection) -> usize {
    state.items.len()
}

#[no_mangle]
pub extern "C" fn model_edit_selection_key(state: &EditSelection) -> u64 {
    let mut hash = DefaultHasher::new();
    for key in state.items.keys() {
        key.hash(&mut hash);
    }
    hash.finish()
}

/// The result is borrowed until the next snapshot or disposal.
#[no_mangle]
pub extern "C" fn model_edit_selection_items(state: &mut EditSelection) -> u32 {
    state.output.clear();
    state.output.extend(state.items.values().copied());
    state.output.as_ptr() as u32
}

/// The mesh ID list is an initialized readable slice of length count.
#[no_mangle]
pub unsafe extern "C" fn retain_model_edit_meshes(
    state: &mut EditSelection,
    meshes: *const u32,
    count: usize,
) {
    let live: HashSet<u32> = unsafe { from_raw_parts(meshes, count) }
        .iter()
        .copied()
        .collect();
    state.items.retain(|_, item| live.contains(&item[0]));
}

#[no_mangle]
pub extern "C" fn toggle_model_edit_item(
    state: &mut EditSelection,
    mesh: u32,
    owner: u32,
    kind: u32,
    first: u32,
    second: u32,
    first_source: i32,
    second_source: i32,
    first_weld: u32,
    second_weld: u32,
    face_id: i32,
) {
    let vertex = || VertexKey::new(mesh, owner, first_source, first_weld);
    let key = match kind {
        0 => Key::Vertex(vertex()),
        1 => Key::edge(
            vertex(),
            VertexKey::new(mesh, owner, second_source, second_weld),
        ),
        _ => Key::Face(mesh, face_id),
    };
    state.apply(4, key, [mesh, kind, first, second]);
}

/// Records are the packed result of collect_model_edit_elements. For face
/// rows, sources holds polygon IDs. For vertices and edges, an empty source
/// slice means no authored IDs, and missing IDs have a valid weld entry.
#[no_mangle]
pub unsafe extern "C" fn select_model_edit_items(
    state: &mut EditSelection,
    action: u32,
    mode: u32,
    mesh: u32,
    owner: u32,
    records: *const u32,
    record_count: usize,
    sources: *const i32,
    source_count: usize,
    welds: *const u32,
    weld_count: usize,
) {
    let records = unsafe { from_raw_parts(records, record_count) };
    let sources = unsafe { from_raw_parts(sources, source_count) };
    let welds = unsafe { from_raw_parts(welds, weld_count) };
    let vertex = |index: u32| {
        let row = index as usize;
        VertexKey::new(
            mesh,
            owner,
            sources.get(row).copied().unwrap_or(-1),
            welds.get(row).copied().unwrap_or(index),
        )
    };
    match mode {
        0 => state.apply_batch(
            action,
            records
                .iter()
                .map(|&row| (Key::Vertex(vertex(row)), [mesh, 0, row, 0])),
        ),
        1 | 2 => state.apply_batch(
            action,
            records.chunks_exact(2).map(|edge| {
                let (a, b) = (edge[0], edge[1]);
                (Key::edge(vertex(a), vertex(b)), [mesh, 1, a, b])
            }),
        ),
        3 => state.apply_batch(
            action,
            records.iter().map(|&row| {
                let face = sources[row as usize];
                (Key::Face(mesh, face), [mesh, 2, face as u32, 0])
            }),
        ),
        4 => state.apply_batch(
            action,
            records.chunks_exact(4).map(|triangle| {
                let row = triangle[0];
                (Key::Face(mesh, row as i32), [mesh, 3, row, 0])
            }),
        ),
        _ => (),
    }
}
