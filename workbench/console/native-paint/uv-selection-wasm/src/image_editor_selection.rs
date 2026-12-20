//! Select and restore a canvas's image target independently of other canvases.

use super::layer_batch::identifier;
use serde::Deserialize;
use serde_json::{json, Map, Value};

const RECENT_PROJECTS: usize = 32;

#[derive(Default)]
pub struct ImageEditorSelection {
    project: Option<String>,
    current: Option<Value>,
    saved: Map<String, Value>,
}

#[derive(Deserialize)]
#[serde(
    tag = "action",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
enum Request {
    Initialize {
        saved: Option<Map<String, Value>>,
    },
    Visit {
        project: Option<String>,
        shared: Option<Value>,
    },
    Remember {
        selection: Option<Value>,
        force: bool,
    },
    CanPublishInitial {
        layers: Vec<String>,
    },
    Tabs {
        documents: Vec<String>,
        order: Vec<String>,
        closed: Vec<String>,
        active: Option<String>,
        close: Option<String>,
        move_tab: Option<TabMove>,
    },
    Snapshot,
}

#[derive(Deserialize)]
struct TabMove {
    id: String,
    target: String,
    after: bool,
}

// The project owns the images. Closing or sorting only changes a canvas's view.
// Resolve by id so a rename, removal or a new document cannot shift a stale index.
fn tabs(
    documents: Vec<String>,
    order: Vec<String>,
    closed: Vec<String>,
    active: Option<String>,
    close: Option<String>,
    move_tab: Option<TabMove>,
) -> Value {
    use std::collections::HashSet;
    let mut remaining: HashSet<_> = documents.iter().cloned().collect();
    let mut closed: Vec<_> = closed
        .into_iter()
        .filter(|id| Some(id) != active.as_ref() && remaining.remove(id))
        .collect();
    let mut open: Vec<_> = order
        .into_iter()
        .chain(documents)
        .filter(|id| remaining.remove(id))
        .collect();
    let mut index = active
        .as_ref()
        .and_then(|id| open.iter().position(|x| x == id));
    if let Some(id) = close {
        if let Some(i) = open.iter().position(|x| x == &id) {
            closed.push(open.remove(i));
            index = index.map(|n| if n > i { n - 1 } else { n });
        }
    }
    let current = open
        .get(index.unwrap_or(0))
        .or_else(|| open.last())
        .cloned();
    if let Some(m) = move_tab {
        if m.id != m.target && open.contains(&m.target) {
            if let Some(i) = open.iter().position(|id| id == &m.id) {
                let item = open.remove(i);
                if let Some(at) = open.iter().position(|id| id == &m.target) {
                    open.insert(at + usize::from(m.after), item);
                }
            }
        }
    }
    json!({"order":open,"closed":closed,"active":current})
}

impl ImageEditorSelection {
    fn remember(&mut self, next: Option<Value>) -> bool {
        self.current = next;
        let Some(project) = &self.project else {
            return false;
        };
        if let Some(selection) = &self.current {
            self.saved.insert(project.clone(), selection.clone());
        } else {
            self.saved.shift_remove(project);
        }
        if self.saved.len() > RECENT_PROJECTS {
            let oldest = self.saved.keys().next().unwrap().clone();
            self.saved.shift_remove(&oldest);
        }
        true
    }

    pub(super) fn process(&mut self, bytes: &[u8]) -> Value {
        match serde_json::from_slice(bytes) {
            Ok(Request::Initialize { saved }) => {
                if let Some(saved) = saved {
                    let skip = saved.len().saturating_sub(RECENT_PROJECTS);
                    self.saved = saved
                        .into_iter()
                        .skip(skip)
                        .filter(|(id, selection)| identifier(id) && selection.is_object())
                        .collect();
                }
                Value::Null
            }
            Ok(Request::Visit { project, shared }) => {
                self.project = project;
                self.current = self
                    .project
                    .as_ref()
                    .and_then(|id| self.saved.get(id))
                    .cloned();
                let dirty = self.project.is_some()
                    && self.current.is_none()
                    && shared.is_some()
                    && self.remember(shared);
                json!({"selection": self.current, "dirty": dirty})
            }
            Ok(Request::Remember { selection, force }) => {
                if !force && self.current == selection {
                    return Value::Null;
                }
                let dirty = self.remember(selection);
                json!({"selection": self.current, "dirty": dirty})
            }
            Ok(Request::CanPublishInitial { layers }) => {
                let Some(selection) = &self.current else {
                    return Value::Bool(false);
                };
                let layer = &selection["layerId"];
                json!(if layers.is_empty() {
                    layer.is_null()
                } else {
                    layer
                        .as_str()
                        .is_some_and(|id| layers.iter().any(|layer| layer == id))
                })
            }
            Ok(Request::Tabs {
                documents,
                order,
                closed,
                active,
                close,
                move_tab,
            }) => tabs(documents, order, closed, active, close, move_tab),
            Ok(Request::Snapshot) => json!(self.saved),
            Err(_) => Value::Null,
        }
    }
}

#[no_mangle]
pub extern "C" fn new_image_editor_selection() -> *mut ImageEditorSelection {
    Box::into_raw(Box::new(ImageEditorSelection::default()))
}

/// # Safety
/// The host owns the selection handle and releases it once when the canvas closes.
#[no_mangle]
pub unsafe extern "C" fn free_image_editor_selection(selection: *mut ImageEditorSelection) {
    drop(unsafe { Box::from_raw(selection) });
}
