//! Revision checks for the browser editors. Documents and preview pixels stay in the host.

use serde::Deserialize;
use serde_json::{json, Value};

#[derive(Deserialize, PartialEq)]
struct Revision {
    id: String,
    revision: u64,
}

#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
enum Draft {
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
    Publish {
        next: Revision,
        brush: Option<Revision>,
        node: Option<Revision>,
        visit: Option<u64>,
    },
    Draft {
        origin: Revision,
        kind: Draft,
        target: Option<Target>,
        target_exists: bool,
        operation: Option<Operation>,
    },
    Frame {
        origin: Option<Revision>,
    },
    Write {
        origin: Option<Revision>,
        visit: Option<u64>,
    },
    History {
        origin: Option<Revision>,
        visit: u64,
    },
}

#[derive(Deserialize)]
struct Target {
    library: Option<String>,
    id: Option<String>,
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

    fn publish(
        &mut self,
        next: Revision,
        brush: Option<Revision>,
        node: Option<Revision>,
        visit: Option<u64>,
    ) -> Value {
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
        let plan = json!({
            "switched": switched,
            "clearBrush": brush.is_some_and(|revision| revision != next),
            "clearNode": node.is_some_and(|revision| revision != next),
        });
        self.current = Some(next);
        plan
    }

    pub(super) fn process(&mut self, bytes: &[u8]) -> Value {
        match serde_json::from_slice(bytes) {
            Ok(Request::Publish {
                next,
                brush,
                node,
                visit,
            }) => self.publish(next, brush, node, visit),
            Ok(Request::Frame { origin }) => json!(self.matches(origin.as_ref())),
            Ok(Request::Write { origin, visit }) => {
                let valid =
                    visit.is_none_or(|visit| visit == self.visit) && self.matches(origin.as_ref());
                json!(valid.then_some(self.visit))
            }
            Ok(Request::History { origin, visit }) => json!(origin
                .as_ref()
                .and_then(|origin| self.in_visit(visit, origin))
                .map(|current| current.revision)),
            Ok(Request::Draft {
                origin,
                kind,
                target,
                target_exists,
                operation,
            }) => {
                if !self.matches(Some(&origin)) {
                    return Value::Bool(false);
                }
                Value::Bool(match (kind, target, operation) {
                    (Draft::Brush, Some(target), _) => {
                        target_exists && target.library.as_deref() == Some("brushes")
                    }
                    (Draft::Node, Some(target), Some(operation)) => {
                        target_exists
                            && target.library.as_deref() == Some("materials")
                            && operation.op.as_deref() == Some("library")
                            && operation.library == target.library
                            && operation.id == target.id
                    }
                    (Draft::Node, None, Some(operation)) => {
                        operation.op.as_deref() == Some("shader")
                    }
                    _ => false,
                })
            }
            Err(_) => Value::Null,
        }
    }
}
