//! Solve all offsets in an open bevel patch against its original faces.
//! A shared corner is the intersection of its two inset lines. Returning
//! barycentric weights lets the host use the same cut for every UV channel.
use super::{cross, dot, normal, sub, unit, Edge, Edges, Request, Result};
use serde_json::{json, Value};
use std::collections::BTreeSet;

fn key(a: u32, b: u32) -> Edge {
    [a.min(b), a.max(b)]
}

pub(super) fn plan(req: &Request, edges: &Edges) -> Result<Value> {
    if req.picked.is_empty() || req.picked.len() % 2 != 0 {
        return Err("倒角边选区无效");
    }
    let selected: BTreeSet<_> = req
        .picked
        .chunks_exact(2)
        .map(|e| key(e[0], e[1]))
        .collect();
    let normals: Vec<_> = req.faces.iter().map(|f| unit(normal(f))).collect();
    let mut strips = Vec::with_capacity(selected.len());
    for edge in &selected {
        let Some(&[(a, i), (b, j)]) = edges.get(edge).map(Vec::as_slice) else {
            return Err("倒角边须由两个面共享");
        };
        if a == b || req.faces[a][i].0 == req.faces[b][j].0 {
            return Err("倒角相邻面绕序不一致");
        }
        let cosine = dot(normals[a], normals[b]);
        if cosine.abs() > 1. - 1e-10 {
            return Err("所选边两侧没有有效的夹角");
        }
        strips.push((a, i, b, j, cosine));
    }

    let mut limit = f64::INFINITY;
    let mut weights = Vec::with_capacity(req.faces.len());
    for (face, n) in req.faces.iter().zip(normals) {
        let mut row = Vec::with_capacity(face.len());
        for (i, &(id, p, _)) in face.iter().enumerate() {
            let (prev, a, _) = face[(i + face.len() - 1) % face.len()];
            let (next, b, _) = face[(i + 1) % face.len()];
            let left = selected.contains(&key(prev, id));
            let right = selected.contains(&key(id, next));
            if !left && !right {
                row.push([0., 0.]);
                continue;
            }
            let (u, v) = (sub(a, p), sub(b, p));
            let (lu, lv) = (dot(u, u).sqrt(), dot(v, v).sqrt());
            let area = dot(n, cross(v, u));
            if !area.is_finite() || area <= 1e-10 * lu * lv {
                return Err("倒角转角凹陷或退化，请检查选区");
            }
            // A single cut tapers inside its original edge, keeping the
            // adjacent unselected edge intact even at a high-valence fan.
            let x = if right { lv / area } else { 1. / lu };
            let y = if left { lu / area } else { 1. / lv };
            // Keep each displaced corner in its own half of the wedge.
            limit = limit.min(0.49 / (x + y));
            row.push([x, y]);
        }
        weights.push(row);
    }
    Ok(json!({"weights":weights, "strips":strips, "limit":limit}))
}
