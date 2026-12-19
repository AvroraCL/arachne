//! A bevel path separates each interior vertex fan into two sectors. Give each
//! sector one displaced point, without splitting any of the adjoining quads.
//! Corner interpolation is local to a face so UV islands stay independent.
use super::{cross, dot, normal, sub, unit, Edge, Edges, Link, Point, Request, Result};
use serde_json::{json, Value};
use std::collections::{BTreeMap, BTreeSet};

fn key(a: u32, b: u32) -> Edge {
    [a.min(b), a.max(b)]
}

// Peel one quad ring at a time. Each step removes two samples per side.
// Even profiles end at a common point. Odd profiles retain one central
// triangle or quad. Indices before sides*segments belong to the strip arcs.
fn junction(sides: usize, segments: usize) -> Value {
    let mut faces = Vec::<Vec<usize>>::new();
    let mut points = Vec::new();
    let mut n = segments;
    let mut base = 0;
    let mut free = sides * segments;
    while n > 1 {
        let inner = n - 2;
        let corner = |i: usize| base + i * n;
        let inner_start = |i: usize| free + i * inner;
        for i in 0..sides {
            let start = corner(i);
            let prev = corner((i + sides - 1) % sides) + n - 1;
            faces.push(vec![start, start + 1, inner_start(i), prev]);
            for j in 0..inner {
                let next = free + (i * inner + j + 1) % (sides * inner);
                faces.push(vec![start + j + 1, start + j + 2, next, inner_start(i) + j]);
                points.push((i, j as f64 / inner as f64, inner as f64 / segments as f64));
            }
        }
        base = free;
        free += sides * inner;
        n = inner;
    }
    if n == 0 {
        points.push((0, 0., 0.));
    } else {
        faces.push((base..base + sides).collect());
    }
    json!({"points":points,"faces":faces})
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
    let segments = req.segments.unwrap_or(0);
    let mut branches = BTreeMap::new();
    let mut templates = BTreeMap::new();
    for (&id, &d) in &degree {
        if d > 2 {
            if d > 4 || !(1..=32).contains(&segments) {
                return fallback();
            }
            branches.insert(id, d);
            templates.entry(d).or_insert_with(|| junction(d, segments));
        }
    }
    if selected.is_empty() || req.faces.iter().any(|f| f.len() != 4) {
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
            if degree[&v] >= 2 {
                remaining.insert((r, i));
            }
            let d = sub(q, p);
            limit = limit.min(dot(d, d).sqrt());
        }
    }
    let mut moves = Vec::new();
    let mut strips = Vec::new();
    let mut max_scale = 1f64;
    let mut ends = BTreeSet::new();
    let mut links = BTreeMap::<u32, Vec<(usize, bool, u32)>>::new();
    for &edge in &selected {
        let Some(&[(a, i), (b, j)]) = edges.get(&edge).map(Vec::as_slice) else {
            return fallback();
        };
        let cosine = dot(unit(normal(&req.faces[a])), unit(normal(&req.faces[b])));
        if cosine < -0.999999 {
            return fallback();
        }
        let e = strips.len();
        let u = req.faces[a][i].0;
        let v = req.faces[b][j].0;
        if u == v {
            return fallback();
        }
        links.entry(u).or_default().push((e, true, v));
        links.entry(v).or_default().push((e, false, u));
        strips.push((a, i, b, j, cosine));
        for start in [(a, i), (b, j)] {
            let (r, k) = start;
            let (v, p, _) = req.faces[r][k];
            // Retreat both rails at an end. The tip remains at the old vertex,
            // keeping the rest of the fan and any unselected edge intact.
            if degree[&v] == 1 {
                ends.insert(v);
                let (other, idx) = if r == a { (b, j) } else { (a, i) };
                for (row, col, forward) in [(r, k, true), (other, (idx + 1) % 4, false)] {
                    let f = &req.faces[row];
                    let prev = sub(f[(col + 3) % 4].1, p);
                    let next = sub(f[(col + 1) % 4].1, p);
                    let area = dot(unit(normal(f)), cross(next, prev));
                    if area <= 1e-15 {
                        return fallback();
                    }
                    let lp = dot(prev, prev).sqrt();
                    let ln = dot(next, next).sqrt();
                    let (x, y) = if forward {
                        (ln / area, 1. / ln)
                    } else {
                        (1. / lp, lp / area)
                    };
                    let shift: Point = std::array::from_fn(|k| prev[k] * x + next[k] * y);
                    max_scale = max_scale.max(dot(shift, shift).sqrt()).max(limit * (x + y));
                    moves.push((shift, vec![(row, col, x, y)]));
                }
                continue;
            }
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
    // One ordered chart per path, opening closed paths at a single vertex.
    // Strip directions follow face winding, not the order of the selection.
    let mut seen = vec![false; strips.len()];
    let mut paths = Vec::new();
    for &start in ends.iter().chain(
        branches
            .keys()
            .chain(links.keys())
            .flat_map(|v| std::iter::repeat_n(v, links[v].len())),
    ) {
        let mut at = start;
        let mut path = Vec::new();
        while let Some(&(i, forward, to)) = links[&at].iter().find(|(i, _, _)| !seen[*i]) {
            seen[i] = true;
            let (r, k, _, _, _) = strips[i];
            let f = &req.faces[r];
            let d = sub(f[k].1, f[(k + 1) % 4].1);
            path.push((i, forward, dot(d, d).sqrt()));
            at = to;
            if branches.contains_key(&at) {
                break;
            }
        }
        if !path.is_empty() {
            paths.push(path);
        }
    }
    Ok(
        json!({"moves":moves,"strips":strips,"ends":ends,"paths":paths,"branches":branches,"templates":templates,"limit":0.49*limit/max_scale}),
    )
}
