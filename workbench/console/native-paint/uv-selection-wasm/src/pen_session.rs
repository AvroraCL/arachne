//! Editable paths and local undo history for a drawing editor.

use super::{
    document_command::is_editor_space,
    pen_gesture::{guide, pointer, AnchorDrag, Point},
    pen_path::{Anchor, PenPath, MAX_PATH_ANCHORS},
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    collections::{HashMap, VecDeque},
    rc::Rc,
    slice::from_raw_parts_mut,
};

const HISTORY_LIMIT: usize = 64;

#[derive(Deserialize, Serialize)]
struct SavedPath {
    id: String,
    name: String,
    geometry: PenPath,
}

#[derive(Clone, Default)]
struct Draft {
    baseline: Option<Rc<SavedPath>>,
    name: String,
    selected: Option<usize>,
    building: bool,
    geometry: Option<PenPath>,
}

impl Draft {
    fn id(&self) -> &str {
        self.baseline.as_ref().map_or("", |path| &path.id)
    }
}

#[derive(Default)]
struct Document {
    draft: Draft,
    undo: VecDeque<Draft>,
    redo: Vec<Draft>,
    missing_id: Option<String>,
}

impl Document {
    fn record(&mut self, before: Draft) {
        self.missing_id = None;
        if self.undo.len() == HISTORY_LIMIT {
            self.undo.pop_front();
        }
        self.undo.push_back(before);
        self.redo.clear();
    }

    // Return whether local history owns this shortcut. Repeating it at
    // either end must never switch to project history.
    fn travel(&mut self, redo: bool) -> bool {
        if redo {
            let Some(next) = self.redo.pop() else {
                return !self.undo.is_empty();
            };
            self.undo
                .push_back(std::mem::replace(&mut self.draft, next));
        } else {
            let Some(previous) = self.undo.pop_back() else {
                return !self.redo.is_empty();
            };
            self.redo.push(std::mem::replace(&mut self.draft, previous));
        }
        true
    }

    fn load(&mut self, saved: Option<SavedPath>) {
        self.missing_id = None;
        self.draft = match saved {
            Some(path) => Draft {
                name: path.name.clone(),
                geometry: Some(path.geometry.clone()),
                baseline: Some(Rc::new(path)),
                ..Draft::default()
            },
            None => Draft::default(),
        };
    }

    // Project undo can remove the displayed path. Keep only its identity,
    // and reload from the project if it returns before another edit.
    fn unload_saved(&mut self) {
        self.missing_id = self.draft.baseline.as_ref().map(|path| path.id.clone());
        self.draft = Draft::default();
        self.reset_history();
    }

    fn sync_saved(&mut self, paths: Vec<SavedPath>) {
        if let Some(id) = &self.missing_id {
            if let Some(path) = paths.into_iter().find(|path| path.id == *id) {
                self.load(Some(path));
            }
            return;
        }
        let Some(baseline) = &self.draft.baseline else {
            return;
        };
        if baseline.name != self.draft.name
            || Some(&baseline.geometry) != self.draft.geometry.as_ref()
        {
            return;
        }
        let saved = paths.into_iter().find(|path| path.id == baseline.id);
        if saved
            .as_ref()
            .is_some_and(|path| path.name == baseline.name && path.geometry == baseline.geometry)
        {
            return;
        }
        if saved.is_some() {
            self.load(saved);
            self.reset_history();
        } else {
            self.unload_saved();
        }
    }

    fn reset_history(&mut self) {
        self.undo.clear();
        self.redo.clear();
    }

    fn finish(&mut self, closed: bool) -> bool {
        if closed {
            if !self
                .draft
                .geometry
                .as_ref()
                .is_some_and(|path| !path.closed && path.anchors.len() >= 2)
            {
                return false;
            }
        } else if !self.draft.building {
            return false;
        }
        self.record(self.draft.clone());
        self.draft.building = false;
        if closed {
            self.draft.geometry.as_mut().unwrap().closed = true;
            self.draft.selected = Some(0);
        }
        true
    }

    fn remove_anchor(&mut self) -> bool {
        let Some(index) = self.draft.selected else {
            return false;
        };
        self.record(self.draft.clone());
        let path = self.draft.geometry.as_mut().unwrap();
        path.anchors.remove(index);
        if path.anchors.len() < 2 {
            path.closed = false;
        }
        self.draft.selected = path
            .anchors
            .len()
            .checked_sub(1)
            .map(|last| index.min(last));
        if self.draft.selected.is_none() {
            self.draft.geometry = None;
            self.draft.building = false;
        }
        true
    }
}

struct Drag {
    before: Draft,
    kind: Option<AnchorDrag>, // None waits for a click on the first anchor.
    down: Point,
    origin: Point,
    moved: bool,
}

