use serde::Deserialize;
use serde_json::{json, Value};
use std::collections::HashMap;

#[derive(Deserialize)]
struct Effect {
    enabled: bool,
    #[serde(default)]
    width: f64,
    #[serde(default)]
    x: f64,
    #[serde(default)]
    y: f64,
    #[serde(default)]
    blur: f64,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Layer {
    id: String,
    kind: String,
    parent_id: Option<String>,
    needs_stack: bool,
    #[serde(default)]
    mask_feather: f64,
    #[serde(default)]
    styles: HashMap<String, Effect>,
}

impl Layer {
    fn padding(&self) -> f64 {
        let outline = self.styles.get("outline").filter(|effect| effect.enabled);
        let shadow = self.styles.get("shadow").filter(|effect| effect.enabled);
        outline.map_or(0.0, |effect| effect.width)
            + shadow.map_or(0.0, |effect| {
                effect.x.abs().max(effect.y.abs()) + 3.0 * effect.blur
            })
            + 3.0 * self.mask_feather
    }

    fn supports_local_edits(&self) -> bool {
        self.parent_id.as_ref().is_none_or(String::is_empty)
            && !self.needs_stack
            && !matches!(self.kind.as_str(), "group" | "adjustment")
            && !self.styles.values().any(|effect| effect.enabled)
    }
}

#[derive(Deserialize)]
struct Request {
    width: f64,
    height: f64,
    frame: [f64; 4],
    layers: Vec<Layer>,
}

pub(super) fn plan(bytes: &[u8]) -> Value {
    let request: Request = match serde_json::from_slice(bytes) {
        Ok(request) => request,
        Err(error) => return json!({ "error": error.to_string() }),
    };
    let [_, _, width, height] = request.frame;
    let patchable = width == request.width
        && height == request.height
        && request.frame.into_iter().all(|value| value.fract() == 0.0);
    let local_edits = patchable && request.layers.iter().all(Layer::supports_local_edits);
    let mut bleed = vec![0.0; request.layers.len()];
    if patchable {
        let layers: HashMap<_, _> = request
            .layers
            .iter()
            .map(|layer| (layer.id.as_str(), (layer, layer.padding())))
            .collect();
        for (index, layer) in request.layers.iter().enumerate() {
            let mut cursor = layers.get(layer.id.as_str());
            while let Some((layer, padding)) = cursor {
                bleed[index] += padding;
                cursor = layer.parent_id.as_deref().and_then(|id| layers.get(id));
            }
        }
    }
    json!({ "patchable": patchable, "localEdits": local_edits, "bleed": bleed })
}
