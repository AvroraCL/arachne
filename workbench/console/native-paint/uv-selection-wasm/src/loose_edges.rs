//! Recover a line graph from the flat endpoint stream saved by Only Faces.
//! Identity is local to one object. Keep encounter order for deterministic undo.
use serde::Deserialize;
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};

type Point = [f32; 3];
#[derive(Deserialize)]
struct Operation {
    edges: Vec<f32>,
    #[serde(default)]
    mode: String,
    #[serde(default)]
    selected: Vec<usize>,
    #[serde(default)]
    positions: Vec<f32>,
}
const INVALID: &str = "松散边或选区已变化，请重新选择";
fn key(a: usize, b: usize) -> [usize; 2] {
    [a.min(b), a.max(b)]
}

fn point_key(point: Point) -> [u32; 3] {
    point.map(|x| if x == 0. { 0 } else { x.to_bits() })
}

fn plan(input: Operation) -> Result<Value, &'static str> {
    let Operation {
        edges,
        mode,
        selected,
        positions,
    } = input;
    if edges.is_empty()
        || edges.len() % 6 != 0
        || edges.iter().chain(&positions).any(|v| !v.is_finite())
    {
        return Err(INVALID);
    }
    let mut ids = HashMap::new();
    let mut points = Vec::<Point>::new();
    let mut links = Vec::new();
    let mut existing = HashSet::new();
    for line in edges.as_chunks::<6>().0 {
        let mut pair = [0; 2];
        for (i, &point) in line.as_chunks::<3>().0.iter().enumerate() {
            let bits = point_key(point);
            pair[i] = *ids.entry(bits).or_insert_with(|| {
                points.push(point);
                points.len() - 1
            });
        }
        if pair[0] != pair[1] && existing.insert(key(pair[0], pair[1])) {
            links.push(pair);
        }
    }
    if mode.is_empty() {
        return Ok(json!({"positions":points.as_flattened(),"indices":links.as_flattened()}));
    }
    if selected.is_empty() || selected.iter().any(|&id| id >= points.len()) {
        return Err(INVALID);
    }
    match mode.as_str() {
        "move" | "vertex" => {
            let chosen: HashSet<_> = selected.iter().copied().collect();
            if chosen.len() != selected.len() {
                return Err(INVALID);
            }
            if mode == "move" {
                if selected.len() * 3 != positions.len() {
                    return Err(INVALID);
                }
                for (&id, &p) in selected.iter().zip(positions.as_chunks::<3>().0) {
                    points[id] = p;
                }
                // Endpoint coordinates identify a vertex on the next load.
                // Refuse an implicit weld that would renumber later selections.
                ids.clear();
                for (id, &point) in points.iter().enumerate() {
                    if ids.insert(point_key(point), id).is_some() {
                        return Err("变换会使松散边顶点重合");
                    }
                }
            } else {
                links.retain(|[a, b]| !chosen.contains(a) && !chosen.contains(b));
            }
        }
        "edge" => {
            if selected.len() % 2 != 0 {
                return Err(INVALID);
            }
            for &[a, b] in selected.as_chunks::<2>().0 {
                if !existing.remove(&key(a, b)) {
                    return Err(INVALID);
                }
            }
            links.retain(|[a, b]| existing.contains(&key(*a, *b)));
        }
        _ => return Err(INVALID),
    }
    let mut output = Vec::with_capacity(links.len() * 6);
    for [a, b] in links {
        output.extend(points[a]);
        output.extend(points[b]);
    }
    Ok(json!(output))
}

pub(crate) fn process(bytes: &[u8]) -> Value {
    serde_json::from_slice(bytes)
        .map_err(|_| INVALID)
        .and_then(plan)
        .unwrap_or_else(|error| json!({"error":error}))
}
