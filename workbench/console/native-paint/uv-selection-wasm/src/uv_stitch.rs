//! Rigid rotation + uniform scale in texels. Use precisely the f32 values
//! that glTF will store for the overlap test, including the welded endpoints.
use super::{area, Bounds, Face, Tree, Uv};
use serde::Deserialize;
use serde_json::{json, Value};
use std::collections::BTreeSet;

#[derive(Deserialize)]
pub(super) struct Stitch {
    points: Vec<Uv>,
    triangles: Vec<[usize; 3]>,
    moving: BTreeSet<usize>,
    source: [usize; 2],
    target: [usize; 2],
}

fn face(index: usize, mut uv: [Uv; 3]) -> Option<Face> {
    let a = area(uv[0], uv[1], uv[2]);
    if a.abs() <= 1e-16 {
        return None;
    }
    if a < 0. {
        uv.swap(1, 2);
    }
    let bounds = uv.iter().fold(
        Bounds {
            min: uv[0],
            max: uv[0],
        },
        |b, &p| b.union(Bounds { min: p, max: p }),
    );
    Some(Face { index, bounds, uv })
}

pub(super) fn plan(request: Stitch, size: [u32; 2]) -> Result<Value, &'static str> {
    let Stitch {
        points,
        triangles,
        moving,
        source,
        target,
    } = request;
    if triangles.len() > crate::capacity::TRIANGLES
        || points.len() > 3 * crate::capacity::TRIANGLES
        || moving.is_empty()
        || moving.last().is_some_and(|&i| i >= triangles.len())
        || triangles.iter().flatten().any(|&i| i >= points.len())
        || source.iter().chain(&target).any(|&i| i >= points.len())
        || points.iter().flatten().any(|v| v.abs() > 65536.)
    {
        return Err("缝合所需的 UV 数据无效");
    }

    let [w, h] = size.map(f64::from);
    let delta = |a: Uv, b: Uv| [(b[0] - a[0]) * w, (b[1] - a[1]) * h];
    let [p, q] = source.map(|i| points[i]);
    // Glued faces have opposite winding along the common model edge.
    let [b, a] = target.map(|i| points[i]);
    let [x, y] = delta(p, q);
    let [u, v] = delta(a, b);
    let len2 = x * x + y * y;
    if len2 < 1e-12 || u * u + v * v < 1e-12 {
        return Err("接缝长度为零，无法缝合");
    }
    let c = (u * x + v * y) / len2;
    let s = (v * x - u * y) / len2;
    let ids: BTreeSet<_> = moving.iter().flat_map(|&i| triangles[i]).collect();
    if !source.iter().all(|i| ids.contains(i)) {
        return Err("移动的 UV 岛不包含接缝");
    }
    let mut next = points.clone();
    for &i in &ids {
        let [dx, dy] = delta(p, points[i]);
        let result = [a[0] + (c * dx - s * dy) / w, a[1] + (s * dx + c * dy) / h];
        next[i] = result.map(|v| f64::from(v as f32));
    }
    next[source[0]] = a;
    next[source[1]] = b;

    // Index just the moving island. Unrelated overlaps elsewhere must not
    // block this edit. Shared corner contacts stay put on stationary islands.
    let mut faces = Vec::with_capacity(moving.len());
    for &i in &moving {
        let [a, b, c] = triangles[i];
        let prev = area(points[a], points[b], points[c]);
        let now = area(next[a], next[b], next[c]);
        if prev * now <= 0. {
            return Err("缝合会翻转或压扁三角面");
        }
        faces.push(face(i, triangles[i].map(|id| next[id])).ok_or("缝合后存在退化面")?);
    }
    let tree = Tree::build(&mut faces, 0);
    let mut budget = 24_000_000;
    for (i, tri) in triangles.iter().enumerate() {
        let pts = if moving.contains(&i) { &next } else { &points };
        if let Some(candidate) = face(i, tri.map(|id| pts[id])) {
            if tree.hit(&faces, &candidate, &mut budget).is_some() {
                return Err("缝合后 UV 会重叠，请交换方向或先腾出空间");
            }
            if budget == 0 {
                return Err("UV 过于复杂，无法确认缝合后是否重叠");
            }
        }
    }
    let changes: Vec<_> = ids
        .into_iter()
        .map(|i| (i, next[i][0], next[i][1]))
        .collect();
    Ok(json!({"points":changes,"scale":c.hypot(s),"angle":s.atan2(c).to_degrees()}))
}
