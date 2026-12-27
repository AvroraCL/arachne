//! Plan the moving layers and stationary planes used by the native drag preview.

use super::document_dimensions::GRID;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use serde_json::value::RawValue;
use std::collections::HashSet;

#[cfg(target_arch = "wasm32")]
pub(super) mod frame;

type Rect = [i32; 4];
type Tile = [i32; 3];
const SIDE: i32 = GRID as i32;
const PIXEL_BUDGET: i32 = SIDE * SIDE;

#[derive(Deserialize)]
struct StrokeBlock<'a> {
    #[serde(rename = "strokeBlock")]
    encoded: &'a str,
    count: usize,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Translation {
    rect: [f64; 4],
    offset: [f64; 2],
    scale: [f64; 2],
    angle: f64,
    #[serde(rename = "pivot")]
    _pivot: Option<[f64; 2]>,
    #[serde(rename = "interpolation")]
    _interpolation: Option<serde::de::IgnoredAny>,
}

#[derive(Deserialize)]
struct Stroke {
    rect: Option<[f64; 4]>,
    feather: Option<f64>,
    clone: Option<serde::de::IgnoredAny>,
    flood: Option<serde::de::IgnoredAny>,
    #[serde(rename = "transformUV")]
    translation: Option<Translation>,
}

// Summarize the same authored operations on either side of a compaction
// boundary. Never clip the footprint: off-canvas ink may return on a later move.
fn stroke_span(bytes: &[u8]) -> Option<Value> {
    let raw: &RawValue = serde_json::from_slice(bytes).ok()?;
    let decoded;
    let bytes = if raw.get().starts_with('{') {
        let block: StrokeBlock = serde_json::from_str(raw.get()).ok()?;
        decoded = super::stroke_payload::decode(block.encoded.as_bytes(), block.count, &[])?;
        decoded.as_slice()
    } else {
        bytes
    };
    let strokes: Vec<Stroke> = serde_json::from_slice(bytes).ok()?;
    let has_transform = strokes.iter().any(|stroke| stroke.translation.is_some());
    let mut rects = Vec::new();
    let mut offset = [0.0; 2];
    let mut moved = false;
    for stroke in strokes {
        if let Some(tr) = stroke.translation {
            if tr.rect != [0.0, 0.0, 1.0, 1.0] || tr.scale != [1.0; 2] || tr.angle != 0.0 {
                return None;
            }
            offset[0] += tr.offset[0];
            offset[1] += tr.offset[1];
            moved = true;
        } else {
            if moved || stroke.rect.is_none() || stroke.feather.unwrap_or_default() != 0.0
                || stroke.clone.is_some() || stroke.flood.is_some()
            {
                return Some(json!({"rects":null,"moved":has_transform}));
            }
            rects.push(stroke.rect?);
        }
    }
    Some(json!({"rects":rects,"offset":offset,"moved":moved}))
}

pub(super) fn summarize_strokes(bytes: &[u8]) -> Value {
    stroke_span(bytes).unwrap_or(Value::Null)
}

fn pixel_bounds([l, t, r, b]: [f64; 4]) -> Rect {
    [
        (l * GRID).floor() as i32 - 2,
        (t * GRID).floor() as i32 - 2,
        (r * GRID).ceil() as i32 + 2,
        (b * GRID).ceil() as i32 + 2,
    ]
}

fn overlaps([l, t, r, b]: Rect, other: Rect) -> bool {
    l < other[2] && other[0] < r && t < other[3] && other[1] < b
}

fn union(a: Rect, b: Rect) -> Rect {
    [
        a[0].min(b[0]),
        a[1].min(b[1]),
        a[2].max(b[2]),
        a[3].max(b[3]),
    ]
}

fn native_tile([l, t, r, b]: Rect) -> Option<Tile> {
    let extent = (r - l).max(b - t);
    let side = [256, 512, 768, 1024, 1536, 2048]
        .into_iter()
        .find(|&n| n >= extent)?;
    Some([l.clamp(0, SIDE - side), t.clamp(0, SIDE - side), side])
}

#[derive(Clone, Copy, Serialize)]
#[serde(untagged)]
enum Window {
    Square(Tile),
    Strip(Rect),
}