#[derive(Default)]
pub(super) struct PenSession {
    owner: Option<String>,
    documents: HashMap<String, Document>,
    drag: Option<Drag>,
    cursor: Option<Point>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", tag = "action")]
enum Action {
    Sync {
        owner: Option<String>,
        paths: Vec<SavedPath>,
        frozen: bool,
    },
    Load {
        path: Option<SavedPath>,
    },
    Name {
        name: String,
    },
    Begin {
        point: Point,
        index: Option<usize>,
        handle: Option<String>,
        snap: bool,
        alt: bool,
    },
    End,
    Cancel,
    Finish {
        closed: bool,
    },
    RemoveAnchor,
    Travel {
        redo: bool,
    },
    Store {
        id: String,
        count: usize,
    },
    Saved {
        owner: String,
        id: String,
        name: String,
    },
    Deleted {
        owner: String,
    },
    Geometry,
}

impl PenSession {
    fn document(&self) -> Option<&Document> {
        self.owner
            .as_ref()
            .and_then(|owner| self.documents.get(owner))
    }

    fn document_mut(&mut self) -> Option<&mut Document> {
        self.owner
            .as_ref()
            .and_then(|owner| self.documents.get_mut(owner))
    }

    pub(super) fn command(&mut self, bytes: &[u8]) -> Value {
        let Ok(action) = serde_json::from_slice(bytes) else {
            return json!({"error": "钢笔操作无效"});
        };
        let result = self.apply(action);
        let view = self.document().map(|doc| {
            let draft = &doc.draft;
            let (count, closed) = draft
                .geometry
                .as_ref()
                .map_or((0, false), |path| (path.anchors.len(), path.closed));
            json!({
                "id": draft.id(), "name": draft.name, "selected": draft.selected,
                "building": draft.building, "closed": closed, "count": count,
            })
        });
        json!({"result": result, "view": view})
    }

    fn apply(&mut self, action: Action) -> Value {
        match action {
            Action::Sync {
                owner,
                paths,
                frozen,
            } => {
                let changed = owner != self.owner;
                if changed {
                    self.cancel();
                    self.owner = owner;
                    self.cursor = None;
                    if let Some(owner) = &self.owner {
                        self.documents.entry(owner.clone()).or_default();
                    }
                }
                if !frozen && self.drag.is_none() {
                    if let Some(doc) = self.document_mut() {
                        doc.sync_saved(paths);
                    }
                }
                return json!(changed);
            }
            Action::Begin {
                point,
                index,
                handle,
                snap,
                alt,
            } => {
                let result = self.begin(point, index, handle.as_deref(), snap, alt);
                return if result == "limit" {
                    json!({"limit": MAX_PATH_ANCHORS})
                } else {
                    json!(result)
                };
            }
            Action::Cancel => return json!(self.cancel()),
            Action::End => {
                if let Some(drag) = self.drag.take() {
                    let doc = self.document_mut().unwrap();
                    if drag.kind.is_none() {
                        if !drag.moved {
                            doc.finish(true);
                            self.cursor = None;
                        }
                    } else if drag.before.geometry != doc.draft.geometry {
                        doc.record(drag.before);
                    }
                }
                return Value::Null;
            }
            Action::Saved { owner, id, name } => {
                if let Some(doc) = self.documents.get_mut(&owner) {
                    let draft = &mut doc.draft;
                    if let Some(geometry) = &draft.geometry {
                        draft.name = name.clone();
                        draft.baseline = Some(Rc::new(SavedPath {
                            id,
                            name,
                            geometry: geometry.clone(),
                        }));
                    }
                    doc.reset_history();
                }
                return Value::Null;
            }
            Action::Deleted { owner } => {
                if let Some(doc) = self.documents.get_mut(&owner) {
                    doc.unload_saved();
                }
                return Value::Null;
            }
            _ => {}
        }
        if self.drag.is_some() {
            return Value::Null;
        }
        let Some(doc) = self.document_mut() else {
            return Value::Null;
        };
        match action {
            Action::Load { path } => {
                doc.load(path);
                doc.reset_history();
            }
            Action::Name { name } => {
                // The field commits a whole edit on blur or Enter. Undoing it
                // must neither remove an anchor nor undo the last project save.
                if doc.draft.geometry.is_some() && doc.draft.name != name {
                    doc.record(doc.draft.clone());
                    doc.draft.name = name;
                }
            }
            Action::Finish { closed } => {
                let changed = doc.finish(closed);
                if changed {
                    self.cursor = None;
                }
                return json!(changed);
            }
            Action::RemoveAnchor => return json!(doc.remove_anchor()),
            Action::Travel { redo } => return json!(doc.travel(redo)),
            Action::Store { id, count } => {
                if let Some(geometry) = &doc.draft.geometry {
                    let draft = &doc.draft;
                    let label = draft.name.trim_matches(is_editor_space);
                    return json!({
                        "id": if draft.id().is_empty() { &id } else { draft.id() },
                        "name": if label.is_empty() { format!("路径 {}", count + 1) } else { label.to_owned() },
                        "geometry": geometry,
                    });
                }
            }
            Action::Geometry => {
                return json!(doc.draft.geometry.as_ref().filter(|path| path.closed))
            }
            _ => unreachable!(),
        }
        Value::Null
    }

