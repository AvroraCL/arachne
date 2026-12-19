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

// Each trimmed face contributes a directed side to the cap. Open fans
// have one unmatched start and end. Closing only those endpoints keeps
// the original boundary open. Reject bow ties and disjoint fans.
pub(super) fn caps(req: &Request) -> Result<Value> {
    use std::collections::BTreeMap;
    let mut fans = BTreeMap::<u32, Vec<(u32, u32)>>::new();
    if req.picked.len() % 3 != 0 {
        return Err("顶点倒角边界无效");
    }
    for &[v, a, b] in req.picked.as_chunks::<3>().0 {
        fans.entry(v).or_default().push((a, b));
    }
    let mut caps = vec![];
    for sides in fans.values() {
        if sides.len() == 1 {
            continue;
        }
        let mut next = BTreeMap::new();
        let mut incoming = BTreeSet::new();
        for &(a, b) in sides {
            if a == b || next.insert(a, b).is_some() || !incoming.insert(b) {
                return Err("倒角边界分叉，请先检查面朝向和多面共用边");
            }
        }
        let start = next
            .keys()
            .find(|v| !incoming.contains(*v))
            .copied()
            .unwrap_or(sides[0].0);
        let mut ring = vec![start];
        let mut current = start;
        while let Some(to) = next.remove(&current) {
            if to == start {
                break;
            }
            ring.push(to);
            current = to;
        }
        if !next.is_empty() || ring.len() < 3 {
            return Err("倒角顶点连接了分离的面，请先拆分顶点");
        }
        caps.push(ring);
    }
    if let Some(n @ 2..) = req.segments {
        return Ok(json!({"caps":caps,"profiles":profiles(req,n)?}));
    }
    Ok(json!({"caps":caps}))
}

// Rational quadratic fillets. The original corner is the intersection of
// both tangents. Compute the weights once for position and all UV channels.
fn profiles(req: &Request, segments: usize) -> Result<Vec<Vec<[f64; 3]>>> {
    if !(2..=32).contains(&segments)
        || req.faces.len() != req.picked.len() / 3
        || req.faces.len() > crate::capacity::FACES / segments
    {
        return Err("顶点倒角段数或面数超出范围");
    }
    let mut curves = Vec::with_capacity(req.faces.len());
    for face in &req.faces {
        let [a, p, b] = face.as_slice() else {
            return Err("倒角端点无效");
        };
        let u = unit(sub(a.1, p.1));
        let v = unit(sub(b.1, p.1));
        let weight = ((1. - dot(u, v)).clamp(0., 2.) * 0.5).sqrt();
        if weight <= 1e-8 {
            return Err("倒角边重叠，请检查顶点");
        }
        let mut curve = Vec::with_capacity(segments - 1);
        for i in 1..segments {
            let t = i as f64 / segments as f64;
            let w = [(1. - t) * (1. - t), 2. * weight * t * (1. - t), t * t];
            let sum = w.iter().sum::<f64>();
            curve.push(w.map(|x| x / sum));
        }
        curves.push(curve);
    }
    Ok(curves)
}
