//! Build and smooth the authored neighborhood, then emit persisted vertex edits.

use crate::{
    mesh_smoothing::{smooth_model_vertices, Settings},
    mesh_vectors::Point,
};
use serde::Serialize;
use std::collections::{HashMap, HashSet};

const INVALID: &str = "原拓扑的面与边不一致，请重新打开工程";
type Result<T> = std::result::Result<T, &'static str>;

fn take<'a, T>(input: &mut &'a [T], count: usize) -> Result<&'a [T]> {
    let (section, rest) = input.split_at_checked(count).ok_or(INVALID)?;
    *input = rest;
    Ok(section)
}

fn face<'a>(words: &mut &'a [u32]) -> Result<(&'a [[u32; 3]], &'a [[u32; 2]])> {
    let header = take(words, 2)?;
    let (triangles, triangle_tail) = take(words, header[0] as usize)?.as_chunks();
    let (edges, edge_tail) = take(words, header[1] as usize)?.as_chunks();
    if !triangle_tail.is_empty() || !edge_tail.is_empty() {
        return Err(INVALID);
    }
    Ok((triangles, edges))
}

struct Primitive<'a> {
    mesh: u32,
    ids: &'a [u32],
    positions: &'a [Point],
    faces: &'a [u32],
    face_count: usize,
}

fn primitives<'a>(
    mut words: &'a [u32],
    mut positions: &'a [Point],
) -> Result<(Vec<Primitive<'a>>, HashSet<u32>)> {
    let mut primitives = Vec::new();
    let mut selected = HashSet::new();
    while !words.is_empty() {
        let header = take(&mut words, 4)?;
        let [mesh, vertex_count, face_count, selected_count] =
            [header[0], header[1], header[2], header[3]];
        let ids = take(&mut words, vertex_count as usize)?;
        let points = take(&mut positions, ids.len())?;
        for &row in take(&mut words, selected_count as usize)? {
            selected.insert(*ids.get(row as usize).ok_or(INVALID)?);
        }
        let start = words;
        for _ in 0..face_count {
            face(&mut words)?;
        }
        primitives.push(Primitive {
            mesh,
            ids,
            positions: points,
            faces: &start[..start.len() - words.len()],
            face_count: face_count as usize,
        });
    }
    if !positions.is_empty() {
        return Err(INVALID);
    }
    Ok((primitives, selected))
}

#[derive(Serialize)]
struct Target {
    mesh: u32,
    vertices: Vec<u32>,
    positions: Vec<f64>,
}

#[derive(Serialize)]
pub(super) struct Step {
    #[serde(rename = "type")]
    kind: &'static str,
    targets: Vec<Target>,
}

pub(super) fn plan(
    words: &[u32],
    positions: &[Point],
    factor: f64,
    iterations: f64,
    axes: u32,
    keep_boundary: bool,
) -> Result<Step> {
    if !(factor > 0.0
        && factor <= 1.0
        && (1.0..=20.0).contains(&iterations)
        && iterations.fract() == 0.0
        && (1..=7).contains(&axes))
    {
        return Err("请输入有效的平滑参数并选择至少一个轴");
    }
    let (primitives, selected) = primitives(words, positions)?;
    let mut slots = HashMap::new();
    let mut points = Vec::new();
    let mut mask = Vec::new();
    let mut triangles = Vec::new();
    let mut edges = Vec::new();
    for primitive in &primitives {
        let mut faces = primitive.faces;
        for _ in 0..primitive.face_count {
            let (local_triangles, boundary) = face(&mut faces)?;
            let mut touches_selection = false;
            for &corners in local_triangles {
                let table = primitive.ids;
                let ids = [
                    *table.get(corners[0] as usize).ok_or(INVALID)?,
                    *table.get(corners[1] as usize).ok_or(INVALID)?,
                    *table.get(corners[2] as usize).ok_or(INVALID)?,
                ];
                if !ids.iter().any(|id| selected.contains(id)) {
                    continue;
                }
                touches_selection = true;
                let dense = std::array::from_fn(|index| {
                    let id = ids[index];
                    *slots.entry(id).or_insert_with(|| {
                        let row = points.len() as u32;
                        points.push(primitive.positions[corners[index] as usize]);
                        mask.push(u8::from(selected.contains(&id)));
                        row
                    })
                });
                triangles.push(dense);
            }
            if touches_selection {
                for &[a, b] in boundary {
                    let a = *primitive.ids.get(a as usize).ok_or(INVALID)?;
                    let b = *primitive.ids.get(b as usize).ok_or(INVALID)?;
                    if a != b && (selected.contains(&a) || selected.contains(&b)) {
                        edges.push([a, b]);
                    }
                }
            }
        }
    }
    let mut step = Step {
        kind: "vertexPositions",
        targets: Vec::new(),
    };
    if edges.is_empty() {
        return Ok(step);
    }
    for id in edges.as_flattened_mut() {
        *id = *slots.get(id).ok_or(INVALID)?;
    }
    let settings = Settings {
        factor,
        iterations: iterations as usize,
        axes,
        keep_boundary,
    };
    let smoothed = smooth_model_vertices(&points, &mask, &edges, &triangles, settings)
        .ok_or("平滑会折叠部分面，请减小系数或重复次数")?;
    let changed: HashMap<_, _> = selected
        .into_iter()
        .filter_map(|id| {
            let row = *slots.get(&id)? as usize;
            (points[row] != smoothed[row]).then_some((id, smoothed[row]))
        })
        .collect();
    for primitive in primitives {
        let mut target = Target {
            mesh: primitive.mesh,
            vertices: Vec::new(),
            positions: Vec::new(),
        };
        for (row, id) in primitive.ids.iter().enumerate() {
            if let Some(position) = changed.get(id) {
                target.vertices.push(row as u32);
                target.positions.extend_from_slice(position);
            }
        }
        if !target.vertices.is_empty() {
            step.targets.push(target);
        }
    }
    Ok(step)
}
