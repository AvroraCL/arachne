//! Cap, bridge or extend boundary chains. Work only on
//! boundary half-edges and retain the surface's original winding.
use super::{cross, dot, sub, Edges, Point, Request, Result};
use serde_json::{json, Value};
use std::collections::{BTreeMap, HashMap, HashSet};

fn key(a: u32, b: u32) -> [u32; 2] {
    [a.min(b), a.max(b)]
}

fn rings(req: &Request, edges: &Edges) -> Result<(Vec<Vec<u32>>, bool)> {
    let mut picked = HashSet::new();
    if req.mode == "fillVertices" {
        let selected: HashSet<_> = req.picked.iter().copied().collect();
        for (&[a, b], parts) in edges {
            if parts.len() == 1 && selected.contains(&a) && selected.contains(&b) {
                picked.insert([a, b]);
            }
        }
    } else {
        if req.picked.len() % 2 != 0 {
            return Err("请重新选择边界");
        }
        for &[a, b] in req.picked.as_chunks::<2>().0 {
            let e = key(a, b);
            let uses = edges.get(&e).ok_or("边界已变化，请重新选择")?;
            if uses.len() == 1 {
                picked.insert(e);
            } else if req.mode == "bridgeEdges" {
                return Err("桥接只能选择开放边");
            }
        }
    }
    let mut next = BTreeMap::new();
    let mut incoming = HashSet::new();
    for edge in picked {
        let (index, j) = edges[&edge][0];
        let face = &req.faces[index];
        let a = face[j].0;
        let b = face[(j + 1) % face.len()].0;
        if next.insert(b, a).is_some() || !incoming.insert(a) {
            return Err("边界分叉或面朝向不一致，请检查选区和法线");
        }
    }
    if next.is_empty() {
        return Err("没有选中开口，请先选择边界环");
    }
    let mut loops = vec![];
    // A chain starts where no selected half-edge ends. Preserve its
    // endpoints instead of trying cyclic offsets or closing the strip.
    let starts: Vec<_> = next
        .keys()
        .filter(|v| !incoming.contains(*v))
        .copied()
        .collect();
    if !starts.is_empty() {
        if req.mode != "bridgeEdges" {
            return Err("开口边没有闭合，请选择一整圈边界");
        }
        if starts.len() != 2 {
            return Err("桥接需要两段独立开放边或两圈边界");
        }
        for mut id in starts {
            let mut chain = vec![id];
            while let Some(other) = next.remove(&id) {
                chain.push(other);
                id = other;
            }
            loops.push(chain);
        }
        if !next.is_empty() {
            return Err("不能同时桥接开放边段和闭合边界");
        }
        return Ok((loops, true));
    }
    while let Some((&start, _)) = next.first_key_value() {
        let mut row = vec![];
        let mut id = start;
        loop {
            row.push(id);
            id = next.remove(&id).ok_or("开口边没有闭合，请选择一整圈边界")?;
            if id == start {
                break;
            }
        }
        if row.len() < 3 || row.len() > 4096 {
            return Err("每个边界环需要 3 至 4096 个顶点");
        }
        loops.push(row);
    }
    if req.mode != "bridgeEdges" {
        // Check all disjoint rims in one pass, before generating any caps.
        let owner: HashMap<_, _> = loops
            .iter()
            .enumerate()
            .flat_map(|(i, ring)| ring.iter().map(move |&id| (id, i)))
            .collect();
        for face in &req.faces {
            if let Some(group) = owner.get(&face[0].0) {
                if face.iter().all(|c| owner.get(&c.0) == Some(group)) {
                    return Err("选区已包含覆盖面，请选择未封闭的开口");
                }
            }
        }
    }
    Ok((loops, false))
}

