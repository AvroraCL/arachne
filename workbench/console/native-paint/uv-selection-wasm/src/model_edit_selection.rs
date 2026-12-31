//! Stable edit-mode selection across authored vertices and split primitives.

mod neighborhood;

use indexmap::{map::Entry, IndexMap};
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
    pending: Option<Vec<bool>>,
    output: Vec<[u32; 4]>,
}

impl EditSelection {
    fn apply(&mut self, action: u32, key: Key, item: [u32; 4]) {
        match action {
            0 => {
                self.items.insert(key, item);
            }
            1 => {
                self.items.entry(key).or_insert(item);
            }
            3 if !self.excluded.contains(&key) => {
                self.items.entry(key).or_insert(item);
            }
            6 => {
                self.excluded.insert(key);
            }
            4 => match self.items.entry(key) {
                Entry::Occupied(entry) => {
                    entry.shift_remove();
                }
                Entry::Vacant(entry) => {
                    entry.insert(item);
                }
            },
            _ => (),
        }
    }

    fn compact(&mut self, removed: Vec<bool>) {
        if !removed.is_empty() {
            let mut flags = removed.into_iter();
            self.items.retain(|_, _| !flags.next().unwrap_or(false));
        }
    }

    fn apply_batch(&mut self, action: u32, entries: impl Iterator<Item = (Key, [u32; 4])>) {
        if action == 2 || action == 5 {
            let toggle = action == 5;
            // A marquee may toggle thousands of rows. Keep original indices
            // stable until all hits have been processed, then compact once.
            let original = self.items.len();
            let mut local = Vec::new();
            let removed = self.pending.as_mut().unwrap_or(&mut local);
            for (key, item) in entries {
                // Aliases in this or another material share a single toggle.
                if toggle && !self.excluded.insert(key) {
                    continue;
                }
                match self.items.entry(key) {
                    Entry::Occupied(entry) => {
                        if removed.len() <= entry.index() {
                            removed.resize(original, false);
                        }
                        removed[entry.index()] = true;
                    }
                    Entry::Vacant(entry) => {
                        if toggle {
                            entry.insert(item);
                        }
                    }
                }
            }
            self.compact(local);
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
pub extern "C" fn reset_model_edit_selection(
    state: &mut EditSelection,
    action: u32,
    capacity: usize,
) {
    match action {
        0 => {
            state.items.clear();
            // Full selections arrive in material-sized batches. Reserve the
            // rows once, avoiding repeated heap growth as the map doubles.
            if capacity > state.items.capacity() {
                let _ = state.items.try_reserve_exact(capacity);
            }
        }
        1 => state.excluded = std::mem::take(&mut state.items).into_keys().collect(),
        2 => {
            if let Some(removed) = state.pending.take() {
                state.compact(removed);
            }
            state.excluded.clear();
        }
        // One box operation can span many material primitives. Callers
        // without this hint still receive immediate, per-primitive updates.
        4 => state.pending = Some(Vec::new()),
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn capacity_hint_keeps_selection_empty_and_reuses_allocations() {
        let mut state = EditSelection::default();
        reset_model_edit_selection(&mut state, 0, 1024);
        let capacity = state.items.capacity();
        assert!(capacity >= 1024);
        assert!(state.items.is_empty());
        toggle_model_edit_item(&mut state, 0, 7, 0, 2, 0, 2, -1, 0, 0, 0);
        reset_model_edit_selection(&mut state, 0, 0);
        assert!(state.items.is_empty());
        assert_eq!(state.items.capacity(), capacity);
        reset_model_edit_selection(&mut state, 0, usize::MAX);
        assert_eq!(state.items.capacity(), capacity);
    }

    #[test]
    fn repeated_toggles_keep_survivor_order_and_update_the_active_material() {
        let mut state = EditSelection::default();
        for (mesh, id) in [(0, 2), (0, 3), (0, 5), (1, 3), (1, 6), (1, 3)] {
            toggle_model_edit_item(&mut state, mesh, 7, 0, id, 0, id as i32, -1, 0, 0, 0);
        }
        assert_eq!(
            state
                .items
                .values()
                .map(|row| (row[0], row[2]))
                .collect::<Vec<_>>(),
            [(0, 2), (0, 5), (1, 6), (1, 3)]
        );
    }

    #[test]
    fn batch_toggle_keeps_survivor_order_and_first_representatives_across_materials() {
        let mut state = EditSelection::default();
        let row = |mesh, id| {
            (
                Key::Vertex(VertexKey::new(mesh, 8, id, 0)),
                [mesh, 0, id as u32, 0],
            )
        };
        state.apply_batch(0, (0..7).map(|id| row(1, id)));
        reset_model_edit_selection(&mut state, 4, 0);
        state.apply_batch(5, [3, 8, 3, 1, 9, 0, 8].map(|id| row(2, id)).into_iter());
        state.apply_batch(5, [8, 3, 10, 6, 9].map(|id| row(3, id)).into_iter());
        reset_model_edit_selection(&mut state, 2, 0);
        let selected =
            |s: &EditSelection| s.items.values().map(|v| (v[0], v[2])).collect::<Vec<_>>();
        assert_eq!(
            selected(&state),
            [(1, 2), (1, 4), (1, 5), (2, 8), (2, 9), (3, 10)]
        );
        state.apply_batch(2, [9, 4, 14, 9].map(|id| row(1, id)).into_iter());
        assert_eq!(selected(&state), [(1, 2), (1, 5), (2, 8), (3, 10)]);
    }
}
