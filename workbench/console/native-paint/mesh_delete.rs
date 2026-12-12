//! Resolve selected render rows to complete polygons, including UV seam aliases.
use serde::Deserialize;
use std::collections::HashSet;
use std::io::{Read, Write};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
enum Mode {
    Vertex,
    Edge,
    Face,
}

#[derive(Deserialize)]
struct Part {
    mode: Mode,
    selected: Vec<usize>,
    // Triangle -> polygon for faces, render row -> topological point otherwise.
    rows: Vec<usize>,
    polygons: Vec<Vec<usize>>,
}

fn edge(a: usize, b: usize) -> (usize, usize) {
    (a.min(b), a.max(b))
}

fn removed(part: Part) -> Result<Vec<usize>, &'static str> {
    let invalid = "删除选区已变化，请重新选择";
    if part.selected.is_empty() {
        return Err(invalid);
    }
    let ids = part
        .selected
        .iter()
        .map(|&i| part.rows.get(i).copied().ok_or(invalid))
        .collect::<Result<Vec<_>, _>>()?;
    if matches!(part.mode, Mode::Face) {
        return Ok(ids);
    }
    let mut vertices = HashSet::new();
    let mut edges = HashSet::new();
    if matches!(part.mode, Mode::Vertex) {
        vertices.extend(ids);
    } else {
        if ids.len() % 2 != 0 {
            return Err(invalid);
        }
        edges.extend(ids.chunks_exact(2).map(|p| edge(p[0], p[1])));
    }
    let mut output = Vec::new();
    for (index, polygon) in part.polygons.iter().enumerate() {
        let mut hit = false;
        for (i, &a) in polygon.iter().enumerate() {
            let b = polygon[(i + 1) % polygon.len()];
            hit |= vertices.contains(&a) || edges.contains(&edge(a, b));
        }
        if hit {
            output.push(index);
        }
    }
    if output.is_empty() {
        return Err(invalid);
    }
    Ok(output)
}

pub fn run(input: impl Read, output: impl Write) -> Result<(), Box<dyn std::error::Error>> {
    let parts: Vec<Part> = serde_json::from_reader(input)?;
    let result = parts
        .into_iter()
        .map(removed)
        .collect::<Result<Vec<_>, _>>()?;
    serde_json::to_writer(output, &result)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    fn plan(mode: Mode, selected: &[usize]) -> Result<Vec<usize>, &'static str> {
        removed(Part {
            mode,
            selected: selected.to_vec(),
            rows: vec![0, 1, 2, 3, 4, 1],
            polygons: vec![vec![0, 1, 2, 3], vec![2, 1, 4], vec![0, 3, 4]],
        })
    }
    #[test]
    fn shared_edges_and_seams_remove_only_incident_polygons() {
        assert_eq!(plan(Mode::Vertex, &[5]).unwrap(), [0, 1]);
        assert_eq!(plan(Mode::Edge, &[2, 5]).unwrap(), [0, 1]);
        assert_eq!(plan(Mode::Edge, &[3, 2]).unwrap(), [0]);
        assert!(plan(Mode::Edge, &[2, 0]).is_err());
        assert!(plan(Mode::Edge, &[0]).is_err());
        assert!(plan(Mode::Face, &[9]).is_err());
    }
}
