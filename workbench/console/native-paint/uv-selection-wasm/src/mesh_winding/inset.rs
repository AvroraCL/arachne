//! Unit offsets for a connected region. Only boundary edges generate walls.
//! Both sides of a fold must use the same displaced vertex.
use super::{cross, dot, normal, sub, unit, Edges, Point, Request, Result};
use serde_json::{json, Value};
use std::collections::BTreeMap;

const INVALID: &str = "内插边界相交或折角过尖，请缩小选区或使用逐面内插";

fn offset(a: Point, b: Point, na: Point, nb: Point) -> Result<Point> {
    let axis = cross(na, nb);
    if dot(axis, axis) > 1e-10 {
        // Moving along the common crease keeps both faces planar. For
        // unequal angles use the mean of the two projected widths.
        let tangent = unit(axis);
        let (x, y) = (dot(tangent, a), dot(tangent, b));
        if x * y > 1e-10 {
            return Ok(tangent.map(|v| 2. * v / (x + y)));
        }
    }
    let denom = 1. + dot(a, b);
    if denom < 1e-7 || dot(na, nb) < -0.999999 {
        return Err(INVALID);
    }
    Ok(std::array::from_fn(|i| (a[i] + b[i]) / denom))
}

pub(super) fn plan(req: &Request, edges: &Edges) -> Result<Value> {
    let normals: Vec<_> = req.faces.iter().map(|f| unit(normal(f))).collect();
    let mut incoming = BTreeMap::new();
    let mut outgoing = BTreeMap::new();
    // Outset uses the reverse side of the selected rim. Ignore the
    // artificial outer boundary of the neighbouring one-ring patch.
    let mut rim = BTreeMap::new();
    for &[a, b] in req.picked.as_chunks::<2>().0 {
        let key = [a.min(b), a.max(b)];
        if rim.insert(key, b).is_some() || edges.get(&key).is_none_or(|v| v.len() != 1) {
            return Err("向外内插需要连续的相邻面，请避开开放边界");
        }
    }
    for (key, links) in edges {
        if !rim.is_empty() && !rim.contains_key(key) {
            continue;
        }

        match links.as_slice() {
            &[(f, i)] => {
                let face = &req.faces[f];
                let (a, b) = (face[i], face[(i + 1) % face.len()]);
                if rim.get(key).is_some_and(|v| *v != a.0) {
                    return Err("向外内插需要一致的面朝向");
                }
                let side = unit(cross(normals[f], sub(b.1, a.1)));
                if dot(side, side) < 0.5
                    || incoming.insert(b.0, (side, normals[f])).is_some()
                    || outgoing.insert(a.0, (side, normals[f])).is_some()
                {
                    return Err(INVALID);
                }
            }
            &[(f, i), (g, j)] if req.faces[f][i].0 != req.faces[g][j].0 => {}
            _ => return Err(INVALID),
        }
    }
    if incoming.is_empty() {
        return Err("内插选区需要外轮廓");
    }
    let mut offsets = Vec::with_capacity(incoming.len());
    for (id, (left, n)) in incoming {
        let &(right, m) = outgoing.get(&id).ok_or(INVALID)?;
        offsets.push((id, offset(left, right, n, m)?));
    }
    Ok(json!({"offsets":offsets}))
}