fn cap(
    ring: &[u32],
    positions: &HashMap<u32, Point>,
    edges: Option<&Edges>,
) -> Result<Vec<[usize; 3]>> {
    let mut tessellation = Vec::new();
    let start = positions[&ring[0]];
    let mut normal = [0.; 3];
    let mut extent: f64 = 0.;
    for edge in ring.windows(2) {
        let a = sub(positions[&edge[0]], start);
        let b = sub(positions[&edge[1]], start);
        let area = cross(a, b);
        extent = extent.max(dot(b, b));
        for i in 0..3 {
            normal[i] += area[i];
        }
    }
    let length = dot(normal, normal).sqrt();
    if length <= extent * 1e-10 {
        return Err("开口面积过小或边界交叉");
    }
    if ring
        .iter()
        .any(|id| dot(sub(positions[id], start), normal).abs() > length * extent.sqrt() * 1e-4)
    {
        let edges = edges.ok_or("请先将开口边界调整到同一平面，或分段补面")?;
        // Keep the polygon editable. Only its render triangles are projected.
        // Reject crossed contours and existing interior diagonals instead of
        // creating hidden non-manifold edges.
        let invalid = "开口折叠或边界交叉，请分段补面";
        let axis = (0..3)
            .max_by(|&i, &j| normal[i].abs().total_cmp(&normal[j].abs()))
            .unwrap();
        let mut indices = Vec::<u32>::new();
        earcut::Earcut::<f64>::new().earcut(
            ring.iter().map(|id| {
                let p = sub(positions[id], start);
                [p[(axis + 1) % 3], p[(axis + 2) % 3]]
            }),
            &[],
            &mut indices,
        );
        let n = ring.len();
        if indices.len() != 3 * (n - 2) {
            return Err(invalid);
        }
        let mut area = 0.;
        for tri in indices.as_chunks::<3>().0 {
            let mut t = tri.map(|i| i as usize);
            if normal[axis] < 0. {
                t.swap(1, 2);
            }
            let [a, b, c] = t.map(|i| positions[&ring[i]]);
            let face = cross(sub(b, a), sub(c, a));
            let signed = dot(normal, face);
            if signed <= length * dot(face, face).sqrt() * 1e-6 {
                return Err(invalid);
            }
            area += signed;
            for (x, y) in [(t[0], t[1]), (t[1], t[2]), (t[2], t[0])] {
                if (x + 1) % n != y && edges.contains_key(&key(ring[x], ring[y])) {
                    return Err(invalid);
                }
            }
            tessellation.push(t);
        }
        if (area - length * length).abs() > length * length * 1e-7 {
            return Err(invalid);
        }
    }
    Ok(tessellation)
}

// Keep the shorter rim on the outside. Cluster the inner rail ends
// around their matching outer corner, then interpolate along straight
// rails so intermediate bands cannot fan back across a collapsed edge.
fn ring_rails(na: usize, nb: usize, aspect: f64) -> Vec<([f64; 2], [f64; 2])> {
    use std::f64::consts::TAU;
    let n = na.max(nb);
    let m = na.min(nb);
    let step = TAU / m as f64;
    let sign = if na <= nb { -1. } else { 1. };
    let mut ratio = 1. / (1. + TAU * aspect.min(1.));
    if n != m {
        // A rail deviates at most 1/8 of a sector from its outer corner.
        // Leave both outer endpoints beyond each inner edge's support line.
        ratio = ratio.min(0.95 * (0.625 * step).cos());
    }
    let point = |angle: f64, r: f64| {
        let (s, c) = (sign * angle).sin_cos();
        [0.5 + 0.5 * r * c, 0.5 + 0.5 * r * s]
    };
    (0..n)
        .map(|i| {
            let outer = ((i * m + n / 2) / n) as f64 * step;
            let inner = outer + 0.25 * (TAU * i as f64 / n as f64 - outer);
            let pair = (point(outer, 1.), point(inner, ratio));
            if na <= nb {
                pair
            } else {
                (pair.1, pair.0)
            }
        })
        .collect()
}

