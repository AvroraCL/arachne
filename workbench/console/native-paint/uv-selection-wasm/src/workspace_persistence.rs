//! Validate saved viewport metadata and reconcile desktop layout write receipts.

use crate::layer_batch::identifier;
use serde::Deserialize;
use serde_json::{json, Value};
use std::rc::Rc;

const VIEW_LIMIT: usize = 8;
const KEEPALIVE_LIMIT: usize = 60 * 1024;

fn valid_camera(camera: &Value) -> bool {
    matches!(
        camera["projection"].as_str(),
        Some("perspective" | "orthographic")
    ) && ["eye", "target", "up"].into_iter().all(|key| {
        camera[key].as_array().is_some_and(|vector| {
            vector.len() == 3
                && vector
                    .iter()
                    .all(|n| n.as_f64().is_some_and(f64::is_finite))
        })
    }) && camera["fov"]
        .as_f64()
        .is_some_and(|fov| fov > 0.0 && fov < 180.0)
        && camera["orthoHeight"]
            .as_f64()
            .is_some_and(|height| height.is_finite() && height > 0.0)
}

#[derive(Deserialize)]
#[serde(
    tag = "operation",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
enum Request {
    Remember {
        id: Vec<u8>,
        camera: Value,
        return_camera: Value,
        recent: Vec<String>,
        surface_binding: bool,
        surface_name: bool,
        surface_object: Option<f64>,
    },
}

#[no_mangle]
pub extern "C" fn valid_desktop_layout_reply(revision: f64, has_layout: bool) -> bool {
    has_layout && (0.0..=9_007_199_254_740_991.0).contains(&revision) && revision.fract() == 0.0
}

pub(super) fn process(bytes: &[u8]) -> Value {
    match serde_json::from_slice(bytes) {
        Ok(Request::Remember {
            id,
            camera,
            return_camera,
            recent,
            surface_binding,
            surface_name,
            surface_object,
        }) => {
            let Ok(id) = std::str::from_utf8(&id) else {
                return Value::Null;
            };
            if !identifier(id) || !valid_camera(&camera) {
                return Value::Null;
            }
            let evict = if recent.len() == VIEW_LIMIT && !recent.iter().any(|key| key == id) {
                recent.first()
            } else {
                None
            };
            json!({
                "evict": evict,
                "returnCamera": valid_camera(&return_camera),
                "surface": surface_binding && surface_name
                    && surface_object.is_some_and(|id| id.is_finite() && id.fract() == 0.0),
            })
        }
        _ => json!({"error":"本机工作区恢复数据无效"}),
    }
}

#[derive(Default)]
pub struct LayoutSync {
    revision: Option<u64>,
    // Keep layout bodies ready to send. Readback can reorder object keys.
    accepted: Option<Rc<str>>,
    desired: Option<Rc<str>>,
    attempted: Option<Rc<str>>,
}

#[derive(Deserialize)]
#[serde(tag = "operation", rename_all = "camelCase")]
enum LayoutEdit {
    Initialize {
        revision: Option<u64>,
        layout: Option<String>,
    },
    Save {
        layout: String,
    },
    Next,
    Confirm {
        revision: u64,
    },
    Retry {
        revision: u64,
        layout: Option<String>,
        replace: bool,
    },
    Adopt {
        revision: u64,
        layout: String,
    },
}

#[no_mangle]
pub extern "C" fn new_desktop_layout_sync() -> *mut LayoutSync {
    Box::into_raw(Box::new(LayoutSync::default()))
}

#[no_mangle]
pub extern "C" fn desktop_layout_pending(state: &LayoutSync) -> bool {
    state.accepted != state.desired
}

fn same_layout(left: Option<&str>, right: Option<&str>) -> bool {
    left == right
        || left.zip(right).is_some_and(|(left, right)| {
            serde_json::from_str::<Value>(left)
                .ok()
                .zip(serde_json::from_str::<Value>(right).ok())
                .is_some_and(|(left, right)| left == right)
        })
}

impl LayoutSync {
    fn reset(&mut self, revision: Option<u64>, layout: Option<String>) {
        self.revision = revision;
        self.accepted = layout.map(Rc::from);
        self.desired = self.accepted.clone();
        self.attempted = None;
    }

    pub(super) fn edit(&mut self, input: &[u8]) -> Value {
        let Ok(request) = serde_json::from_slice(input) else {
            return json!({"error":"本机工作区恢复数据无效"});
        };
        match request {
            LayoutEdit::Initialize { revision, layout } => self.reset(revision, layout),
            LayoutEdit::Save { layout } => {
                self.desired = Some(Rc::from(layout));
                return json!(desktop_layout_pending(self));
            }
            LayoutEdit::Next => {
                if !desktop_layout_pending(self) {
                    return Value::Null;
                }
                self.attempted = self.desired.clone();
                let body = format!(
                    "{{\"revision\":{},\"layout\":{}}}",
                    json!(self.revision),
                    self.attempted.as_deref().unwrap_or("null")
                );
                return json!({"keepalive":body.len() < KEEPALIVE_LIMIT, "body":body});
            }
            LayoutEdit::Confirm { revision } => {
                self.revision = Some(revision);
                self.accepted = self.attempted.take();
            }
            LayoutEdit::Retry {
                revision,
                layout,
                replace,
            } => {
                let remote = layout.as_deref();
                let already_saved = same_layout(remote, self.desired.as_deref());
                if !replace
                    && self.revision != Some(revision)
                    && !already_saved
                    && !same_layout(remote, self.attempted.as_deref())
                    && !same_layout(remote, self.accepted.as_deref())
                {
                    return json!({"error":"另一个窗口保存了布局。请选择保留哪一份。","status":409});
                }
                self.revision = Some(revision);
                self.accepted = if already_saved {
                    self.desired.clone()
                } else {
                    layout.map(Rc::from)
                };
                self.attempted = None;
            }
            LayoutEdit::Adopt { revision, layout } => self.reset(Some(revision), Some(layout)),
        }
        Value::Null
    }
}