impl Window {
    fn overlay_mask(tile: Tile, bounds: Rect) -> Self {
        let [l, t, r, b] = bounds.map(|n| n.clamp(0, SIDE));
        let (width, height) = (r - l, b - t);
        // Wide strips keep the preview payload proportional to the painted area.
        if tile[2] == 2048 && width > 0 && height > 0 && width.min(height) <= 1024 {
            Self::Strip([l, t, width, height])
        } else {
            Self::Square(tile)
        }
    }

    fn area(self) -> i32 {
        match self {
            Self::Square([_, _, side]) => side * side,
            Self::Strip([_, _, width, height]) => width * height,
        }
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Layer {
    id: String,
    kind: String,
    blend: String,
    shown: bool,
    locked: bool,
    parented: bool,
    clipped: bool,
    adjusted_blend: bool,
    detached_mask: bool,
    styled: bool,
    warped: bool,
    soft_gradient: bool,
    embedded: bool,
    invert: bool,
    raster: bool,
    bounds: Option<[f64; 4]>,
    stroke_bounds: Option<Vec<[f64; 4]>>,
}

impl Layer {
    fn ink_bounds(&self) -> Option<Rect> {
        if self.kind == "pixel" {
            self.stroke_bounds.as_ref()?.iter().copied().map(pixel_bounds).reduce(union)
        } else {
            self.bounds.map(pixel_bounds)
        }
    }

    fn eligible(&self) -> bool {
        self.shown
            && !self.locked
            && !self.parented
            && !self.clipped
            && self.blend == "normal"
            && !self.adjusted_blend
            && !self.detached_mask
            && !self.styled
            && !self.warped
            && matches!(self.kind.as_str(), "shape" | "image" | "pixel")
    }
}

#[derive(Serialize)]
struct Front<'a> {
    id: &'a str,
    blend: &'a str,
    bounds: Rect,
    window: Option<Window>,
    from_saved: bool,
}

#[derive(Serialize)]
struct Part<'a> {
    id: &'a str,
    bounds: Rect,
    front: Vec<Front<'a>>,
    separate: bool,
    window: Option<Tile>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    members: Vec<&'a str>,
}

impl<'a> Part<'a> {
    fn has_front_beyond(&self, other: &Self) -> bool {
        self.front
            .iter()
            .any(|layer| !other.front.iter().any(|entry| entry.id == layer.id))
    }

