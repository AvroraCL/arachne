use crate::document_dimensions::EDITING_SIDE;
use serde::Deserialize;
use serde_json::{json, Value};
use std::collections::HashMap;

#[no_mangle]
pub extern "C" fn brush_tile_cache_choice(positions: &[f64; 8], side: f64) -> u32 {
    let [x, y, current_x, current_y, previous_x, previous_y, loading_x, loading_y] = *positions;
    let near = |tile_x: f64, tile_y: f64, distance: f64| {
        (tile_x - x).abs() < distance && (tile_y - y).abs() < distance
    };
    let reusable = |tile_x: f64, tile_y: f64| {
        // Origins snap to 64-pixel steps. A small brush fits within the
        // remaining quarter even after one step along each axis.
        if side == crate::brush_tile_wire::BRUSH_TILE_SIDES[0] as f64 {
            (tile_x - x).abs() <= side / 4.0 && (tile_y - y).abs() <= side / 4.0
        } else {
            near(tile_x, tile_y, side / 4.0)
        }
    };
    if reusable(previous_x, previous_y) {
        2
    } else if reusable(current_x, current_y) {
        1
    } else if near(loading_x, loading_y, side / 2.0) {
        3
    } else {
        0
    }
}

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
    hidden: bool,
    #[serde(default)]
    adjustment: Value,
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

    fn detail_margin(&self) -> usize {
        let effect = |key: &str| self.styles.get(key).filter(|effect| effect.enabled);
        let outline = effect("outline").map_or(0., |style| style.width);
        let shadow = effect("shadow").map(|s| [s.x, s.y, s.blur]);
        crate::filter_footprint::style_margin(outline, shadow)
            + crate::filter_footprint::mask_margin(self.mask_feather, 2)
    }

    fn supports_local_edits(&self) -> bool {
        self.parent_id.as_ref().is_none_or(String::is_empty)
            && !self.needs_stack
            && self.kind != "group"
            && (self.kind != "adjustment" || self.adjustment["type"].is_string())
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
    let mut local_edits = patchable && request.layers.iter().all(Layer::supports_local_edits);
    let mut bleed = vec![0.0; request.layers.len()];
    let layers: HashMap<_, _> = request
        .layers
        .iter()
        .map(|layer| (layer.id.as_str(), (layer, layer.padding())))
        .collect();
    let (mut reach, mut margin, mut extra) = (0, 0, 0);
    for (index, layer) in request.layers.iter().enumerate().rev() {
        // Damage propagates through spatial adjustments above the edit.
        if patchable {
            bleed[index] = reach as f64;
            match crate::filter_footprint::filter_margin(&layer.adjustment, 1) {
                Some(radius) => reach += radius,
                None => local_edits = false,
            }
        }
        let mut hidden = false;
        let mut cursor = layers.get(layer.id.as_str());
        for _ in 0..layers.len() {
            let Some((node, padding)) = cursor else { break };
            hidden |= node.hidden;
            if patchable {
                bleed[index] += padding;
            }
            cursor = node.parent_id.as_deref().and_then(|id| layers.get(id));
        }
        if cursor.is_some() {
            return json!({ "error": "图层父级关系存在循环" });
        }
        // Native detail is independent of the active layer. Exclude
        // hidden folders and their children from the composite margin.
        if !hidden {
            margin += crate::filter_footprint::filter_margin(&layer.adjustment, 2).unwrap_or(0);
            extra += layer.detail_margin();
        }
    }
    // Only the filter halo can expand the scratch limit. Outline, shadow
    // and feather must fit inside it. Avoid a flood of tiny jobs on stacks
    // whose dependencies alone would exceed the renderer's budget.
    let room = crate::filter_footprint::preview_limit(margin, 2)
        .saturating_sub(2 * (margin + extra));
    let detail_tile = (room * 2).saturating_sub(2).clamp(512, 1280);
    json!({ "patchable": patchable, "localEdits": local_edits, "bleed": bleed, "detailTile": detail_tile })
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

    fn same_canvas(&self, previous: &Self) -> bool {
        self.id == previous.id
            && self.document_id == previous.document_id
            && self.inspect_mask == previous.inspect_mask
            && self.color_space == previous.color_space
            && self.image_geometry == previous.image_geometry
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct DraftTarget {
    op: Option<String>,
    action: Option<String>,
    document_id: Option<String>,
    layer_id: Option<String>,
    target: Option<String>,
    transforms: Option<Vec<Vec<String>>>,
    patch_keys: Option<Vec<String>>,
}

impl DraftTarget {
    fn key(self) -> String {
        json!([
            self.op,
            self.action,
            self.document_id,
            self.layer_id,
            self.target,
            self.transforms
                .map(|parts| parts.into_iter().flatten().collect::<Vec<_>>()),
            self.patch_keys,
        ])
        .to_string()
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct DraftEdit {
    op: Option<String>,
    action: Option<String>,
    stamps: bool,
    text: bool,
}

impl DraftEdit {
    fn image_stroke(&self) -> bool {
        self.op.as_deref() == Some("image") && self.action.as_deref() == Some("stroke")
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct LiveFrameRequest {
    current: FrameIdentity,
    previous: Option<FrameIdentity>,
    same_frame_key: bool,
    previous_draft: bool,
    current_intent_target: Option<String>,
    draft: Option<DraftTarget>,
    edits: Vec<DraftEdit>,
    rgba: bool,
    native_canvas: bool,
    texture_set: bool,
    size: Option<usize>,
    fast_size: Option<usize>,
    saved_window: bool,
}

#[no_mangle]
pub extern "C" fn preferred_live_preview_size(extended: bool, requested: usize) -> usize {
    if extended && matches!(requested, 512 | 1024) {
        requested
    } else {
        256
    }
}

impl LiveFrameRequest {
    fn plan(self) -> Value {
        let detail = EDITING_SIDE as usize;
        let has_draft = self.draft.is_some();
        let target = self.draft.map(DraftTarget::key).unwrap_or_default();
        let continued = self.current_intent_target.as_deref() == Some(target.as_str());
        let size = self.size.unwrap_or_else(|| {
            if self.native_canvas && !has_draft {
                detail
            } else {
                preferred_live_preview_size(
                    self.rgba || self.texture_set,
                    self.fast_size.unwrap_or(0),
                )
            }
        });
        let image_strokes = has_draft && self.edits.iter().all(DraftEdit::image_stroke);
        let window_kind = if image_strokes && self.edits.iter().all(|edit| edit.stamps) {
            "stroke"
        } else if has_draft
            && self
                .edits
                .iter()
                .all(|edit| edit.op.as_deref() == Some("image") && !edit.text)
        {
            "bounds"
        } else {
            ""
        };
        let native_surface = self.previous.as_ref().is_some_and(|previous| {
            previous.size == Some(detail)
                && (self.same_frame_key
                    || self.native_canvas && image_strokes && self.current.same_canvas(previous))
        });
        json!({
            "target":target, "continued":continued, "size":size, "windowKind":window_kind,
            "tryWindow":self.rgba && size != detail && native_surface && !self.saved_window
                && (!self.previous_draft || !self.native_canvas) && !window_kind.is_empty(),
            "fullWithoutWindow":self.rgba && self.native_canvas && has_draft,
        })
    }
}

pub(super) fn frame_request(bytes: &[u8]) -> Value {
    match serde_json::from_slice::<LiveFrameRequest>(bytes) {
        Ok(request) => request.plan(),
        Err(error) => json!({"error": error.to_string()}),
    }
}

/// Decide how to read a successful preview response before opening its body.
#[no_mangle]
pub extern "C" fn classify_live_frame_reply(
    requested_size: usize,
    revision: f64,
    reported_size: f64,
    reported_revision: f64,
    has_size: bool,
    has_revision: bool,
    has_window: bool,
    window_matches: bool,
    saved_window: bool,
    draft: bool,
    native_canvas: bool,
) -> u32 {
    if (has_size && reported_size != requested_size as f64)
        || (has_revision && reported_revision != revision)
    {
        return 4;
    }
    if has_window && window_matches {
        return 1;
    }
    if saved_window {
        return 2;
    }
    if draft && has_window && native_canvas {
        return 3;
    }
    0
}

#[no_mangle]
pub extern "C" fn can_display_live_frame(
    draft: bool,
    local_opacity: bool,
    superseded_ink: bool,
    displayed_saved_size: usize,
    incoming_size: usize,
) -> bool {
    if draft {
        !local_opacity && !superseded_ink
    } else {
        displayed_saved_size <= incoming_size
    }
}

#[no_mangle]
pub extern "C" fn valid_live_frame_bytes(
    bytes: usize,
    width: usize,
    height: usize,
    rgba: bool,
) -> bool {
    width.checked_mul(height).is_some_and(|pixels| {
        if rgba {
            pixels.checked_mul(4) == Some(bytes)
        } else {
            [6, 15]
                .into_iter()
                .any(|stride| pixels.checked_mul(stride) == Some(bytes))
        }
    })
}

/// Describe the intersection as byte offsets and row strides. The host
/// copies each row directly between the original browser pixel buffers.
#[no_mangle]
pub extern "C" fn plan_live_tile_rows(
    output: &mut [f64; 6],
    x: f64,
    y: f64,
    side: f64,
    canvas_x: f64,
    canvas_y: f64,
    width: f64,
    height: f64,
    tile_height: f64,
) {
    let left = (canvas_x - x).max(0.0);
    let top = (canvas_y - y).max(0.0);
    let right = (canvas_x + width - x).min(side);
    let bottom = (canvas_y + height - y).min(tile_height);
    if right <= left || bottom <= top {
        *output = [0.0; 6];
        return;
    }
    *output = [
        (top * side + left) * 4.0,
        ((y + top - canvas_y) * width + x + left - canvas_x) * 4.0,
        (right - left) * 4.0,
        bottom - top,
        side * 4.0,
        width * 4.0,
    ];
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
        #[serde(default)]
        pixel_move: bool,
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
                pixel_move,
                selection,
                next_selection,
            } => {
                if receipt_revision != Some(current.revision) || !current.confirms(&previous, steps)
                {
                    return Value::Null;
                }
                let prepare = selection.zip(next_selection).is_some_and(|(old, new)| {
                    (old.len() > 1 || (pixel_move && old.len() == 1))
                        && old.len() == new.len() && old.iter().all(|id| new.contains(id))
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
