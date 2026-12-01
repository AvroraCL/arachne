//! Local selection refinement history. Coverage IDs and outlines are retained verbatim.

use serde::{Deserialize, Serialize};
use serde_json::value::RawValue;

#[derive(Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
struct Scope {
    project_id: Option<String>,
    kind: Owner,
    key: Option<String>,
    revision: Option<u64>,
}

#[derive(Deserialize, PartialEq)]
#[serde(rename_all = "lowercase")]
enum Owner {
    Document,
    Material,
}

#[derive(Deserialize)]
struct Request {
    action: Action,
    scope: Scope,
    selection: Box<RawValue>,
    #[serde(default)]
    redo: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
enum Action {
    Record,
    Status,
    Travel,
}

#[derive(Serialize)]
#[serde(untagged)]
pub(super) enum Reply {
    Status { undo: bool, redo: bool },
    Travel { selection: Box<RawValue> },
    None,
}

#[derive(Default)]
pub(super) struct History {
    scope: Option<Scope>,
    undo: Vec<Box<RawValue>>,
    redo: Vec<Box<RawValue>>,
}

impl History {
    pub(super) fn command(&mut self, bytes: &[u8]) -> Result<Reply, serde_json::Error> {
        let Request {
            action,
            scope,
            selection,
            redo,
        } = serde_json::from_slice(bytes)?;
        Ok(match action {
            Action::Record => {
                if self.scope.as_ref() != Some(&scope) {
                    self.reset();
                    self.scope = Some(scope);
                }
                self.undo.push(selection);
                self.redo.clear();
                Reply::None
            }
            Action::Status => {
                let in_scope = self.scope.as_ref() == Some(&scope);
                Reply::Status {
                    undo: in_scope && !self.undo.is_empty(),
                    redo: in_scope && !self.redo.is_empty(),
                }
            }
            Action::Travel => {
                if self.scope.as_ref() != Some(&scope) {
                    return Ok(Reply::None);
                }
                let (source, destination) = if redo {
                    (&mut self.redo, &mut self.undo)
                } else {
                    (&mut self.undo, &mut self.redo)
                };
                if let Some(previous) = source.pop() {
                    destination.push(selection);
                    Reply::Travel {
                        selection: previous,
                    }
                } else {
                    Reply::None
                }
            }
        })
    }

    pub(super) fn reset(&mut self) {
        self.scope = None;
        self.undo.clear();
        self.redo.clear();
    }
}
