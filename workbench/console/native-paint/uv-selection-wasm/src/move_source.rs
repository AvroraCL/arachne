//! Plan the moving layers and stationary planes used by the native drag preview.

use super::document_dimensions::GRID;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashSet;

#[cfg(target_arch = "wasm32")]
pub(super) mod frame;

type Rect = [i32; 4];
type Tile = [i32; 3];
const SIDE: i32 = GRID as i32;
const PIXEL_BUDGET: i32 = SIDE * SIDE;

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
        if !layer.eligible() {
            return None;
        }
        let bounds = if layer.kind == "pixel" {
            // With only this layer visible, the saved frame already contains
            // its isolated ink. The alpha scan finds the exact sprite even
            // after raster imports, erasing or earlier transformations.
            if ids.len() != 1
                || self.layers.iter().any(|other| other.shown && other.id != layer.id)
                || frame != [0, 0, SIDE, SIDE]
            {
                return None;
            }
            frame
        } else {
            pixel_bounds(layer.bounds?)
        };
        if bounds[0] < frame[0]
            || bounds[1] < frame[1]
            || bounds[2] > frame[2]
            || bounds[3] > frame[3]
        {
            return None;
        }
        let mut front = Vec::new();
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
            let bounds = pixel_bounds(layer.bounds?);
            let window = if ids.len() > 1
                && !layer.adjusted_blend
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
        if w != self.width
            || h != self.height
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
        Some(
            json!({ "parts": parts, "front": front, "stack": stack, "interleaved": interleaved,
            "moveTiles": move_tiles, "moveTileOffsets": move_tile_offsets, "bounds": bounds, "obstacles": obstacles }),
        )
    }
}

pub(super) fn plan(bytes: &[u8]) -> Value {
    match serde_json::from_slice::<Request>(bytes) {
        Ok(request) => request.plan().unwrap_or(Value::Null),
        Err(error) => json!({ "error": error.to_string() }),
    }
}
