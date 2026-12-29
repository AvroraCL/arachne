//! Edit-mode operations use the authored polygon boundary. Never expose tessellation
//! edges to the selection, or disconnect two loops just because their UVs differ.
use super::{EditSelection, Key, VertexKey};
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
) -> Option<()> {
    let has = |k: &Key| state.items.contains_key(k);
    let mixed = state.items.keys().any(|k| {
        !matches!(
            (k, from),
            (Key::Vertex(_), 0) | (Key::Edge(_), 1) | (Key::Face(..), 2)
        )
    });
    let mut implied = HashSet::new();
    let mut outside = HashSet::new();
    if mixed || expand && to < from {
        visit(data, owner, |face, _, edges| {
            for seg in edges {
                if has(&face) || has(&seg.key()) {
                    implied.insert(seg.key());
                    implied.extend(seg.vertices.map(Key::Vertex));
                }
                if expand
                    && to < from
                    && (from == 2 && !has(&face) || from == 1 && !has(&seg.key()))
                {
                    outside.insert(seg.key());
                    outside.extend(seg.vertices.map(Key::Vertex));
                }
            }
        })?;
    }
    let selected = |key: &Key| has(key) || implied.contains(key);
    let mut next = IndexMap::new();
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
                if expand {
                    edges.iter().any(|e| selected(&e.key()))
                } else {
                    edges.iter().all(|e| selected(&e.key()))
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
        for &seg in edges {
            let picked = has(&face) || selected(&seg.key());
            if to == 0 {
                for (key, entry) in seg.endpoints() {
                    if (picked || selected(&key)) && !outside.contains(&key) {
                        next.entry(key).or_insert(entry);
                    }
                }
            } else if !outside.contains(&seg.key())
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
            convert(&mut path, data, owner, 1, 0, false)?;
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
) -> bool {
    if kind > 2 || word_count == 0 {
        return false;
    }
    let data = unsafe { from_raw_parts(words, word_count) };
    match action {
        0..=2 => convert(state, data, owner, kind, action, false),
        8..=10 => convert(state, data, owner, kind, action - 8, true),
        3 | 4 => adjacent(state, data, owner, kind, action == 3),
        5 | 6 if kind == 1 => follow(state, data, owner, action == 6, None),
        7 if kind == 1 => boundary(state, data, owner),
        _ => None,
    }
    .is_some()
}
