//! A closed edge loop separates each vertex fan into two sectors. Give each
//! sector one displaced point, without splitting any of the adjoining quads.
//! Corner interpolation is local to a face so UV islands stay independent.
use super::{cross, dot, normal, sub, unit, Edge, Edges, Link, Point, Request, Result};
use serde_json::{json, Value};
use std::collections::{BTreeMap, BTreeSet};

fn key(a: u32, b: u32) -> Edge {
    [a.min(b), a.max(b)]
}

pub(super) fn plan(req: &Request, edges: &Edges) -> Result<Value> {
    let fallback = || Ok(Value::Null);
    let mut selected = BTreeSet::new();
    let mut degree = BTreeMap::new();
    for &[a, b] in req.picked.as_chunks::<2>().0 {
        if selected.insert(key(a, b)) {
            for v in [a, b] {
                *degree.entry(v).or_insert(0) += 1;
            }
        }
    }
    if selected.is_empty()
        || degree.values().any(|&n| n != 2)
        || req.faces.iter().any(|f| f.len() != 4)
    {
        return fallback();
    }
    let mut outgoing = BTreeMap::new();
    let mut remaining = BTreeSet::new();
    let mut limit = f64::INFINITY;
    for (r, f) in req.faces.iter().enumerate() {
        for (i, &(v, p, _)) in f.iter().enumerate() {
            if !degree.contains_key(&v) {
                continue;
            }
            let (u, q, _) = f[(i + 1) % 4];
            if outgoing.insert((v, u), (r, i)).is_some() {
                return fallback();
            }
            remaining.insert((r, i));
            let d = sub(q, p);
            limit = limit.min(dot(d, d).sqrt());
        }
    }
    let mut moves = Vec::new();
    let mut strips = Vec::new();
    let mut max_scale = 1f64;
    for &edge in &selected {
        let Some(&[(a, i), (b, j)]) = edges.get(&edge).map(Vec::as_slice) else {
            return fallback();
        };
        let cosine = dot(unit(normal(&req.faces[a])), unit(normal(&req.faces[b])));
        if cosine < -0.999999 {
            return fallback();
        }
        strips.push((a, i, b, j, cosine));
        for start in [(a, i), (b, j)] {
            let (r, k) = start;
            let (v, p, _) = req.faces[r][k];
            let dir = unit(sub(req.faces[r][(k + 1) % 4].1, p));
            let left = unit(cross(normal(&req.faces[r]), dir));
            let mut sector: Vec<Link> = Vec::new();
            let mut cursor = start;
            let right = loop {
                if !remaining.remove(&cursor) {
                    return fallback();
                }
                sector.push(cursor);
                let (row, col) = cursor;
                let f = &req.faces[row];
                let (u, q, _) = f[(col + 3) % 4];
                if selected.contains(&key(v, u)) {
                    break unit(cross(sub(q, p), normal(f)));
                }
                let Some(&next) = outgoing.get(&(v, u)) else {
                    return fallback();
                };
                cursor = next;
            };
            // Miter the two offset lines. At a crossing stay on the
            // transverse edge, so a chamfer of a flat loop is a clean band.
            let mut axis: Point = std::array::from_fn(|k| left[k] + right[k]);
            if sector.len() == 2 {
                axis = unit(sub(req.faces[r][(k + 3) % 4].1, p));
            }
            let denom = 0.5 * (dot(axis, left) + dot(axis, right));
            if denom <= 1e-7 {
                return fallback();
            }
            let shift = axis.map(|x| x / denom);
            max_scale = max_scale.max(dot(shift, shift).sqrt());
            let mut corners = Vec::new();
            for (row, i) in sector {
                let f = &req.faces[row];
                let u = sub(f[(i + 3) % 4].1, p);
                let w = sub(f[(i + 1) % 4].1, p);
                let n = cross(u, w);
                let area = dot(n, n);
                if area <= 1e-14 * dot(u, u) * dot(w, w) {
                    return fallback();
                }
                let x = dot(cross(shift, w), n) / area;
                let y = dot(cross(u, shift), n) / area;
                corners.push((row, i, x, y));
            }
            moves.push((shift, corners));
        }
    }
    if !remaining.is_empty() || limit <= 0. {
        return fallback();
    }
    Ok(json!({"moves":moves,"strips":strips,"limit":0.49*limit/max_scale}))
}
