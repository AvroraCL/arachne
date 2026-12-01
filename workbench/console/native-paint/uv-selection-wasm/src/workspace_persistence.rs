//! Validate saved viewport metadata and reconcile desktop layout write receipts.

use crate::layer_batch::identifier;
use serde::Deserialize;
use serde_json::{json, Value};

const VIEW_LIMIT: usize = 8;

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
    RetryLayout {
        revision: Option<u64>,
        remote_revision: u64,
        // Preserve the host's serialized layout identity, including key order.
        accepted: Option<String>,
        attempted: Option<String>,
        desired: Option<String>,
        remote: Option<String>,
        replace: bool,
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
        Ok(Request::RetryLayout {
            revision,
            remote_revision,
            accepted,
            attempted,
            desired,
            remote,
            replace,
        }) => {
            if !replace
                && revision != Some(remote_revision)
                && remote != attempted
                && remote != accepted
                && remote != desired
            {
                json!({"error":"另一个窗口保存了布局。请选择保留哪一份。","status":409})
            } else {
                Value::Bool(true)
            }
        }
        _ => json!({"error":"本机工作区恢复数据无效"}),
    }
}
