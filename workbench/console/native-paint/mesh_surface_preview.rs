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
    let mut turns = [0.; 4];
    for (i, turn) in turns.iter_mut().enumerate() {
        let (a, b, c) = (p[(i + 3) % 4], p[i], p[(i + 1) % 4]);
        area += (a[u] - b[u]) * (b[v] + a[v]);
        *turn = (b[u] - a[u]) * (c[v] - b[v]) - (b[v] - a[v]) * (c[u] - b[u]);
        if !turn.is_finite() || turn.abs() < 1e-18 {
            return None;
        }
    }
    // A simple concave quad has exactly one reflex corner. The diagonal
    // must pass through it. Two sign changes may indicate a bow tie.
    let mut diagonal_02 = area > 0.;
    let mut reflex = false;
    for (i, turn) in turns.into_iter().enumerate() {
        if turn * area <= 0. {
            if reflex {
                return None;
            }
            reflex = true;
            diagonal_02 = i % 2 == 0;
        }
    }
    let indices = if diagonal_02 {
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

pub(super) fn pack(mesh: &Surface, parts: &[usize]) -> Option<Vec<u8>> {
    let mut normals = vec![[0.; 3]; mesh.points.len()];
    let mut orders = Vec::with_capacity(mesh.faces.len());
    for face in &mesh.faces {
        let p = std::array::from_fn(|i| mesh.points[face[i].0]);
        let [a, b, c, d] = p;
        let n = add(cross(sub(b, a), sub(c, a)), cross(sub(c, a), sub(d, a)));
        if dot(n, n) < 1e-26 {
            return None;
        }
        orders.push(order(p, direction(n))?.map(|i| i as u8));
        for (id, _) in face {
            normals[*id] = add(normals[*id], n);
        }
    }
    // Smooth normals across material boundaries, but give each primitive
    // its own compact index space. Reuse the single-part MSP1 payload.
    let mut out = Vec::new();
    let lengths = [mesh.faces.len()];
    let parts = if parts.is_empty() {
        &lengths[..]
    } else {
        out.extend(b"MSP2");
        parts
    };
    let mut start = 0usize;
    for &len in parts {
        let end = start.checked_add(len)?;
        append_part(&mut out, mesh, &normals, &orders, start..end)?;
        start = end;
    }
    (start == mesh.faces.len()).then_some(out)
}

fn append_part(
    out: &mut Vec<u8>,
    mesh: &Surface,
    normals: &[Point],
    orders: &[[u8; 6]],
    range: std::ops::Range<usize>,
) -> Option<()> {
    let faces = mesh.faces.get(range.clone())?;
    let mut indices = Vec::with_capacity(faces.len() * 6);
    let mut rows = Vec::new();
    let mut lookup = HashMap::new();
    for (face, order) in faces.iter().zip(&orders[range]) {
        let mut corners = [0; 4];
        for (i, (id, uv)) in face.iter().enumerate() {
            let uv = [uv[0] as f32, uv[1] as f32];
            let next = u32::try_from(rows.len()).ok()?;
            corners[i] = *lookup
                .entry((*id, uv.map(f32::to_bits)))
                .or_insert_with(|| {
                    rows.push((*id, uv));
                    next
                });
        }
        indices.extend(order.map(|i| corners[i as usize]));
    }
    drop(lookup);
    out.reserve(12 + rows.len() * 32 + indices.len() * 4);
    out.extend(b"MSP1");
    out.extend(u32::try_from(faces.len()).ok()?.to_le_bytes());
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
    Some(())
}

#[cfg(test)]
mod tests {
    use super::order;
    #[test]
    fn concave_diagonal_and_ambiguous_projection() {
        let z = [0., 0., 1.];
        let [a, b, c, d] = [[0., 0., 0.], [0.25, 0.5, 0.], [1., 1., 0.], [0., 1., 0.]];
        assert_eq!(order([a, b, c, d], z), Some([3, 0, 1, 1, 2, 3]));
        assert_eq!(order([b, c, d, a], z), Some([2, 3, 0, 0, 1, 2]));
        assert_eq!(order([a, d, c, b], [0., 0., -1.]), Some([3, 0, 1, 1, 2, 3]));
        assert!(order([a, c, d, [1., 0., 0.]], z).is_none());
    }
}
