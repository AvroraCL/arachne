//! Build and smooth the authored neighborhood, then emit persisted vertex edits.

pub(super) mod deform;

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
    mut edge_selection: Option<&mut Vec<[u32; 2]>>,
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
            if let Some(pairs) = edge_selection.as_mut() {
                if picks.len() != 2 { return Err("请选择相邻的边"); }
                pairs.push([*ids.get(picks[0] as usize).ok_or(INVALID)?,
                            *ids.get(picks[1] as usize).ok_or(INVALID)?]);
            }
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

// Keep ordinary mesh-local IDs directly addressable. Bound the table
// by the selection, never by imported IDs (which can span all of u32).
struct Rows {
    dense: Vec<Option<u32>>,
    sparse: HashMap<u32, u32>,
}

impl Rows {
    fn get(&self, id: u32) -> Option<u32> {
        match self.dense.get(id as usize) {
            Some(row) => *row,
            None => self.sparse.get(&id).copied(),
        }
    }

    fn row(&mut self, id: u32, create: impl FnOnce() -> u32) -> u32 {
        if let Some(slot) = self.dense.get_mut(id as usize) {
            *slot.get_or_insert_with(create)
        } else {
            *self.sparse.entry(id).or_insert_with(create)
        }
    }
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
    let (primitives, selected) = primitives(words, positions, None)?;
    let mut slots = Rows {
        dense: vec![None; selected.len()],
        sparse: HashMap::new(),
    };
    // A partial pick still tests every triangle. Cache its membership
    // independently of the row table, with a sparse fallback for global IDs.
    let mut picked = vec![false; positions.len()];
    for &id in &selected {
        if let Some(value) = picked.get_mut(id as usize) {
            *value = true;
        }
    }
    let is_selected = |id: u32| {
        picked
            .get(id as usize)
            .copied()
            .unwrap_or_else(|| selected.contains(&id))
    };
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
                if !ids.iter().any(|&id| is_selected(id)) {
                    continue;
                }
                touches_selection = true;
                let dense = std::array::from_fn(|index| {
                    let id = ids[index];
                    slots.row(id, || {
                        let row = points.len() as u32;
                        points.push(primitive.positions[corners[index] as usize]);
                        mask.push(u8::from(is_selected(id)));
                        row
                    })
                });
                triangles.push(dense);
            }
            if touches_selection {
                for &[a, b] in boundary {
                    let a = *primitive.ids.get(a as usize).ok_or(INVALID)?;
                    let b = *primitive.ids.get(b as usize).ok_or(INVALID)?;
                    if a != b && (is_selected(a) || is_selected(b)) {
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
        *id = slots.get(*id).ok_or(INVALID)?;
    }
    let settings = Settings {
        factor,
        iterations: iterations as usize,
        axes,
        keep_boundary,
    };
    let smoothed = smooth_model_vertices(&points, &mask, &edges, &triangles, settings)
        .ok_or("平滑会折叠部分面，请减小系数或重复次数")?;
    for primitive in primitives {
        let mut target = Target {
            mesh: primitive.mesh,
            vertices: Vec::new(),
            positions: Vec::new(),
        };
        for (row, &id) in primitive.ids.iter().enumerate() {
            if !is_selected(id) {
                continue;
            }
            let Some(index) = slots.get(id) else {
                continue;
            };
            let index = index as usize;
            if points[index] != smoothed[index] {
                target.vertices.push(row as u32);
                target.positions.extend_from_slice(&smoothed[index]);
            }
        }
        if !target.vertices.is_empty() {
            step.targets.push(target);
        }
    }
    Ok(step)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn dense_and_sparse_ids_share_seam_aliases_without_selecting_neighbors() {
        let words = [
            1, 7, 6, 2, 6, 12, // one primitive, two triangular faces
            0, u32::MAX - 1, 2, 0, 2, 3, // logical IDs, with a split seam
            1, 3, 2, 6, // cumulative triangle and edge counts
            0, 1, 2, 3, 4, 5, // triangles
            0, 1, 1, 2, 2, 0, 3, 4, 4, 5, 5, 3, // boundaries
            7, 2, 0, 1, // select logical vertices 0 and MAX - 1
        ];
        let points = [
            [0., 0., 0.],
            [2., 0., 0.],
            [2., 2., 0.],
            [0., 0., 0.],
            [2., 2., 0.],
            [0., 2., 0.],
        ];
        let result = plan(&words, &points, 0.5, 1., 1, false).unwrap();
        let x = f64::from(2.0f32 / 3.);
        assert_eq!(result.targets.len(), 1);
        assert_eq!(result.targets[0].vertices, [0, 1, 3]);
        assert_eq!(result.targets[0].positions, [x, 0., 0., 1.5, 0., 0., x, 0., 0.]);
    }
}
