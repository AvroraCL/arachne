//! Edit-mode operations use the authored polygon boundary. Never expose tessellation
//! edges to the selection, or disconnect two loops just because their UVs differ.
use super::{EditSelection, Key, VertexKey};
use crate::model_aliases::first_visit;
use indexmap::IndexMap;
use std::{
    collections::{HashMap, HashSet},
    slice::from_raw_parts,
};

type Row = [u32; 4];
type Edge = [VertexKey; 2];

#[derive(Clone, Copy)]
struct Segment {
    vertices: Edge,
    row: Row,
}
impl Segment {
    fn key(self) -> Key {
        Key::Edge(self.vertices)
    }
    fn endpoints(self) -> [(Key, Row); 2] {
        let [mesh, _, a, b] = self.row;
        [
            (Key::Vertex(self.vertices[0]), [mesh, 0, a, 0]),
            (Key::Vertex(self.vertices[1]), [mesh, 0, b, 0]),
        ]
    }
}

fn take<'a>(data: &mut &'a [u32], n: usize) -> Option<&'a [u32]> {
    let (head, tail) = data.split_at_checked(n)?;
    *data = tail;
    Some(head)
}

// Mesh, vertex count, face count, authored vertex IDs, (polygon ID, boundary
// length) pairs and local edge indices. Reuse one polygon buffer for each pass.
fn visit(
    mut data: &[u32],
    owner: u32,
    mut visit_face: impl FnMut(Key, Row, &[Segment]),
) -> Option<()> {
    let mut edges = Vec::new();
    while !data.is_empty() {
        let &[mesh, n, m] = take(&mut data, 3)?.first_chunk::<3>()?;
        let ids = take(&mut data, n as usize)?;
        let vertex = |i: u32| {
            let id = *ids.get(i as usize)? as i32;
            (id >= 0).then(|| VertexKey::new(mesh, owner, id, 0))
        };
        let spans = take(&mut data, (m as usize).checked_mul(2)?)?;
        for &[face, len] in spans.as_chunks::<2>().0 {
            edges.clear();
            for &[a, b] in take(&mut data, (len as usize).checked_mul(2)?)?
                .as_chunks::<2>()
                .0
            {
                let (mut u, mut v) = (vertex(a)?, vertex(b)?);
                if u == v {
                    continue;
                }
                let mut row = [mesh, 1, a, b];
                if u > v {
                    std::mem::swap(&mut u, &mut v);
                    row.swap(2, 3);
                }
                edges.push(Segment {
                    vertices: [u, v],
                    row,
                });
            }
            visit_face(Key::Face(mesh, face as i32), [mesh, 2, face, 0], &edges);
        }
    }
    Some(())
}

