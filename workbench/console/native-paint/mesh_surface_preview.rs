//! Transient indexed preview. The editable mesh and history still use the
//! full corner representation. Uncertain projections go to the usual ear clipper.
use super::Surface;
#[path = "mesh_vectors.rs"]
mod vectors;
use std::collections::HashMap;
use vectors::{cross, difference as sub, dot, Point};

fn add(a: Point, b: Point) -> Point {
    std::array::from_fn(|i| a[i] + b[i])
}

fn direction(v: Point) -> Point {
    let scale = 1.0 / dot(v, v).sqrt();
    v.map(|x| x * scale)
}

// Match the workbench's stable dominant-axis projection and first ear.
fn order(p: [Point; 4], normal: Point) -> Option<[usize; 6]> {
    let mut axes = [0, 1, 2];
    axes.sort_by(|&a, &b| normal[b].abs().total_cmp(&normal[a].abs()));
    let [_, u, v] = axes;
    let mut area = 0.;
    let mut sign = 0.;
    for i in 0..4 {
        let (a, b, c) = (p[(i + 3) % 4], p[i], p[(i + 1) % 4]);
        area += (a[u] - b[u]) * (b[v] + a[v]);
        let turn = (b[u] - a[u]) * (c[v] - b[v]) - (b[v] - a[v]) * (c[u] - b[u]);
        if turn.abs() < 1e-18 || turn * sign < 0. {
            return None;
        }
        sign = turn;
    }
    if area * sign <= 0. {
        return None;
    }
    let indices = if area > 0. {
        [2, 3, 0, 0, 1, 2]
    } else {
        [3, 0, 1, 1, 2, 3]
    };
    for t in indices.chunks_exact(3) {
        let a = p[t[0]];
        let n = cross(sub(p[t[1]], a), sub(p[t[2]], a));
        if dot(n, n) < 1e-26 || dot(n, normal) <= 0. {
            return None;
        }
    }
    Some(indices)
}

pub(super) fn pack(mesh: &Surface) -> Option<Vec<u8>> {
    let mut normals = vec![[0.; 3]; mesh.points.len()];
    let mut indices = Vec::with_capacity(mesh.faces.len() * 6);
    let mut rows = Vec::new();
    let mut lookup = HashMap::new();
    for face in &mesh.faces {
        let p = std::array::from_fn(|i| mesh.points[face[i].0]);
        let [a, b, c, d] = p;
        let n = add(cross(sub(b, a), sub(c, a)), cross(sub(c, a), sub(d, a)));
        if dot(n, n) < 1e-26 {
            return None;
        }
        let order = order(p, direction(n))?;
        let mut corners = [0; 4];
        for (i, (id, uv)) in face.iter().enumerate() {
            normals[*id] = add(normals[*id], n);
            let uv = [uv[0] as f32, uv[1] as f32];
            let next = u32::try_from(rows.len()).ok()?;
            corners[i] = *lookup
                .entry((*id, uv.map(f32::to_bits)))
                .or_insert_with(|| {
                    rows.push((*id, uv));
                    next
                });
        }
        indices.extend(order.map(|i| corners[i]));
    }
    drop(lookup);
    let mut out = Vec::with_capacity(12 + rows.len() * 32 + indices.len() * 4);
    out.extend(b"MSP1");
    out.extend(u32::try_from(mesh.faces.len()).ok()?.to_le_bytes());
    out.extend(u32::try_from(rows.len()).ok()?.to_le_bytes());
    for &(id, _) in &rows {
        for x in mesh.points[id] {
            out.extend((x as f32).to_le_bytes());
        }
    }
    for &(id, _) in &rows {
        let n = normals[id];
        if dot(n, n) == 0. {
            return None;
        }
        for x in direction(n) {
            out.extend((x as f32).to_le_bytes());
        }
    }
    for (_, uv) in rows {
        for x in uv {
            out.extend(x.to_le_bytes());
        }
    }
    for i in indices {
        out.extend(i.to_le_bytes());
    }
    Some(out)
}