    fn begin(
        &mut self,
        down: Point,
        index: Option<usize>,
        handle: Option<&str>,
        snap: bool,
        alt: bool,
    ) -> &'static str {
        if self.drag.is_some() {
            return "ignored";
        }
        let Some(doc) = self.document_mut() else {
            return "ignored";
        };
        let draft = &mut doc.draft;
        let before = draft.clone();
        let kind = if let Some(index) = index {
            let Some(path) = &mut draft.geometry else {
                return "ignored";
            };
            if index == 0 && handle.is_none() && !alt && draft.building && path.anchors.len() >= 2 {
                self.drag = Some(Drag {
                    before,
                    kind: None,
                    down,
                    origin: down,
                    moved: false,
                });
                return "drag";
            }
            let Some(anchor) = path.anchors.get_mut(index) else {
                return "ignored";
            };
            draft.selected = Some(index);
            match handle {
                Some("incoming") => AnchorDrag::Incoming,
                Some("outgoing") => AnchorDrag::Outgoing,
                _ if alt => {
                    anchor.incoming = None;
                    anchor.outgoing = None;
                    AnchorDrag::New
                }
                _ => AnchorDrag::Point,
            }
        } else {
            let previous = draft.building.then(|| {
                draft
                    .geometry
                    .as_ref()
                    .unwrap()
                    .anchors
                    .last()
                    .unwrap()
                    .point
            });
            let Some(point) = pointer(down, previous.filter(|_| snap)) else {
                return "ignored";
            };
            if !draft.building {
                *draft = Draft {
                    building: true,
                    geometry: Some(PenPath {
                        closed: false,
                        anchors: Vec::new(),
                    }),
                    ..Draft::default()
                };
            }
            let anchors = &mut draft.geometry.as_mut().unwrap().anchors;
            if anchors.len() == MAX_PATH_ANCHORS {
                return "limit";
            }
            draft.selected = Some(anchors.len());
            anchors.push(Anchor {
                point,
                incoming: None,
                outgoing: None,
            });
            AnchorDrag::New
        };
        let origin = draft.geometry.as_ref().unwrap().anchors[draft.selected.unwrap()].point;
        self.drag = Some(Drag {
            before,
            kind: Some(kind),
            down,
            origin,
            moved: false,
        });
        "drag"
    }

    fn cancel(&mut self) -> bool {
        let Some(drag) = self.drag.take() else {
            return false;
        };
        self.document_mut().unwrap().draft = drag.before;
        true
    }
}

#[no_mangle]
pub extern "C" fn move_image_pen(
    state: &mut PenSession,
    x: f64,
    y: f64,
    dx: f64,
    dy: f64,
    snap: bool,
    alt: bool,
) -> bool {
    let Some(drag) = &mut state.drag else {
        let Some(doc) = state.document().filter(|doc| doc.draft.building) else {
            return false;
        };
        let previous = doc
            .draft
            .geometry
            .as_ref()
            .unwrap()
            .anchors
            .last()
            .unwrap()
            .point;
        state.cursor = pointer([x, y], snap.then_some(previous));
        return true;
    };
    if !drag.moved && dx.hypot(dy) < 3.0 {
        return false;
    }
    drag.moved = true;
    let Some(kind) = drag.kind else {
        return false;
    };
    let doc = state
        .documents
        .get_mut(state.owner.as_ref().unwrap())
        .unwrap();
    let anchor = &mut doc.draft.geometry.as_mut().unwrap().anchors[doc.draft.selected.unwrap()];
    kind.apply(anchor, [x, y], drag.down, drag.origin, snap, alt);
    true
}

#[no_mangle]
pub extern "C" fn clear_image_pen_cursor(state: &mut PenSession) -> bool {
    state.cursor.take().is_some()
}

/// # Safety
/// Output has two records of six f64 values per anchor in the current view.
#[no_mangle]
pub unsafe extern "C" fn render_image_pen(state: &PenSession, out: *mut [Point; 3]) -> usize {
    let Some(doc) = state.document() else {
        return 0;
    };
    let Some(path) = &doc.draft.geometry else {
        return 0;
    };
    let count = path.anchors.len();
    let values = unsafe { from_raw_parts_mut(out, count * 2) };
    let (anchors, cubics) = values.split_at_mut(count);
    for (output, anchor) in anchors.iter_mut().zip(&path.anchors) {
        *output = anchor.controls();
    }
    let cursor = if doc.draft.building && state.drag.is_none() {
        state.cursor
    } else {
        None
    };
    let edges = guide(anchors, cubics, path.closed, cursor);
    let mut flags = 0;
    if let Some(index) = doc.draft.selected {
        let anchor = &path.anchors[index];
        for (bit, handle) in [anchor.incoming, anchor.outgoing].into_iter().enumerate() {
            if handle.is_some_and(|point| point.into_iter().any(|value| value != 0.0)) {
                flags |= 1 << bit;
            }
        }
    }
    (edges << 2) | flags
}
