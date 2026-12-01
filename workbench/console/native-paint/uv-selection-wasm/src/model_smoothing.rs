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

struct Primitive<'a> {
    mesh: u32,
    ids: &'a [u32],
    positions: &'a [Point],
    spans: &'a [[u32; 2]],
    triangles: &'a [[u32; 3]],
    edges: &'a [[u32; 2]],
}

// The packed input stores primitives first, with contiguous face spans,
// triangles and boundaries. The remaining records are mesh-local selections.
fn primitives<'a>(
    mut words: &'a [u32],
    mut positions: &'a [Point],
) -> Result<(Vec<Primitive<'a>>, HashSet<u32>)> {
    let (count, rest) = words.split_first().ok_or(INVALID)?;
    words = rest;
    let mut primitives = Vec::new();
    let mut mesh_ids = HashMap::new();
    for _ in 0..*count {
        let [mesh, vertex_count, face_count, triangle_words, edge_words] =
            *take(&mut words, 5)?.first_chunk::<5>().unwrap();
        let ids = take(&mut words, vertex_count as usize)?;
        let points = take(&mut positions, ids.len())?;
        let span_words = (face_count as usize).checked_mul(2).ok_or(INVALID)?;
        let spans = take(&mut words, span_words)?.as_chunks().0;
        let (triangles, triangle_tail) = take(&mut words, triangle_words as usize)?.as_chunks();
        let (edges, edge_tail) = take(&mut words, edge_words as usize)?.as_chunks();
        if !triangle_tail.is_empty() || !edge_tail.is_empty() {
            return Err(INVALID);
        }
        mesh_ids.insert(mesh, ids);
        primitives.push(Primitive {
            mesh,
            ids,
            positions: points,
            spans,
            triangles,
            edges,
        });
    }
    if !positions.is_empty() {
        return Err(INVALID);
    }
    let mut selected = HashSet::new();
    while !words.is_empty() {
        let header = take(&mut words, 2)?;
        let picks = take(&mut words, header[1] as usize)?;
        if let Some(ids) = mesh_ids.get(&header[0]) {
            for &pick in picks {
                selected.insert(*ids.get(pick as usize).ok_or(INVALID)?);
            }
        }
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
        let (mut triangle_start, mut edge_start) = (0, 0);
        for &[triangle_end, edge_end] in primitive.spans {
            let triangle_end = triangle_end as usize;
            let edge_end = edge_end as usize;
            let local_triangles = primitive
                .triangles
                .get(triangle_start..triangle_end)
                .ok_or(INVALID)?;
            let boundary = primitive.edges.get(edge_start..edge_end).ok_or(INVALID)?;
            (triangle_start, edge_start) = (triangle_end, edge_end);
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
        if triangle_start != primitive.triangles.len() || edge_start != primitive.edges.len() {
            return Err(INVALID);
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
