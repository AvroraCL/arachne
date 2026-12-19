//! Shared browser editor state. Documents, graphs and preview pixels stay in the host.

use serde::Deserialize;
use serde_json::{json, Value};
use std::collections::HashSet;

#[derive(Deserialize, PartialEq)]
struct Revision {
    id: String,
    revision: u64,
}

#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
enum DraftKind {
    Brush,
    Node,
}

#[derive(Deserialize)]
#[serde(
    tag = "action",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
enum Request {
    DrawingSource {
        mask_target: bool,
        document: Option<String>,
        map: Option<String>,
        mask: Option<String>,
    },
    BrushBlocked {
        active: String,
        hit: Option<String>,
        locked: bool,
        hidden: bool,
        missing: bool,
        mask: bool,
    },
    Publish {
        next: Revision,
        visit: Option<u64>,
    },
    Draft {
        owner: String,
        origin: Option<DraftOrigin>,
        kind: DraftKind,
        preview: bool,
        target_exists: bool,
        operation: Option<Operation>,
    },
    ExternalDraft {
        preview: bool,
    },
    Select {
        edit: SelectionEdit,
    },
    Frame {
        origin: Option<Revision>,
    },
    Write {
        origin: Option<Revision>,
        visit: Option<u64>,
    },
    AfterStrokes {
        origin: Revision,
        visit: u64,
        ids: HashSet<String>,
        receipts: Vec<StrokeReceipt>,
    },
    History {
        origin: Option<Revision>,
        visit: u64,
    },
}

#[derive(Deserialize, PartialEq)]
struct Target {
    library: Option<String>,
    id: Option<String>,
}

#[derive(Deserialize)]
struct StrokeReceipt {
    id: String,
    revision: u64,
}

#[derive(Deserialize, PartialEq)]
struct DraftOrigin {
    #[serde(flatten)]
    project: Revision,
    target: Option<Target>,
}

struct Draft {
    owner: String,
    origin: DraftOrigin,
}

#[derive(Default, Deserialize, PartialEq)]
#[serde(rename_all = "lowercase")]
enum Domain {
    #[default]
    Material,
    Image,
}

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
enum SelectionEdit {
    Domain { next: Domain },
    ActivateImage { id: String },
    ReleaseImage { id: String },
    Image { next: Option<Value>, force: bool },
    Layer { next: Option<Value>, force: bool },
    Resource { next: Option<Value>, force: bool },
}

#[derive(Default)]
struct Selection {
    domain: Domain,
    image_editor: Option<String>,
    image: Option<Value>,
    layer: Option<Value>,
    resource: Option<Value>,
}

impl Selection {
    fn reset_project(&mut self) {
        self.domain = Domain::default();
        self.image = None;
        self.layer = None;
        self.resource = None;
    }

    fn edit(&mut self, edit: SelectionEdit) -> bool {
        let (current, next, force) = match edit {
            SelectionEdit::Domain { next } => {
                let changed = self.domain != next;
                self.domain = next;
                return changed;
            }
            SelectionEdit::ActivateImage { id } => {
                self.image_editor = Some(id);
                return true;
            }
            SelectionEdit::ReleaseImage { id } => {
                if self.image_editor.as_deref() != Some(id.as_str()) {
                    return false;
                }
                self.image_editor = None;
                return true;
            }
            SelectionEdit::Image { next, force } => (&mut self.image, next, force),
            SelectionEdit::Layer { next, force } => (&mut self.layer, next, force),
            SelectionEdit::Resource { next, force } => (&mut self.resource, next, force),
        };
        if !force && *current == next {
            return false;
        }
        *current = next;
        true
    }
}

#[derive(Deserialize)]
struct Operation {
    op: Option<String>,
    library: Option<String>,
    id: Option<String>,
}

#[derive(Default)]
pub struct EditorProject {
    current: Option<Revision>,
    visit: u64,
    brush: Option<Draft>,
    node: Option<Draft>,
    selection: Selection,
}

#[no_mangle]
pub extern "C" fn new_editor_project() -> *mut EditorProject {
    Box::into_raw(Box::new(EditorProject::default()))
}

#[no_mangle]
pub extern "C" fn editor_project_visit(project: &EditorProject) -> u64 {
    project.visit
}

impl EditorProject {
    fn matches(&self, origin: Option<&Revision>) -> bool {
        origin.is_some() && self.current.as_ref() == origin
    }

    fn in_visit(&self, visit: u64, origin: &Revision) -> Option<&Revision> {
        self.current
            .as_ref()
            .filter(|current| visit == self.visit && current.id == origin.id)
    }

