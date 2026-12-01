//! Validate workbench mesh-map commands before preparing the registered surface.

use serde::{Deserialize, Serialize};
#[cfg(target_arch = "wasm32")]
use serde_json::Value;

#[cfg(target_arch = "wasm32")]
const NORMAL: &str = "请选择有效的分辨率与投射距离";
#[cfg(target_arch = "wasm32")]
const BAKE: &str = "网格贴图参数无效";
#[cfg(target_arch = "wasm32")]
const MASK: &str = "请选择有效的网格贴图与取样方式";

#[derive(Clone, Copy, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum IdSource {
    Material,
    Object,
    Vertex,
}

#[derive(Serialize, Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "kebab-case",
    rename_all_fields = "camelCase"
)]
pub(crate) enum Plan {
    MeshBake {
        resolution: usize,
        id_source: IdSource,
    },
    MeshNormal {
        resolution: usize,
        front: f64,
        rear: f64,
        create_layer: bool,
    },
    MeshMask {
        image: String,
        layer_id: Option<String>,
        mode: String,
        color: Option<String>,
    },
}

#[cfg(target_arch = "wasm32")]
pub(crate) fn validate(operation: &str, request: &Value) -> Result<Plan, &'static str> {
    let allowed: &[&str] = match operation {
        "mesh-normal" => &["revision", "resolution", "front", "rear", "createLayer"],
        "mesh-bake" => &["revision", "resolution", "idSource"],
        "mesh-mask" => &["revision", "image", "layerId", "mode", "color"],
        _ => return Err("不支持的属性"),
    };
    if !request
        .as_object()
        .is_some_and(|object| object.keys().all(|key| allowed.contains(&key.as_str())))
    {
        return Err("不支持的属性");
    }
    Ok(match operation {
        "mesh-normal" => {
            let resolution = request["resolution"].as_f64().ok_or(NORMAL)?;
            let front = request["front"].as_f64().ok_or(NORMAL)?;
            let rear = request["rear"].as_f64().ok_or(NORMAL)?;
            let create_layer = request["createLayer"].as_bool().ok_or(NORMAL)?;
            if ![512.0, 1024.0, 2048.0, 4096.0].contains(&resolution)
                || front < 0.0
                || rear < 0.0
                || !(front + rear).is_finite()
                || front + rear == 0.0
            {
                return Err(NORMAL);
            }
            Plan::MeshNormal {
                resolution: resolution as usize,
                front,
                rear,
                create_layer,
            }
        }
        "mesh-bake" => {
            let resolution = request["resolution"].as_f64().ok_or(BAKE)?;
            if ![512.0, 1024.0, 2048.0].contains(&resolution) {
                return Err(BAKE);
            }
            let id_source = match request["idSource"].as_str() {
                Some("material") => IdSource::Material,
                Some("object") => IdSource::Object,
                Some("vertex") => IdSource::Vertex,
                _ => return Err(BAKE),
            };
            Plan::MeshBake {
                resolution: resolution as usize,
                id_source,
            }
        }
        _ => {
            let image = request["image"].as_str().ok_or(MASK)?;
            let mode = request["mode"].as_str().ok_or(MASK)?;
            let color = request["color"].as_str();
            if !matches!(mode, "cavity" | "convex" | "concave" | "id")
                || mode == "id"
                    && !color.is_some_and(|color| {
                        color.len() == 7
                            && color.starts_with('#')
                            && color.as_bytes()[1..].iter().all(u8::is_ascii_hexdigit)
                    })
            {
                return Err(MASK);
            }
            Plan::MeshMask {
                image: image.into(),
                layer_id: request["layerId"].as_str().map(str::to_owned),
                mode: mode.into(),
                color: color.map(str::to_owned),
            }
        }
    })
}
