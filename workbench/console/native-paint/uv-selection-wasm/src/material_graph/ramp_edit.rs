use super::{color, exact};
use serde_json::Value;

pub(super) fn valid_stops(stops: &[Value]) -> bool {
    let mut last = 0.0;
    stops.iter().all(|stop| {
        exact(stop, &["position", "color"]).is_some()
            && color(&stop["color"])
            && stop["position"].as_f64().is_some_and(|position| {
                let valid = last < position && position < 1.0;
                last = position;
                valid
            })
    })
}

#[cfg(target_arch = "wasm32")]
mod editor {
    use super::*;
    use crate::transfer::{decode_srgb64, working_component};
    use serde::{Deserialize, Serialize};
    use serde_json::json;
    use std::fmt::Write;

    #[derive(Clone, Deserialize, Serialize)]
    pub(in crate::material_graph) struct Ramp {
        low: Value,
        high: Value,
        #[serde(default)]
        stops: Vec<Value>,
    }

    #[derive(Deserialize)]
    #[serde(tag = "kind", rename_all = "camelCase")]
    pub(in crate::material_graph) enum Edit {
        Add,
        Color { index: usize, color: Value },
        Move { index: usize, position: Option<f64> },
        Remove { index: usize },
    }

    fn midpoint(a: &Value, b: &Value) -> String {
        let decode = |color: &Value, i| {
            let hex = &color.as_str().unwrap()[i..i + 2];
            decode_srgb64(f64::from(u8::from_str_radix(hex, 16).unwrap()) / 255.0)
        };
        let encode = working_component::<true>("srgb");
        let mut color = String::from("#");
        for i in [1, 3, 5] {
            let first = decode(a, i);
            let last = decode(b, i);
            let channel = (255.0 * encode(first + (last - first) * 0.5)).round() as u8;
            write!(color, "{channel:02x}").unwrap();
        }
        color
    }

    fn position(stop: &Value) -> f64 {
        stop["position"].as_f64().unwrap()
    }

    impl Ramp {
        fn add(&mut self) -> Option<()> {
            let mut widest = (0, 0.0);
            let mut previous = 0.0;
            for (index, right) in self
                .stops
                .iter()
                .map(position)
                .chain(std::iter::once(1.0))
                .enumerate()
            {
                let width = right - previous;
                if width > widest.1 {
                    widest = (index, width);
                }
                previous = right;
            }
            let index = widest.0;
            let left = index.checked_sub(1).and_then(|i| self.stops.get(i));
            let right = self.stops.get(index);
            let start = left.map_or(0.0, position);
            let end = right.map_or(1.0, position);
            let at = (start + end) * 0.5;
            if at == start || at == end {
                return None;
            }
            let color = midpoint(
                left.map_or(&self.low, |stop| &stop["color"]),
                right.map_or(&self.high, |stop| &stop["color"]),
            );
            self.stops
                .insert(index, json!({"position":at,"color":color}));
            Some(())
        }

        pub(in crate::material_graph) fn apply(&self, edit: &Edit) -> Option<Self> {
            if !color(&self.low) || !color(&self.high) || !valid_stops(&self.stops) {
                return None;
            }
            let mut result = self.clone();
            match edit {
                Edit::Add => result.add()?,
                Edit::Color {
                    index,
                    color: swatch,
                } if color(swatch) => {
                    let target = match *index {
                        0 => &mut result.low,
                        i if i == self.stops.len() + 1 => &mut result.high,
                        i => &mut result.stops.get_mut(i - 1)?["color"],
                    };
                    target.clone_from(swatch);
                }
                Edit::Move {
                    index,
                    position: Some(at),
                } => {
                    let interior = index.checked_sub(1)?;
                    result.stops.get_mut(interior)?["position"] = json!(at);
                    result
                        .stops
                        .sort_by(|a, b| position(a).total_cmp(&position(b)));
                    if !valid_stops(&result.stops) {
                        return None;
                    }
                }
                Edit::Remove { index } => {
                    let interior = index.checked_sub(1).filter(|i| *i < self.stops.len())?;
                    result.stops.remove(interior);
                }
                _ => return None,
            }
            Some(result)
        }
    }
}

#[cfg(target_arch = "wasm32")]
pub(super) use editor::{Edit, Ramp};