    fn merge(&mut self, other: Self, obstacles: Option<&[Rect]>) -> Option<()> {
        if self.front.len() != other.front.len() || self.has_front_beyond(&other) {
            return None;
        }
        self.bounds = union(self.bounds, other.bounds);
        self.window = native_tile(self.bounds);
        self.separate = self.separate
            && other.separate
            && !obstacles?
                .iter()
                .any(|&bounds| overlaps(bounds, self.bounds));
        if !self.separate && self.window.is_none() {
            return None;
        }
        if self.members.is_empty() {
            self.members.push(self.id);
        }
        if other.members.is_empty() {
            self.members.push(other.id);
        } else {
            self.members.extend(other.members);
        }
        Some(())
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Request {
    width: f64,
    height: f64,
    frame: [f64; 4],
    color_space: String,
    layers: Vec<Layer>,
    ids: Vec<String>,
}

impl Request {
    fn obstacles(&self, ids: &HashSet<&str>) -> Option<Vec<Rect>> {
        let mut bounds = Vec::new();
        for layer in self
            .layers
            .iter()
            .filter(|layer| layer.shown && !ids.contains(layer.id.as_str()))
        {
            if layer.styled || layer.warped || layer.soft_gradient {
                return None;
            }
            match layer.kind.as_str() {
                "group" => {}
                "adjustment" if layer.invert => {}
                "pixel" if !layer.raster => {
                    bounds.extend(
                        layer
                            .stroke_bounds
                            .as_ref()?
                            .iter()
                            .copied()
                            .map(pixel_bounds),
                    );
                }
                _ => bounds.push(pixel_bounds(layer.bounds?)),
            }
        }
        Some(bounds)
    }

    fn part(
        &self,
        index: usize,
        frame: Rect,
        ids: &HashSet<&str>,
        obstacles: Option<&[Rect]>,
    ) -> Option<Part<'_>> {
        let layer = &self.layers[index];
        if !layer.eligible() || (layer.kind == "pixel" && ids.len() != 1) {
            return None;
        }
        let bounds = if let Some(bounds) = layer.ink_bounds() {
            bounds
        } else if layer.kind == "pixel" {
            // With only this layer visible, the saved frame already contains
            // its isolated ink. The alpha scan finds the exact sprite even
            // after raster imports, erasing or earlier transformations.
            if self.layers.iter().any(|other| other.shown && other.id != layer.id)
                || frame != [0, 0, SIDE, SIDE]
            {
                return None;
            }
            frame
        } else {
            return None;
        };
        if bounds[0] < frame[0]
            || bounds[1] < frame[1]
            || bounds[2] > frame[2]
            || bounds[3] > frame[3]
        {
            return None;
        }
        let mut front = Vec::new();
        let moving_pixel = layer.kind == "pixel";
        let single_placement = ids.len() == 1 && !moving_pixel;
        let moving_bounds = bounds;
        let pair = moving_pixel && self.layers.iter().filter(|other| other.shown).count() == 2;
        for layer in &self.layers[index + 1..] {
            if ids.contains(layer.id.as_str()) || !layer.shown || layer.parented {
                continue;
            }
            if layer.kind == "pixel"
                && !layer.raster
                && layer.stroke_bounds.as_ref().is_some_and(Vec::is_empty)
                && !layer.styled
                && !layer.clipped
            {
                continue;
            }
            if layer.clipped || layer.styled || layer.warped || layer.soft_gradient {
                return None;
            }
            let bounds = layer.ink_bounds()?;
            // The obstacle list excludes the mover. A placement contributes
            // exactly one rectangle, so a second hit rules out isolation.
            // Pixel strokes may contribute many rectangles for the same layer.
            let isolated = single_placement
                && matches!(layer.kind.as_str(), "image" | "shape")
                && obstacles.is_some_and(|boxes| {
                    boxes.iter().filter(|&&b| overlaps(bounds, b)).take(2).count() == 1
                });
            let from_saved = (pair && layer.kind == "pixel" || isolated) && layer.blend == "normal"
                && !layer.adjusted_blend && !overlaps(moving_bounds, bounds)
                && bounds[0] >= frame[0] && bounds[1] >= frame[1]
                && bounds[2] <= frame[2] && bounds[3] <= frame[3];
            let window = if from_saved {
                Some(Window::Strip([bounds[0], bounds[1], bounds[2] - bounds[0], bounds[3] - bounds[1]]))
            } else if !layer.adjusted_blend
                && matches!(
                    layer.blend.as_str(),
                    "normal" | "multiply" | "screen" | "overlay"
                ) {
                native_tile(bounds).map(|tile| {
                    if layer.blend == "overlay" {
                        Window::overlay_mask(tile, bounds)
                    } else {
                        Window::Square(tile)
                    }
                })
            } else {
                None
            };
            front.push(Front {
                id: &layer.id,
                blend: &layer.blend,
                bounds,
                window,
                from_saved,
            });
        }
        let window = native_tile(bounds);
        let separate =
            obstacles.is_some_and(|boxes| !boxes.iter().any(|&other| overlaps(other, bounds)));
        (separate || window.is_some()).then(|| Part {
            id: &layer.id,
            bounds,
            front,
            separate,
            window,
            members: Vec::new(),
        })
    }

    fn plan(&self) -> Option<Value> {
        let [x, y, w, h] = self.frame;
        // The drag shader samples the saved editing frame, never output
        // pixels. An integral 2:1 canvas has the same exact preview grid
        // as a native 4K board. Keep resized and half-pixel crops on the
        // compositor when their source and preview origins may differ.
        let native = w == self.width && h == self.height;
        let double = self.width.max(self.height) > GRID
            && w * 2. == self.width && h * 2. == self.height;
        if !(native || double)
            || self.frame.into_iter().any(|n| n.fract() != 0.0)
            || !matches!(self.color_space.as_str(), "srgb" | "linear")
            || self.ids.is_empty()
        {
            return None;
        }
        let ids: HashSet<_> = self.ids.iter().map(String::as_str).collect();
        let obstacles = self.obstacles(&ids);
        let frame = [x as i32, y as i32, (x + w) as i32, (y + h) as i32];
        let mut parts = Vec::with_capacity(ids.len());
        for (i, layer) in self.layers.iter().enumerate() {
            if ids.contains(layer.id.as_str()) {
                parts.push(self.part(i, frame, &ids, obstacles.as_deref())?);
            }
        }
        if parts.len() != ids.len() {
            return None;
        }
        // A stationary foreground between overlapping movers requires both
        // movers to be hidden when reading the shared backdrop.
        let interleaved = parts.iter().enumerate().any(|(i, a)| {
            parts[i + 1..]
                .iter()
                .any(|b| overlaps(a.bounds, b.bounds) && a.has_front_beyond(b))
        });
        if interleaved {
            for part in &mut parts {
                part.window?;
                part.separate = false;
            }
        } else {
            let mut i = 0;
            'merge: while i < parts.len() {
                for j in i + 1..parts.len() {
                    if overlaps(parts[i].bounds, parts[j].bounds) {
                        let other = parts.remove(j);
                        parts[i].merge(other, obstacles.as_deref())?;
                        i = 0;
                        continue 'merge;
                    }
                }
                i += 1;
            }
        }
        let moving_pixels: i32 = parts
            .iter()
            .filter(|part| !part.separate)
            .filter_map(|part| part.window)
            .map(|tile| tile[2] * tile[2])
            .sum();
        if moving_pixels > PIXEL_BUDGET {
            return None;
        }
        let mut front = Vec::new();
        let mut cached = HashSet::new();
        let mut pixels = 0;
        for entry in parts.iter().flat_map(|part| &part.front) {
            if let Some(window) = entry.window {
                let area = window.area() * if entry.blend == "overlay" { 2 } else { 1 };
                if pixels + area <= PIXEL_BUDGET && cached.insert(entry.id) {
                    front.push(entry);
                    pixels += area;
                }
            }
        }
        let stack = front.iter().any(|layer| layer.blend == "overlay").then(|| {
            self.layers
                .iter()
                .skip_while(|layer| !ids.contains(layer.id.as_str()))
                .map(|layer| layer.id.as_str())
                .collect::<Vec<_>>()
        });
        let move_tiles = (parts.len() == 2
            && parts.iter().all(|part| {
                !part.separate
                    && part.members.is_empty()
                    && part.window.is_some_and(|tile| tile[2] <= 1024)
            })
            && !self.layers.iter().any(|layer| layer.embedded))
        .then(|| {
            json!({ "parts": parts.iter().map(|part| json!({"id":part.id,"window":part.window}))
                .collect::<Vec<_>>(), "interleaved": interleaved })
        });
        let move_tile_offsets = move_tiles.as_ref().map(|_| {
            let mut start = 0;
            parts.iter().filter_map(|part| part.window).map(|[_, _, side]| {
                let bytes = side * side * 4;
                let offsets = [start, start + bytes, start + 2 * bytes];
                start = offsets[2];
                offsets
            }).collect::<Vec<_>>()
        });
        let bounds = parts.iter().map(|part| part.bounds).reduce(union)?;
        // A two-layer stack can certify source-over from the displayed frame
        // and, when the original images overlap, its isolated background tile.
        let mut stationary = self.layers.iter().filter(|l| l.shown && !ids.contains(l.id.as_str()));
        let peer_bounds = stationary.next().filter(|l| ids.len() == 1
            && stationary.next().is_none() && l.kind == "pixel" && l.blend == "normal"
            && !l.parented && !l.clipped && !l.adjusted_blend && !l.styled && !l.warped)
            .and_then(Layer::ink_bounds);
        Some(
            json!({ "parts": parts, "front": front, "stack": stack, "interleaved": interleaved,
            "moveTiles": move_tiles, "moveTileOffsets": move_tile_offsets, "bounds": bounds, "obstacles": obstacles,
            "peerBounds": peer_bounds }),
        )
    }
}

pub(super) fn plan(bytes: &[u8]) -> Value {
    match serde_json::from_slice::<Request>(bytes) {
        Ok(request) => request.plan().unwrap_or(Value::Null),
        Err(error) => json!({ "error": error.to_string() }),
    }
}