    fn publish(&mut self, next: Revision, visit: Option<u64>) -> Value {
        let switched = match self.current.as_ref() {
            Some(current) if current.id == next.id => {
                if next.revision < current.revision {
                    return Value::Null;
                }
                false
            }
            _ => true,
        };
        // Receipts are tied to the visit that issued them, even if the same
        // project and revision have since been opened in this editor again.
        if visit.is_some_and(|visit| self.in_visit(visit, &next).is_none()) {
            return Value::Null;
        }
        self.visit += u64::from(switched);
        if switched {
            self.selection.reset_project();
        }
        let invalidate = |slot: &mut Option<Draft>| {
            let stale = slot
                .as_ref()
                .is_some_and(|draft| draft.origin.project != next);
            if stale {
                *slot = None;
            }
            stale
        };
        let plan = json!({
            "switched": switched,
            "clearBrush": invalidate(&mut self.brush),
            "clearNode": invalidate(&mut self.node),
        });
        self.current = Some(next);
        plan
    }

    fn draft(
        &mut self,
        kind: DraftKind,
        owner: String,
        origin: Option<DraftOrigin>,
        preview: bool,
        target_exists: bool,
        operation: Option<Operation>,
    ) -> bool {
        let valid_revision = self.matches(origin.as_ref().map(|origin| &origin.project));
        let slot = match kind {
            DraftKind::Brush => &mut self.brush,
            DraftKind::Node => &mut self.node,
        };
        if !preview {
            let matches = slot.as_ref().is_some_and(|draft| {
                draft.owner == owner && origin.as_ref().is_none_or(|origin| *origin == draft.origin)
            });
            if matches {
                *slot = None;
            }
            return matches;
        }
        let Some(origin) = origin.filter(|_| valid_revision) else {
            return false;
        };
        let valid = match (kind, &origin.target, operation) {
            (DraftKind::Brush, Some(target), _) => {
                target_exists && target.library.as_deref() == Some("brushes")
            }
            (DraftKind::Node, Some(target), Some(operation)) => {
                target_exists
                    && target.library.as_deref() == Some("materials")
                    && operation.op.as_deref() == Some("library")
                    && operation.library == target.library
                    && operation.id == target.id
            }
            (DraftKind::Node, None, Some(operation)) => operation.op.as_deref() == Some("shader"),
            _ => false,
        };
        if valid {
            *slot = Some(Draft { owner, origin });
        }
        valid
    }

    pub(super) fn process(&mut self, bytes: &[u8]) -> Value {
        match serde_json::from_slice(bytes) {
            // Opening another workspace never creates, bakes or binds a document.
            Ok(Request::DrawingSource {
                mask_target,
                document,
                map,
                mask,
            }) => {
                if mask_target {
                    json!(mask.map(|id| json!({"kind":"mask","id":id})))
                } else if let Some(id) = document {
                    json!({"kind":"document","id":id})
                } else if let Some(id) = map {
                    json!({"kind":"map","id":id})
                } else {
                    json!(mask.map(|id| json!({"kind":"mask","id":id})))
                }
            }
            Ok(Request::BrushBlocked {
                active,
                hit,
                locked,
                hidden,
                missing,
                mask,
            }) => {
                json!(match hit {
                    None => "miss",
                    Some(slot) if slot != active => "switch",
                    _ if locked => "locked",
                    _ if hidden => "hidden",
                    _ if missing && mask => "mask",
                    _ if missing => "layer",
                    _ => "busy",
                })
            }
            Ok(Request::Publish { next, visit }) => self.publish(next, visit),
            Ok(Request::Select { edit }) => json!(self.selection.edit(edit)),
            Ok(Request::ExternalDraft { preview }) => {
                if preview {
                    self.node = None;
                }
                json!(self.node.is_none())
            }
            Ok(Request::Frame { origin }) => json!(self.matches(origin.as_ref())),
            Ok(Request::Write { origin, visit }) => {
                let valid =
                    visit.is_none_or(|visit| visit == self.visit) && self.matches(origin.as_ref());
                json!(valid.then_some(self.visit))
            }
            Ok(Request::AfterStrokes {
                origin,
                visit,
                ids,
                receipts,
            }) => {
                let revision = self.in_visit(visit, &origin).and_then(|current| {
                    let steps = current.revision.checked_sub(origin.revision)?;
                    let owned: HashSet<_> = receipts
                        .iter()
                        .filter(|r| {
                            ids.contains(&r.id)
                                && r.revision > origin.revision
                                && r.revision <= current.revision
                        })
                        .map(|r| r.revision)
                        .collect();
                    (owned.len() as u64 == steps).then_some(current.revision)
                });
                json!(revision)
            }
            Ok(Request::History { origin, visit }) => json!(origin
                .as_ref()
                .and_then(|origin| self.in_visit(visit, origin))
                .map(|current| current.revision)),
            Ok(Request::Draft {
                owner,
                origin,
                kind,
                preview,
                target_exists,
                operation,
            }) => json!(self.draft(kind, owner, origin, preview, target_exists, operation)),
            Err(_) => Value::Null,
        }
    }
}

/// The 3D and UV painters must agree before accepting a stroke. A missing
/// mask cannot fall through to a paint layer underneath it.
#[no_mangle]
pub extern "C" fn material_paint_plane(
    single_match: bool,
    mask_target: bool,
    paint_layer: bool,
    has_mask: bool,
) -> u32 {
    match (single_match, mask_target, paint_layer, has_mask) {
        (true, true, _, true) => 2,
        (true, false, true, _) => 1,
        _ => 0,
    }
}
