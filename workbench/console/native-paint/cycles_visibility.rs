//! Select Blender object visibility changes for still and interactive renders.
use crate::blender_json::return_plan;
use indexmap::IndexMap;
use serde::Deserialize;
use serde_json::{json, Value};
use std::collections::HashSet;
use std::slice::from_raw_parts;

type Flags = IndexMap<String, bool>;

#[derive(Deserialize)]
#[serde(tag = "operation", rename_all = "snake_case")]
enum Request {
    Render {
        types: IndexMap<String, String>,
        overrides: Flags,
        hidden: Vec<String>,
    },
    Viewport {
        base_hidden: Flags,
        lights: Flags,
        overrides: Flags,
        hidden: HashSet<String>,
    },
    Discover {
        meshes: Flags,
    },
}

fn plan(payload: &[u8]) -> Result<Value, String> {
    match serde_json::from_slice(payload)
        .map_err(|error| format!("渲染物体显隐数据无效：{error}"))?
    {
        Request::Render {
            types,
            overrides,
            hidden,
        } => {
            let mut report = overrides;
            let mut changes = IndexMap::new();
            for (name, &visible) in &report {
                if types.get(name).map(String::as_str) != Some("MESH") {
                    return Err(format!("当前场景找不到需要调整渲染显隐的物体：{name}"));
                }
                changes.insert(name.clone(), !visible);
            }
            for name in hidden {
                if !types.contains_key(&name) {
                    return Err(format!("当前场景找不到需要隐藏的物体：{name}"));
                }
                if let Some(visible) = report.get_mut(&name) {
                    *visible = false;
                }
                changes.insert(name, true);
            }
            Ok(json!({"changes": changes, "report": report}))
        }
        Request::Viewport {
            base_hidden,
            lights,
            overrides,
            hidden,
        } => {
            let changes: Flags = base_hidden
                .into_iter()
                .map(|(name, base)| {
                    let hide = lights.get(&name).copied().unwrap_or_else(|| {
                        !overrides.get(&name).copied().unwrap_or(!base) || hidden.contains(&name)
                    });
                    (name, hide)
                })
                .collect();
            Ok(json!({"changes": changes}))
        }
        Request::Discover { mut meshes } => {
            meshes.retain(|name, _| {
                let lower = name.to_ascii_lowercase();
                !["ground", "floor", "backdrop"]
                    .iter()
                    .any(|prefix| lower.starts_with(prefix))
            });
            Ok(json!({"visibility": meshes}))
        }
    }
}

/// # Safety
/// Payload points to length initialized bytes for the duration of the call.
/// Release a non-null result using arachne_free_document_png_v1.
#[no_mangle]
pub(crate) unsafe extern "C" fn arachne_cycles_visibility_plan_v1(
    payload: *const u8,
    length: usize,
    size: &mut usize,
) -> *mut u8 {
    let payload = unsafe { from_raw_parts(payload, length) };
    let result = plan(payload).unwrap_or_else(|error| json!({"error": error}));
    return_plan(Ok(serde_json::to_vec(&result)), size)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn viewport_and_still_visibility_follow_their_existing_precedence() {
        let input = json!({"operation":"viewport", "base_hidden":{"底板":true,"镜片":false,"灯":false},
            "lights":{"灯":false,"新增灯":true},"overrides":{"底板":true,"镜片":true},"hidden":["镜片","灯"]});
        assert_eq!(
            plan(&serde_json::to_vec(&input).unwrap()).unwrap(),
            json!({"changes":{"底板":false,"镜片":true,"灯":false}})
        );
        let input = json!({"operation":"render", "types":{"底板":"MESH","镜片":"MESH","灯":"LIGHT"},
            "overrides":{"底板":true,"镜片":true},"hidden":["镜片","灯"]});
        assert_eq!(
            plan(&serde_json::to_vec(&input).unwrap()).unwrap(),
            json!({"changes":{"底板":false,"镜片":true,"灯":true},"report":{"底板":true,"镜片":false}})
        );
    }
}
