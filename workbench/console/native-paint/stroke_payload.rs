//! Check the count and historical surface index shared by the stroke codecs.

use crate::stroke_inflate::{inflate, MAX_STROKES};
use indexmap::IndexMap;
use serde_json::value::RawValue;

pub(super) fn inspect(json: &[u8]) -> Option<(usize, Vec<String>)> {
    let strokes: Vec<IndexMap<String, &RawValue>> = serde_json::from_slice(json).ok()?;
    if !(1..=MAX_STROKES).contains(&strokes.len()) {
        return None;
    }
    let mut bindings = Vec::new();
    for stroke in &strokes {
        if stroke.contains_key("strokeBlock") {
            return None;
        }
        if let Some(value) = stroke.get("surfaceBinding") {
            if matches!(value.get(), "null" | "false" | "0" | "\"\"") {
                continue;
            }
            let binding = serde_json::from_str(value.get()).ok()?;
            if !bindings.contains(&binding) {
                bindings.push(binding);
            }
        }
    }
    Some((strokes.len(), bindings))
}

pub(super) fn decode(encoded: &[u8], count: usize, bindings: &[String]) -> Option<Vec<u8>> {
    let json = inflate(encoded)?;
    let (actual_count, actual_bindings) = inspect(&json)?;
    (actual_count == count && actual_bindings == bindings).then_some(json)
}