// Sample the longer rim at every edge. Where the shorter rim repeats a
// vertex, only its end band needs a triangle. All inner bands stay quads.
fn bridge(
    req: &Request,
    a: &[u32],
    b: &[u32],
    open: bool,
    positions: &mut HashMap<u32, Point>,
    edges: &Edges,
    inserted: &mut Vec<(u32, u32, u32, f64)>,
    uv: &mut Vec<(u32, [f64; 2])>,
) -> Result<Vec<Vec<u32>>> {
    if open && req.twist != 0 {
        return Err("扭转仅适用于闭合环");
    }
    let na = a.len() - usize::from(open);
    let nb = b.len() - usize::from(open);
    let n = na.max(nb);
    let bands = req.segments.unwrap_or(1);
    if !(1..=64).contains(&bands)
        || n > 4096
        || n * bands + req.faces.len() > crate::capacity::FACES
    {
        return Err("桥接段数或面数超过预算");
    }
    let width = n + usize::from(open);
    let pair = |i: usize, offset: usize| {
        (
            a[((i * na + n / 2) / n) % a.len()],
            b[(b.len() + offset - (i * nb + n / 2) / n) % b.len()],
        )
    };
    let mut best = (0, f64::INFINITY);
    for offset in (if open { b.len() - 1 } else { 0 })..b.len() {
        let mut cost = 0.;
        for i in 0..width {
            let (u, v) = pair(i, offset);
            let d = sub(positions[&u], positions[&v]);
            cost += dot(d, d);
            if cost >= best.1 {
                break;
            }
        }
        if cost < best.1 {
            best = (offset, cost);
        }
    }
    let offset = (best.0 as i64 + i64::from(req.twist)).rem_euclid(b.len() as i64) as usize;
    let rails: Vec<_> = (0..width).map(|i| pair(i, offset)).collect();
    if rails.iter().any(|&(u, v)| edges.contains_key(&key(u, v))) {
        return Err("两个开口之间已经有连接边");
    }
    // A single strip for open chains or a concentric island for closed
    // rings. Duplicate rail ends on a shorter rim share one UV, even where
    // an end quad collapses into a triangle.
    let dist = |a: &u32, b: &u32| {
        let d = sub(positions[a], positions[b]);
        dot(d, d).sqrt()
    };
    let aspect = if req.bridge_uv {
        let length = |rim: &[u32]| {
            rim.iter()
                .zip(rim.iter().cycle().skip(1))
                .take(rim.len() - usize::from(open))
                .map(|(a, b)| dist(a, b))
                .sum::<f64>()
        };
        let depth = rails.iter().map(|(a, b)| dist(a, b)).sum::<f64>() / width as f64;
        (2. * depth / (length(a) + length(b)).max(1e-15)).clamp(0.05, 20.)
    } else {
        1.
    };
    let ring = if req.bridge_uv && !open {
        ring_rails(na, nb, aspect)
    } else {
        Vec::new()
    };
    let mut chart = |row: &[u32], t: f64| {
        if !req.bridge_uv {
            return;
        }
        for (i, &id) in row.iter().enumerate() {
            let coord = if open {
                let parameter = |m| ((i * m + n / 2) / n) as f64 / m as f64;
                let u = (1. - t) * parameter(na) + t * parameter(nb);
                [u / aspect.max(1.), (1. - t) * aspect.min(1.)]
            } else {
                let (a, b) = ring[i];
                std::array::from_fn(|j| a[j] + t * (b[j] - a[j]))
            };
            uv.push((id, coord));
        }
    };
    let mut prev: Vec<_> = rails.iter().map(|r| r.0).collect();
    chart(&prev, 0.);
    let mut faces = Vec::with_capacity(n * bands);
    let mut next = req.next_vertex;
    for k in 1..=bands {
        let mut row = Vec::with_capacity(width);
        let t = k as f64 / bands as f64;
        let t = if req.ease { t * t * (3. - 2. * t) } else { t };
        for &(u, v) in &rails {
            if k == bands {
                row.push(v);
                continue;
            }
            let id = next;
            next = next.checked_add(1).ok_or("桥接顶点溢出")?;
            let p = std::array::from_fn(|j| positions[&u][j] * (1. - t) + positions[&v][j] * t);
            if positions.insert(id, p).is_some() {
                return Err("桥接顶点冲突");
            }
            inserted.push((id, u, v, t));
            row.push(id);
        }
        for i in 0..n {
            let j = (i + 1) % width;
            let mut f = vec![prev[i], prev[j], row[j], row[i]];
            f.dedup();
            let p = positions[&f[0]];
            let normal = |i: usize| cross(sub(positions[&f[i]], p), sub(positions[&f[i + 1]], p));
            if f.len() < 3 || dot(normal(1), normal(f.len() - 2)) <= 0. {
                return Err("桥接会产生折叠面，请检查环的方向、位置和大小");
            }
            faces.push(f);
        }
        chart(&row, t);
        prev = row;
    }
    Ok(faces)
}