// Ordinary conversion requires a complete boundary. Ctrl expands upward
// through any incident component, and drops the frontier when going down.
// Precompute implied edges/vertices for mixed selections across UV splits.
fn convert(
    state: &mut EditSelection,
    data: &[u32],
    owner: u32,
    from: u32,
    to: u32,
    expand: bool,
    capacity: usize,
) -> Option<()> {
    let same_kind = |k: &Key| {
        matches!(
            (k, from),
            (Key::Vertex(_), 0) | (Key::Edge(_), 1) | (Key::Face(..), 2)
        )
    };
    let mixed = !state.items.keys().all(same_kind);
    // Polygon boundaries revisit endpoints. Cache authored IDs within this
    // owner only, using the pick count as a bound even for sparse ID spaces.
    let words = state.items.len().div_ceil(32);
    let mut vertices = Vec::new();
    if !mixed && from == 0 {
        vertices.resize(words, 0u32);
        for key in state.items.keys() {
            let Key::Vertex(v) = key else { continue };
            if v.authored && v.scope == owner && ((v.vertex / 32) as usize) < words {
                first_visit(&mut vertices, v.vertex);
            }
        }
    }
    let has = |key: &Key| {
        if !mixed && !same_kind(key) {
            return false;
        }
        // visit() only emits authored vertices from this owner.
        if let Key::Vertex(v) = key {
            if let Some(word) = vertices.get((v.vertex / 32) as usize) {
                return word & (1 << (v.vertex % 32)) != 0;
            }
        }
        state.items.contains_key(key)
    };
    let mut implied = HashSet::new();
    let mut outside = HashSet::new();
    if mixed || expand && to < from {
        visit(data, owner, |face, _, edges| {
            let picked = has(&face);
            for seg in edges {
                if picked || has(&seg.key()) {
                    implied.insert(seg.key());
                    implied.extend(seg.vertices.map(Key::Vertex));
                }
                if expand && to < from && (from == 2 && !picked || from == 1 && !has(&seg.key())) {
                    outside.insert(seg.key());
                    outside.extend(seg.vertices.map(Key::Vertex));
                }
            }
        })?;
    }
    let selected = |key: &Key| has(key) || !implied.is_empty() && implied.contains(key);
    let allowed = |key: &Key| outside.is_empty() || !outside.contains(key);
    let mut emitted = if to == 0 { vec![0; words] } else { Vec::new() };
    // Keep the first local representative. Larger IDs still use next.entry.
    let mut fresh = |key: Key| match key {
        Key::Vertex(v) if ((v.vertex / 32) as usize) < emitted.len() => {
            first_visit(&mut emitted, v.vertex)
        }
        _ => true,
    };
    let mut next = IndexMap::new();
    // A full selection can size its destination from the authored topology.
    // Omitted hints are zero and never affect which rows are emitted.
    if capacity > 0 && capacity <= data.len() {
        let _ = next.try_reserve_exact(capacity);
    }
    visit(data, owner, |face, row, edges| {
        if edges.is_empty() {
            return;
        }
        let touching = |seg: &Segment| {
            selected(&seg.key()) || seg.vertices.iter().any(|&v| selected(&Key::Vertex(v)))
        };
        let full = |seg: &Segment| {
            selected(&seg.key()) || seg.vertices.iter().all(|&v| selected(&Key::Vertex(v)))
        };
        if to == 2 {
            let keep = if from == 2 {
                has(&face)
            } else if from == 1 {
                let edge_picked = |e: &Segment| {
                    state.items.contains_key(&e.key()) || mixed && implied.contains(&e.key())
                };
                if expand {
                    edges.iter().any(edge_picked)
                } else {
                    edges.iter().all(edge_picked)
                }
            } else if expand {
                edges.iter().any(touching)
            } else {
                edges.iter().all(full)
            };
            if keep {
                next.insert(face, row);
            }
            return;
        }
        let face_picked = has(&face);
        for &seg in edges {
            let picked = face_picked || selected(&seg.key());
            if to == 0 {
                for (key, entry) in seg.endpoints() {
                    if (picked || selected(&key)) && allowed(&key) && fresh(key) {
                        next.entry(key).or_insert(entry);
                    }
                }
            } else if allowed(&seg.key())
                && (picked || from == 0 && if expand { touching(&seg) } else { full(&seg) })
            {
                next.entry(seg.key()).or_insert(seg.row);
            }
        }
    })?;
    state.items = next;
    Some(())
}

fn adjacent(
    state: &mut EditSelection,
    data: &[u32],
    owner: u32,
    kind: u32,
    grow: bool,
) -> Option<()> {
    // Find the fixed frontier first. Editing the incoming selection in this
    // traversal would let one keystroke flood through the whole mesh.
    let mut frontier = HashSet::new();
    let seed = |key: &Key| state.items.contains_key(key) == grow;
    visit(data, owner, |face, _, edges| {
        if kind == 2 && !seed(&face) {
            return;
        }
        for &seg in edges {
            if kind == 2 {
                frontier.insert(seg.key());
            } else if kind == 1 {
                if seed(&seg.key()) {
                    frontier.extend(seg.vertices.map(Key::Vertex));
                }
            } else {
                for [a, b] in [seg.vertices, [seg.vertices[1], seg.vertices[0]]] {
                    if seed(&Key::Vertex(a)) {
                        frontier.insert(Key::Vertex(b));
                    }
                }
            }
        }
    })?;
    if !grow {
        state.items.retain(|key, _| match key {
            Key::Vertex(_) => !frontier.contains(key),
            Key::Edge(v) => !v.iter().any(|&i| frontier.contains(&Key::Vertex(i))),
            _ => true,
        });
        if kind != 2 {
            return Some(());
        }
    }
    let mut trim = HashSet::new();
    visit(data, owner, |face, row, edges| {
        if kind == 2 {
            if edges.iter().any(|seg| frontier.contains(&seg.key())) {
                if grow {
                    state.items.entry(face).or_insert(row);
                } else {
                    trim.insert(face);
                }
            }
        } else {
            for &seg in edges {
                if kind == 1 {
                    if seg
                        .vertices
                        .iter()
                        .any(|&v| frontier.contains(&Key::Vertex(v)))
                    {
                        state.items.entry(seg.key()).or_insert(seg.row);
                    }
                } else {
                    for (key, entry) in seg.endpoints() {
                        if frontier.contains(&key) {
                            state.items.entry(key).or_insert(entry);
                        }
                    }
                }
            }
        }
    })?;
    if !trim.is_empty() {
        state.items.retain(|key, _| !trim.contains(key));
    }
    Some(())
}

