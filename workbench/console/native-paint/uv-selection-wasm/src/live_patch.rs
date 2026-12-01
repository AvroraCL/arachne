use crate::document_dimensions::EDITING_SIDE;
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

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct FrameIdentity {
    id: String,
    revision: u64,
    document_id: Option<String>,
    inspect_mask: Option<String>,
    color_space: Option<String>,
    image_geometry: Option<Value>,
    size: Option<usize>,
}

impl FrameIdentity {
    fn confirms(&self, previous: &Self, steps: u64) -> bool {
        previous.revision.checked_add(steps) == Some(self.revision)
            && self.id == previous.id
            && self.document_id == previous.document_id
            && self.inspect_mask == previous.inspect_mask
    }

    fn follows(&self, previous: &Self) -> bool {
        self.confirms(previous, 1)
            && previous.size == Some(EDITING_SIDE as usize)
            && self.color_space == previous.color_space
            && self.image_geometry == previous.image_geometry
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct StrokeWindow {
    has_stamps: bool,
    clone: bool,
    mask: bool,
    mask_enabled: bool,
    layer_id: Option<String>,
    patch_layer: Option<String>,
}

impl StrokeWindow {
    fn eligible(&self) -> bool {
        self.has_stamps
            && !self.clone
            && (!self.mask || self.mask_enabled)
            && self.layer_id == self.patch_layer
    }
}

#[derive(Deserialize)]
#[serde(
    tag = "action",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
enum Handoff {
    Saved {
        current: FrameIdentity,
        draft: Option<FrameIdentity>,
        base: Option<FrameIdentity>,
    },
    Move {
        current: FrameIdentity,
        previous: FrameIdentity,
        receipt_revision: Option<u64>,
        steps: u64,
        selection: Option<Vec<String>>,
        next_selection: Option<Vec<String>>,
    },
    Stroke {
        current: FrameIdentity,
        ink: Option<FrameIdentity>,
        patch: Option<FrameIdentity>,
        base: Option<FrameIdentity>,
        window: Option<StrokeWindow>,
    },
}

impl Handoff {
    fn plan(self) -> Value {
        match self {
            Self::Saved {
                current,
                draft,
                base,
            } => json!({
                "adoptDraft": draft.is_some_and(|frame| current.follows(&frame)),
                "patchBase": base.is_some_and(|frame| current.follows(&frame)),
            }),
            Self::Move {
                current,
                previous,
                receipt_revision,
                steps,
                selection,
                next_selection,
            } => {
                if receipt_revision != Some(current.revision) || !current.confirms(&previous, steps)
                {
                    return Value::Null;
                }
                let prepare = selection.zip(next_selection).is_some_and(|(old, new)| {
                    old.len() > 1 && old.len() == new.len() && old.iter().all(|id| new.contains(id))
                });
                json!({"window":steps == 1, "prepare":prepare})
            }
            Self::Stroke {
                current,
                ink,
                patch,
                base,
                window,
            } => {
                let confirmed = |frame: FrameIdentity| current.confirms(&frame, 1);
                json!({
                    "checkInk": ink.is_some_and(confirmed),
                    "checkPatch": patch.is_some_and(confirmed),
                    "window": window.is_some_and(|window| window.eligible())
                        && base.is_some_and(|frame| frame.size == Some(EDITING_SIDE as usize) && confirmed(frame)),
                })
            }
        }
    }
}

pub(super) fn handoff(bytes: &[u8]) -> Value {
    match serde_json::from_slice::<Handoff>(bytes) {
        Ok(request) => request.plan(),
        Err(error) => json!({"error": error.to_string()}),
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct MoveTarget {
    id: String,
    revision: u64,
    document_id: Option<String>,
    target: Option<String>,
    layer_id: Option<String>,
    layer_ids: Option<Vec<String>>,
}

impl MoveTarget {
    fn follows(&self, origin: &Self, last_revision: u64) -> bool {
        self.id == origin.id
            && self.document_id == origin.document_id
            && self.target == origin.target
            && self.layer_id == origin.layer_id
            && self.layer_ids == origin.layer_ids
            && (origin.revision..=last_revision).contains(&self.revision)
    }
}

#[derive(Deserialize)]
#[serde(
    tag = "action",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
enum MoveRun {
    Match {
        origin: MoveTarget,
        current: MoveTarget,
        last_revision: u64,
    },
    Release {
        last_revision: u64,
        steps: u64,
        offset: [f64; 2],
        delta: [f64; 2],
    },
}

pub(super) fn move_run(bytes: &[u8]) -> Value {
    match serde_json::from_slice::<MoveRun>(bytes) {
        Ok(MoveRun::Match {
            origin,
            current,
            last_revision,
        }) => json!(current.follows(&origin, last_revision)),
        Ok(MoveRun::Release {
            last_revision,
            steps,
            offset,
            delta,
        }) => json!({
            "offset": [offset[0] + delta[0], offset[1] + delta[1]],
            "steps": steps + 1,
            "revision": last_revision + 1,
            "expectedRevision": last_revision
        }),
        Err(error) => json!({"error": error.to_string()}),
    }
}
