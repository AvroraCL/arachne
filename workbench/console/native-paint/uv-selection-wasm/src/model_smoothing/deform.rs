//! A deformation starts with one immutable, welded copy of the visible object.
//! Splits at UV and normal seams receive the same positions during a drag.
mod distance;
mod slide;
use super::{primitives, Result, INVALID};
use crate::mesh_vectors::{cross, difference, dot, Point};
use serde::Serialize;
use std::collections::{HashMap, HashSet};

type Edge = [u32; 2];
type Rails = Vec<Option<Point>>;
#[derive(Serialize)]
pub(crate) struct Target {
    mesh: u32,
    vertices: Vec<u32>,
    positions: Vec<f64>,
    distances: Vec<f64>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    seeds: Vec<u32>,
    tracks: Vec<usize>,
}
#[derive(Serialize)]
pub(crate) struct Plan {
    targets: Vec<Target>,
    rails: Vec<Rails>,
}

fn transform(p: Point, m: &[f64]) -> Point {
    std::array::from_fn(|i| p[0] * m[i] + p[1] * m[4 + i] + p[2] * m[8 + i] + m[12 + i])
}
fn edge(a: u32, b: u32) -> Edge {
    [a.min(b), a.max(b)]
}
pub(crate) fn plan(
    words: &[u32],
    positions: &[Point],
    kind: u32,
    world: &[f64; 16],
) -> Result<Plan> {
    let individual = matches!(kind, 4..=6);
    let selected_only = kind == 6;
    let kind = if individual { kind & 1 } else { kind };
    let mut pairs = Vec::new();
    let (parts, selected) = primitives(words, positions, (kind == 3).then_some(&mut pairs))?;
    if selected.is_empty() || selected.contains(&u32::MAX) {
        return Err("请先选择有效的网格元素");
    }
    let mut points = HashMap::new();
    let mut faces = Vec::new();
    let mut links = Vec::new();
    if kind == 1 {
        links.reserve(parts.iter().map(|part| part.edges.len()).sum());
    }
    for part in &parts {
        for (&id, &point) in part.ids.iter().zip(part.positions) {
            if id == u32::MAX || !point.iter().all(|v| v.is_finite()) {
                return Err(INVALID);
            }
            points.entry(id).or_insert(point);
        }
        if kind == 0 {
            continue;
        }
        let mut start = 0;
        for &[_, end] in part.spans {
            let edges = part.edges.get(start..end as usize).ok_or(INVALID)?;
            start = end as usize;
            let mut ring = Vec::with_capacity(if kind == 1 { 0 } else { edges.len() });
            // Only slide needs each polygon's winding. The distance field
            // uses a single contiguous list of authored boundaries.
            let output = if kind == 1 { &mut links } else { &mut ring };
            for &[a, b] in edges {
                let (a, b) = (
                    *part.ids.get(a as usize).ok_or(INVALID)?,
                    *part.ids.get(b as usize).ok_or(INVALID)?,
                );
                if a != b {
                    output.push([a, b]);
                }
            }
            if !ring.is_empty() {
                faces.push(ring);
            }
        }
    }
    let mut tracks = HashMap::new();
    let mut rails = Vec::new();
    let mut distances = HashMap::new();
    if selected_only || (kind < 2 && selected.len() == points.len()) {
        distances.extend(selected.iter().map(|&id| (id, (0., id))));
    } else if kind < 2 {
        for p in points.values_mut() {
            *p = transform(*p, world);
        }
        distances = distance::field(points, links, &selected, kind == 1);
    } else {
        for (id, paths) in slide::plan(&points, &faces, &selected, &pairs)? {
            tracks.insert(id, rails.len());
            rails.push(paths);
        }
    }
    let mut targets = Vec::new();
    for part in parts {
        let mut target = Target {
            mesh: part.mesh,
            vertices: Vec::new(),
            positions: Vec::new(),
            distances: Vec::new(),
            seeds: Vec::new(),
            tracks: Vec::new(),
        };
        for (i, id) in part.ids.iter().enumerate() {
            if let Some(&(d, seed)) = distances.get(id) {
                if individual {
                    target.seeds.push(seed);
                }
                target.distances.push(d);
            } else if let Some(&rail) = tracks.get(id) {
                target.tracks.push(rail);
            } else {
                continue;
            }
            target.vertices.push(i as u32);
            target.positions.extend_from_slice(&part.positions[i]);
        }
        if !target.vertices.is_empty() {
            targets.push(target);
        }
    }
    if targets.is_empty() {
        return Err("当前选择没有可移动的顶点");
    }
    Ok(Plan { targets, rails })
}

fn falloff(d: f64, radius: f64, kind: u32) -> f64 {
    if d == 0. {
        return 1.;
    }
    if d >= radius || radius <= 0. {
        return 0.;
    }
    let x = 1. - d / radius;
    match kind {
        1 => x,
        2 => x * x,
        3 => x.sqrt(),
        4 => (x * (2. - x)).sqrt(),
        5 => 1.,
        _ => x * x * (3. - 2. * x),
    }
}
fn rotate(p: Point, matrix: &[f64], weight: f64) -> Point {
    let pivot = [matrix[48], matrix[49], matrix[50]];
    let axis = [matrix[51], matrix[52], matrix[53]];
    let delta = difference(transform(p, &matrix[16..]), pivot);
    let (s, c) = (weight * matrix[54]).sin_cos();
    let perpendicular = cross(axis, delta);
    let parallel = dot(axis, delta) * (1. - c);
    transform(
        std::array::from_fn(|i| {
            pivot[i] + delta[i] * c + perpendicular[i] * s + axis[i] * parallel
        }),
        &matrix[32..],
    )
}
/// Input and output share an allocation. The UI transfers a fresh copy of
/// original positions every frame, so mouse and wheel never accumulate errors.
pub(crate) fn apply(
    positions: &mut [Point],
    extra: &[f64],
    matrix: &[f64; 55],
    radius: f64,
    kind: u32,
) {
    // Conjugate the shared transform by each island's local offset, including
    // fractional rotations. No extra matrix or geometry rebuild per island.
    let offsets = if kind >= 8 {
        Some(&extra[positions.len()..])
    } else {
        None
    };
    let kind = kind & 7;
    for (row, p) in positions.iter_mut().enumerate() {
        let offset = offsets.map_or([0.; 3], |v| [v[row * 3], v[row * 3 + 1], v[row * 3 + 2]]);
        let origin = difference(*p, offset);
        let result = if kind == 6 {
            std::array::from_fn(|i| origin[i] + (extra[row * 3 + i] - origin[i]) * radius)
        } else {
            let weight = falloff(extra[row], radius, kind);
            if weight == 0. {
                continue;
            }
            if weight < 1. && matrix[54] != 0. {
                rotate(origin, matrix, weight)
            } else {
                let moved = transform(origin, matrix);
                std::array::from_fn(|i| origin[i] + (moved[i] - origin[i]) * weight)
            }
        };
        *p = std::array::from_fn(|i| (result[i] + offset[i]) as f32 as f64);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn radius_handles_boundary_and_shape() {
        for k in 0..6 {
            assert_eq!(falloff(0., 1., k), 1.);
            assert_eq!(falloff(1., 1., k), 0.);
        }
        assert_eq!(falloff(0.5, 1., 0), 0.5);
        assert_eq!(falloff(0.5, 1., 2), 0.25);
    }
}