#[derive(Default)]
struct Incidence {
    row: Row,
    faces: Vec<Key>,
    opposites: Vec<Edge>,
    irregular: bool,
}
fn follow(
    state: &mut EditSelection,
    data: &[u32],
    owner: u32,
    ring: bool,
    seed: Option<Edge>,
) -> Option<()> {
    let mut links = HashMap::<Edge, Incidence>::new();
    let mut stars = HashMap::<VertexKey, Vec<Edge>>::new();
    visit(data, owner, |face, _, edges| {
        for seg in edges {
            let link = links.entry(seg.vertices).or_default();
            if !ring && link.faces.is_empty() {
                for v in seg.vertices {
                    stars.entry(v).or_default().push(seg.vertices);
                }
            }
            link.row = seg.row;
            link.faces.push(face);
            if edges.len() != 4 {
                link.irregular = true;
            } else if ring {
                // Boundaries are unordered after a material split. The
                // opposite edge in a quad has no shared endpoint.
                let mut others = edges
                    .iter()
                    .filter(|other| other.vertices.iter().all(|v| !seg.vertices.contains(v)));
                if let (Some(edge), None) = (others.next(), others.next()) {
                    link.opposites.push(edge.vertices);
                }
            }
        }
    })?;
    if let Some(edge) = seed {
        state.items.insert(Key::Edge(edge), links.get(&edge)?.row);
    }
    let mut pending: Vec<_> = state
        .items
        .keys()
        .filter_map(|k| if let Key::Edge(e) = k { Some(*e) } else { None })
        .collect();
    while let Some(current) = pending.pop() {
        let link = links.get(&current)?;
        if link.faces.len() > 2 {
            continue;
        }
        let mut extend = |edge: Edge| {
            if let Some(next) = links.get(&edge) {
                if next.faces.len() > 2 || state.items.contains_key(&Key::Edge(edge)) {
                    return;
                }
                state.items.insert(Key::Edge(edge), next.row);
                pending.push(edge);
            }
        };
        if ring {
            for &edge in &link.opposites {
                extend(edge);
            }
        } else {
            for v in current {
                let star = stars.get(&v)?;
                // Continue through a regular quad vertex, or along a
                // boundary through a T vertex. Stop before a pole or fork.
                if !(star.len() == 4 || star.len() == 3 && link.faces.len() == 1)
                    || star
                        .iter()
                        .any(|e| links[e].irregular || links[e].faces.len() > 2)
                {
                    continue;
                }
                let mut candidates = star
                    .iter()
                    .filter(|e| links[*e].faces.iter().all(|id| !link.faces.contains(id)));
                if let (Some(&edge), None) = (candidates.next(), candidates.next()) {
                    extend(edge);
                }
            }
        }
    }
    Some(())
}

// Build a separate path first. The seed decides whether Shift removes the
// entire path or extends it, without disturbing other meshes or pick kinds.
fn pick_path(
    state: &mut EditSelection,
    data: &[u32],
    owner: u32,
    kind: u32,
    ring: bool,
    toggle: bool,
    edge: Edge,
) -> Option<()> {
    let mut path = EditSelection::default();
    follow(&mut path, data, owner, ring || kind == 2, Some(edge))?;
    let remove = match kind {
        0 => {
            convert(&mut path, data, owner, 1, 0, false, 0)?;
            edge.iter()
                .all(|&v| state.items.contains_key(&Key::Vertex(v)))
        }
        1 => state.items.contains_key(&Key::Edge(edge)),
        2 => {
            // A face loop crosses opposite edges in each quad. Stop at
            // triangles and poles instead of including their other faces.
            let mut faces = IndexMap::new();
            let mut hit_selected = false;
            visit(data, owner, |face, row, segments| {
                if segments.len() == 4
                    && segments
                        .iter()
                        .any(|seg| path.items.contains_key(&seg.key()))
                {
                    faces.insert(face, row);
                    if segments.iter().any(|seg| seg.vertices == edge)
                        && state.items.contains_key(&face)
                    {
                        hit_selected = true;
                    }
                }
            })?;
            if faces.is_empty() {
                return None;
            }
            path.items = faces;
            hit_selected
        }
        _ => return None,
    };
    if toggle {
        state.apply_batch(if remove { 2 } else { 1 }, path.items.into_iter());
    } else {
        state.items = path.items;
    }
    Some(())
}

/// # Safety
/// The live selection is disjoint from the initialized topology word slice.
#[no_mangle]
pub unsafe extern "C" fn pick_model_loop(
    state: &mut EditSelection,
    owner: u32,
    kind: u32,
    ring: bool,
    toggle: bool,
    a: i32,
    b: i32,
    words: *const u32,
    word_count: usize,
) -> bool {
    if a < 0 || b < 0 || a == b || word_count == 0 {
        return false;
    }
    let edge = [a.min(b), a.max(b)].map(|id| VertexKey::new(0, owner, id, 0));
    let data = unsafe { from_raw_parts(words, word_count) };
    pick_path(state, data, owner, kind, ring, toggle, edge).is_some()
}