pub(super) fn close(req: &Request, edges: &Edges) -> Result<Value> {
    let (loops, open) = rings(req, edges)?;
    let mut inserted = vec![];
    let mut points = req.faces.iter().flatten().map(|c| (c.0, c.1)).collect();
    let mut caps = Vec::new();
    let mut uv = Vec::new();
    let faces = match (req.mode.as_str(), loops.as_slice()) {
        ("bridgeEdges", [a, b]) => {
            bridge(req, a, b, open, &mut points, edges, &mut inserted, &mut uv)?
        }
        ("bridgeEdges", _) => return Err("桥接需要两圈独立的开口边界"),
        _ => {
            for ring in &loops {
                caps.push(cap(ring, &points, Some(edges))?);
            }
            loops.clone()
        }
    };
    if req.faces.len() + faces.len() > crate::capacity::FACES {
        return Err("补面结果超过面数预算");
    }
    Ok(json!({"faces":faces,"rings":loops,"open":open,"inserted":inserted,"caps":caps,"uv":uv}))
}

// Return the source corners for each wall so the host can carry custom
// vertex channels across UV splits. Adjacent walls share one outer vertex.
pub(super) fn extrude(req: &Request, edges: &Edges) -> Result<Value> {
    if req.picked.is_empty()
        || req.picked.len() % 2 != 0
        || req.faces.iter().flatten().any(|c| c.0 >= req.next_vertex)
    {
        return Err("请重新选择开放边");
    }
    let mut next = req.next_vertex;
    let mut copies = HashMap::new();
    let mut vertex = |id| -> Result<u32> {
        if let Some(&value) = copies.get(&id) {
            return Ok(value);
        }
        let value = next;
        next = next.checked_add(1).ok_or("顶点数量过多")?;
        copies.insert(id, value);
        Ok(value)
    };
    let mut walls = vec![];
    let mut seen = HashSet::new();
    let mut outgoing = HashSet::new();
    let mut incoming = HashSet::new();
    for &[a, b] in req.picked.as_chunks::<2>().0 {
        let edge = key(a, b);
        if !seen.insert(edge) {
            continue;
        }
        let [(row, i)] = edges.get(&edge).ok_or("选边已变化")?.as_slice() else {
            return Err("挤出边仅支持开放边，请选择网格边界");
        };
        let f = &req.faces[*row];
        let (a, p, _) = f[*i];
        let (b, q, _) = f[(*i + 1) % f.len()];
        if !outgoing.insert(a) || !incoming.insert(b) {
            return Err("边界分叉或法线方向不一致");
        }
        let side = sub(q, p);
        let n = cross(side, req.delta);
        if dot(n, n) <= 1e-16 * dot(side, side) * dot(req.delta, req.delta) {
            return Err("请沿不同于选边的方向挤出非零距离");
        }
        walls.push((*row, *i, vertex(a)?, vertex(b)?));
    }
    if req.faces.len() + walls.len() > crate::capacity::FACES {
        return Err("挤出结果超过面数预算");
    }
    Ok(json!({"walls":walls,"nextVertex":next}))
}

// First orient the open surface so boundary half-edges form loops, then
// orient the closed shells by signed volume. Never patch a branched edge.
pub(super) fn repair(mut req: Request, edges: Edges) -> Result<Value> {
    if edges.values().any(|uses| uses.len() > 2) {
        return Err("非流形分叉不能自动封闭");
    }
    req.selected = (0..req.faces.len()).collect();
    req.picked = edges
        .iter()
        .filter(|(_, v)| v.len() == 1)
        .flat_map(|(e, _)| *e)
        .collect();
    if req.picked.is_empty() {
        let result = super::winding(&req, &edges)?;
        return Ok(json!({"reverse":result.reverse,"shells":result.shells,"caps":[]}));
    }
    let mut flipped = HashSet::new();
    let initial = super::winding(&req, &edges)?;
    for i in initial.reverse {
        flipped.insert(i);
        req.faces[i].reverse();
    }
    drop(edges);
    let (loops, _) = rings(&req, &super::edges(&req)?)?;
    let points = req
        .faces
        .iter()
        .flatten()
        .map(|c| (c.0, c.1))
        .collect::<HashMap<_, _>>();
    for ring in &loops {
        cap(ring, &points, None)?;
        req.faces
            .push(ring.iter().map(|id| (*id, points[id], [0., 0.])).collect());
        req.selected.insert(req.faces.len() - 1);
    }
    let closed = super::edges(&req)?;
    if closed.values().any(|v| v.len() != 2) {
        return Err("无法安全封闭网格");
    }
    let result = super::winding(&req, &closed)?;
    for i in result.reverse {
        if !flipped.remove(&i) {
            flipped.insert(i);
        }
    }
    let mut ids = flipped.into_iter().collect::<Vec<_>>();
    ids.sort_unstable();
    Ok(json!({"reverse":ids,"shells":result.shells,"caps":loops}))
}

