// Jacobi relaxation on UV vertices. A seam is two vertices even when XYZ agrees.
use serde::Deserialize;
use std::{
    collections::BTreeMap,
    io::{Read, Write},
};
#[derive(Deserialize)]
struct Input {
    points: Vec<[f64; 2]>,
    positions: Vec<[f64; 3]>,
    matrix: Option<[f64; 16]>,
    corners: Vec<usize>,
    movable: Vec<usize>,
    pins: Vec<usize>,
}
fn area(p: &[[f64; 2]], t: &[usize]) -> f64 {
    let [a, b, c] = [p[t[0]], p[t[1]], p[t[2]]];
    (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])
}
pub fn run(input: impl Read, output: impl Write) -> Result<(), Box<dyn std::error::Error>> {
    let Input {
        mut points,
        mut positions,
        matrix,
        corners,
        movable,
        pins,
    } = serde_json::from_reader(input)?;
    let n = points.len();
    if positions.len() != n
        || corners.len() % 3 != 0
        || corners.iter().chain(&movable).chain(&pins).any(|&i| i >= n)
    {
        return Err("UV 选区已改变".into());
    }
    // Inverse-length weights use the evaluated mesh's world metric. Omit
    // translation to avoid subtracting nearly equal, large world coordinates.
    if let Some(m) = matrix {
        for position in &mut positions {
            let [x, y, z] = *position;
            *position = std::array::from_fn(|i| m[i] * x + m[4 + i] * y + m[8 + i] * z);
            if !position.iter().all(|v| v.is_finite()) {
                return Err("UV 网格变换无效".into());
            }
        }
    }
    let mut edges = BTreeMap::new();
    let mut fixed = vec![true; n];
    for i in movable {
        fixed[i] = false
    }
    for i in pins {
        fixed[i] = true
    }
    for t in corners.chunks_exact(3) {
        for j in 0..3 {
            let (a, b) = (t[j], t[(j + 1) % 3]);
            let edge = (a.min(b), a.max(b));
            let (count, sides) = edges.entry(edge).or_insert((0u8, 0u8));
            *count = count.saturating_add(1);
            // Both faces of a folded or double-sided sheet can occupy the
            // same side of the UV edge. Such an edge is still a boundary.
            let signed = area(&points, &[edge.0, edge.1, t[(j + 2) % 3]]);
            if signed > 0. {
                *sides |= 1;
            } else if signed < 0. {
                *sides |= 2;
            }
        }
    }
    let mut neighbors = vec![Vec::new(); n];
    for ((a, b), (count, sides)) in edges {
        if count != 2 || sides != 3 {
            fixed[a] = true;
            fixed[b] = true;
        }
        let w = 1.
            / (0..3)
                .map(|k| (positions[a][k] - positions[b][k]).powi(2))
                .sum::<f64>()
                .sqrt()
                .max(1e-9);
        neighbors[a].push((b, w));
        neighbors[b].push((a, w));
    }
    let mut next = points.clone();
    for _ in 0..12 {
        for i in 0..n {
            if fixed[i] || neighbors[i].is_empty() {
                continue;
            }
            let sum = neighbors[i].iter().map(|v| v.1).sum::<f64>();
            for k in 0..2 {
                let target = neighbors[i]
                    .iter()
                    .map(|&(j, w)| points[j][k] * w)
                    .sum::<f64>()
                    / sum;
                next[i][k] = (points[i][k] + target) * 0.5;
            }
        }
        // Backtrack to avoid flips or collapsing small faces.
        let mut accepted = false;
        for _ in 0..10 {
            if corners.chunks_exact(3).all(|t| {
                let a = area(&points, t);
                a == 0. || area(&next, t) / a > 0.05
            }) {
                accepted = true;
                break;
            }
            for (p, q) in next.iter_mut().zip(&points) {
                for k in 0..2 {
                    p[k] = (p[k] + q[k]) * 0.5;
                }
            }
        }
        if !accepted {
            break;
        }
        std::mem::swap(&mut points, &mut next);
    }
    Ok(serde_json::to_writer(output, &points)?)
}