fn boundary(state: &mut EditSelection, data: &[u32], owner: u32) -> Option<()> {
    let mut counts = IndexMap::new();
    visit(data, owner, |_, _, edges| {
        for &segment in edges {
            counts
                .entry(segment.key())
                .and_modify(|row| *row = None)
                .or_insert(Some(segment.row));
        }
    })?;
    state.items = counts
        .into_iter()
        .filter_map(|(key, row)| row.map(|value| (key, value)))
        .collect();
    Some(())
}

/// # Safety
/// The selection handle is live. The data slice is initialized for word_count
/// u32s and is not aliased with the selection.
#[no_mangle]
pub unsafe extern "C" fn change_model_edit_selection(
    state: &mut EditSelection,
    owner: u32,
    kind: u32,
    action: u32,
    words: *const u32,
    word_count: usize,
    capacity: usize,
) -> bool {
    if kind > 2 || word_count == 0 {
        return false;
    }
    let data = unsafe { from_raw_parts(words, word_count) };
    match action {
        0..=2 => convert(state, data, owner, kind, action, false, capacity),
        8..=10 => convert(state, data, owner, kind, action - 8, true, 0),
        3 | 4 => adjacent(state, data, owner, kind, action == 3),
        5 | 6 if kind == 1 => follow(state, data, owner, action == 6, None),
        7 if kind == 1 => boundary(state, data, owner),
        _ => None,
    }
    .is_some()
}

#[test]
fn conversion_keeps_implied_picks_and_excludes_shared_frontiers() {
    let data = [
        0, 4, 2, 0, 1, 2, 3, 10, 3, 11, 3, 0, 1, 1, 2, 2, 0, 2, 1, 1, 3, 3, 2,
    ];
    let mut state = EditSelection::default();
    let first_face = Key::Face(0, 10);
    state.items.insert(first_face, [0, 2, 10, 0]);
    // Lowering with Ctrl removes the endpoints shared with face 11.
    convert(&mut state, &data, 7, 2, 0, true, 0).unwrap();
    assert_eq!(
        state.items.values().copied().collect::<Vec<_>>(),
        [[0, 0, 0, 0]]
    );
    state.items.clear();
    // The explicit vertex and the vertices implied by the first face
    // complete the second triangle in a mixed selection.
    state.items.insert(first_face, [0, 2, 10, 0]);
    state
        .items
        .insert(Key::Vertex(VertexKey::new(0, 7, 3, 0)), [0, 0, 3, 0]);
    convert(&mut state, &data, 7, 0, 2, false, 0).unwrap();
    assert_eq!(
        state.items.values().copied().collect::<Vec<_>>(),
        [[0, 2, 10, 0], [0, 2, 11, 0]]
    );
}

#[test]
fn conversion_capacity_is_only_a_hint() {
    let data = [3, 3, 1, 4, 5, 6, 12, 3, 0, 1, 1, 2, 2, 0];
    for capacity in [0, 1, 3, 8, usize::MAX] {
        let mut state = EditSelection::default();
        state.items.insert(Key::Face(3, 12), [3, 2, 12, 0]);
        convert(&mut state, &data, 7, 2, 0, false, capacity).unwrap();
        assert_eq!(
            state.items.values().copied().collect::<Vec<_>>(),
            [[3, 0, 0, 0], [3, 0, 1, 0], [3, 0, 2, 0]]
        );
    }
}

#[test]
fn authored_vertices_ignore_wrong_scope_and_local_welds_and_keep_sparse_ids() {
    let data = [11, 3, 1, 0, 1, i32::MAX as u32, 4, 3, 0, 1, 1, 2, 2, 0];
    let mut state = EditSelection::default();
    for (owner, source, weld) in [(1, 0, 0), (7, -1, 0), (7, 1, 0), (7, i32::MAX, 0)] {
        state.items.insert(
            Key::Vertex(VertexKey::new(11, owner, source, weld)),
            [11, 0, 0, 0],
        );
    }
    convert(&mut state, &data, 7, 0, 1, false, 0).unwrap();
    assert_eq!(
        state.items.values().copied().collect::<Vec<_>>(),
        [[11, 1, 1, 2]]
    );
    convert(&mut state, &data, 7, 1, 0, false, 0).unwrap();
    assert_eq!(
        state.items.values().copied().collect::<Vec<_>>(),
        [[11, 0, 1, 0], [11, 0, 2, 0]]
    );
}