// On a generated copy only, separate shells touching along an edge.
// Ordinary two-sided edges identify each shell unambiguously. Never guess
// a pairing on a branching sheet or leave an extra boundary behind.
pub(super) fn auto_pairs(mut req: Request, edges: &Edges) -> Result<Value> {
    if edges.values().all(|v| v.len() <= 2) {
        return Ok(super::pair(&req, edges));
    }
    if req.selected.len() != req.faces.len()
        || req.faces.iter().flatten().any(|c| c.0 >= req.next_vertex)
    {
        return Err("请重新选择整个网格");
    }
    let mut result = super::pair(&req, edges);
    let mut seen = HashSet::new();
    let mut edits = Vec::new();
    let mut next = req.next_vertex;
    for shell in super::winding(&req, edges)?.shells {
        let mut local = HashMap::new();
        for i in shell {
            for (j, c) in req.faces[i].iter_mut().enumerate() {
                let id = if let Some(&id) = local.get(&c.0) {
                    id
                } else {
                    let id = if seen.insert(c.0) {
                        c.0
                    } else {
                        next = next.checked_add(1).ok_or("重划顶点溢出")?;
                        next - 1
                    };
                    local.insert(c.0, id);
                    id
                };
                if id != c.0 {
                    edits.push((i, j, id));
                    c.0 = id;
                }
            }
        }
    }
    for links in edges.values().filter(|v| v.len() > 2) {
        let mut groups = BTreeMap::new();
        for &(i, j) in links {
            let f = &req.faces[i];
            let (a, b) = (f[j].0, f[(j + 1) % f.len()].0);
            groups.entry(key(a, b)).or_insert_with(Vec::new).push(a);
        }
        if groups.values().any(|g| g.len() != 2 || g[0] == g[1]) {
            return Err("请先处理非流形边");
        }
    }
    result["separate"] = json!(edits);
    result["next"] = json!(next);
    Ok(result)
}

// Linear quad remeshing. Stencils refer to *local* corners so UVs and skin
// weights on opposite sides of a seam can differ at the same vertex.
pub(super) fn quads(req: &Request, edges: &Edges) -> Result<Value> {
    if req.selected.is_empty() || req.faces.iter().flatten().any(|c| c.0 >= req.next_vertex) {
        return Err("请重新选择要重划的面");
    }
    let total = req.faces.len() - req.selected.len()
        + req
            .selected
            .iter()
            .map(|&i| req.faces[i].len())
            .sum::<usize>();
    if total > crate::capacity::FACES {
        return Err("局部重划超出面数预算");
    }
    let mut next = req.next_vertex;
    let mut mids = BTreeMap::new();
    let mut splits = Vec::new();
    for (&[a, b], links) in edges {
        if links.iter().any(|(i, _)| req.selected.contains(i)) {
            if links.len() > 2 {
                return Err("请先处理非流形边");
            }
            mids.insert([a, b], next);
            splits.push([a, b, next]);
            next = next.checked_add(1).ok_or("重划顶点溢出")?;
        }
    }
    let mut patches = Vec::new();
    for (i, f) in req.faces.iter().enumerate() {
        let n = f.len();
        let half: Vec<_> = (0..n)
            .map(|j| mids.get(&key(f[j].0, f[(j + 1) % n].0)).copied())
            .collect();
        if req.selected.contains(&i) {
            if n > 4 {
                return Err("请将多边面三角化后再重划");
            }
            patches.push((i, Some(next), half));
            next = next.checked_add(1).ok_or("重划顶点溢出")?;
        } else if half.iter().any(Option::is_some) {
            patches.push((i, None, half));
        }
    }
    Ok(json!({"patches":patches,"splits":splits,"next":next}))
}
