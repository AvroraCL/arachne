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
        current: Option<Revision>,
        next: Revision,
        brush: Option<Revision>,
        node: Option<Revision>,
    },
    Draft {
        current: Revision,
        origin: Revision,
        kind: Draft,
        target: Option<Target>,
        target_exists: bool,
        operation: Option<Operation>,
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

#[no_mangle]
pub extern "C" fn same_editor_revision(same_project: bool, current: f64, incoming: f64) -> bool {
    same_project && current == incoming
}

pub(super) fn process(bytes: &[u8]) -> Value {
    match serde_json::from_slice(bytes) {
        Ok(Request::Publish {
            current,
            next,
            brush,
            node,
        }) => {
            let switched = current
                .as_ref()
                .is_none_or(|revision| revision.id != next.id);
            if !switched && current.is_some_and(|revision| next.revision < revision.revision) {
                return Value::Null;
            }
            json!({
                "switched": switched,
                "clearBrush": brush.is_some_and(|revision| revision != next),
                "clearNode": node.is_some_and(|revision| revision != next),
            })
        }
        Ok(Request::Draft {
            current,
            origin,
            kind,
            target,
            target_exists,
            operation,
        }) => {
            if current != origin {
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
                (Draft::Node, None, Some(operation)) => operation.op.as_deref() == Some("shader"),
                _ => false,
            })
        }
        Err(_) => Value::Null,
    }
}
