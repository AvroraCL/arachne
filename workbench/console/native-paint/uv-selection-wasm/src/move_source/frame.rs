//! Destination coverage and dependency checks for a prepared layer drag.

use super::{overlaps, Rect, GRID};
use serde::{Deserialize, Serialize};
use std::collections::HashSet;

#[derive(Deserialize)]
struct Front {
    id: String,
    bounds: Rect,
    blend: String,
}

#[derive(Deserialize)]
struct Part {
    bounds: Rect,
    front: Vec<Front>,
    #[serde(skip)]
    painted: Option<Rect>,
}

#[derive(Deserialize)]
pub(crate) struct Planner {
    parts: Vec<Part>,
    front: HashSet<String>,
    obstacles: Option<Vec<Rect>>,
    stack: bool,
    interleaved: bool,
    #[serde(skip)]
    ready: HashSet<String>,
}

#[derive(Serialize)]
pub(crate) struct PartFrame<'a> {
    part: usize,
    front: Vec<&'a str>,
    destination: Rect,
    visible: Option<Rect>,
    original: Rect,
    damage: Rect,
    empty: bool,
}

fn pixels(offset: f64) -> i32 {
    let value = offset * GRID;
    let low = value.floor();
    low as i32 + i32::from(value - low >= 0.5)
}

fn translate([l, t, r, b]: Rect, [dx, dy]: [i32; 2]) -> Rect {
    [l + dx, t + dy, r + dx, b + dy]
}

fn relative([l, t, r, b]: Rect, [x, y]: [i32; 2]) -> Rect {
    [l - x, t - y, r - l, b - t]
}

impl Planner {
    pub(crate) fn open(bytes: &[u8]) -> Option<Self> {
        serde_json::from_slice(bytes).ok()
    }

    pub(crate) fn painted(&mut self, part: usize, bounds: Rect) {
        if let Some(part) = self.parts.get_mut(part) {
            part.painted = Some(bounds);
        }
    }

    pub(crate) fn ready(&mut self, layer: &str) {
        if let Some(id) = self.front.get(layer) {
            self.ready.insert(id.clone());
        }
    }

    pub(crate) fn ready_for_repeat(&self) -> bool {
        self.parts
            .iter()
            .flat_map(|part| &part.front)
            .all(|front| self.ready.contains(&front.id))
    }

    pub(crate) fn waiting_for_front(&self, offset: [f64; 2]) -> bool {
        let offset = offset.map(pixels);
        let mut waiting = false;
        for part in &self.parts {
            let destination = translate(part.painted.unwrap_or(part.bounds), offset);
            for front in &part.front {
                if self.ready.contains(&front.id) || !overlaps(front.bounds, destination) {
                    continue;
                }
                if !self.front.contains(&front.id) {
                    return false;
                }
                waiting = true;
            }
        }
        waiting
    }

    pub(crate) fn frame(&self, offset: [f64; 2], [x, y, w, h]: Rect) -> Option<Vec<PartFrame<'_>>> {
        self.plan([x, y, w, h], offset.map(pixels), None)
    }

    pub(crate) fn transformed(&self, viewport: Rect, bounds: Rect) -> Option<Vec<PartFrame<'_>>> {
        if self.parts.len() != 1 || bounds[0] >= bounds[2] || bounds[1] >= bounds[3] {
            return None;
        }
        self.plan(viewport, [0, 0], Some(bounds))
    }

    fn plan(&self, [x, y, w, h]: Rect, offset: [i32; 2], bounds: Option<Rect>) -> Option<Vec<PartFrame<'_>>> {
        let origin = [x, y];
        let mut frames = Vec::with_capacity(self.parts.len());
        for (index, part) in self.parts.iter().enumerate() {
            let Some(painted) = part.painted else {
                continue;
            };
            let destination = bounds.unwrap_or_else(|| translate(painted, offset));
            let mut front = Vec::new();
            let mut overlay = false;
            for layer in &part.front {
                if !overlaps(layer.bounds, destination) {
                    continue;
                }
                if !self.ready.contains(&layer.id) {
                    return None;
                }
                front.push(layer.id.as_str());
                overlay |= layer.blend == "overlay";
            }
            // Overlay blends replay the lower part's order. Avoid using an
            // incomplete backdrop when another front plane is still pending.
            if self.stack
                && overlay
                && self.parts[0].front.iter().any(|layer| {
                    overlaps(layer.bounds, destination) && !self.ready.contains(&layer.id)
                })
            {
                return None;
            }
            let [l, t, r, b] = destination;
            let visible = [l.max(x), t.max(y), r.min(x + w), b.min(y + h)];
            let empty = !self.interleaved
                && self.obstacles.as_ref().is_some_and(|boxes| {
                    !boxes.iter().any(|&bounds| overlaps(bounds, destination))
                });
            frames.push(PartFrame {
                part: index,
                front,
                destination,
                visible: (visible[0] < visible[2] && visible[1] < visible[3]).then_some(visible),
                original: relative(painted, origin),
                damage: relative(destination, origin),
                empty,
            });
        }
        (!frames.is_empty()).then_some(frames)
    }
}
