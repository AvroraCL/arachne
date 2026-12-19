//! Replace a connected patch by its single oriented outer ring. References
//! to the original corners keep per-loop UVs and custom normals intact.
use super::{dot, normal, Corner, Edge, Edges, Link, Request, Result};
use serde_json::{json, Value};
use std::collections::{BTreeMap, BTreeSet, HashSet};

const INVALID: &str = "融并结果不是单个简单面，请缩小选区或检查重叠顶点";
const UV_SPLIT: &str = "融并会跨越 UV 接缝或锐边，请保留该边";
fn key(a: u32, b: u32) -> Edge {
    [a.min(b), a.max(b)]
}

fn continuous(a: Corner, b: Corner) -> bool {
    a.0 == b.0 && a.2.iter().zip(b.2).all(|(x, y)| (x - y).abs() < 1e-6)
}

fn outline(
    req: &Request,
    edges: &Edges,
    rows: &BTreeSet<usize>,
    remove: &HashSet<u32>,
    protected: &HashSet<Edge>,
) -> Result<(Vec<Link>, bool)> {
    let mut reproject = false;
    let mut boundary = BTreeMap::new();
    let mut kept = HashSet::new();
    for &row in rows {
        let face = &req.faces[row];
        for (i, &a) in face.iter().enumerate() {
            if !remove.contains(&a.0) {
                kept.insert(a.0);
            }
            let b = face[(i + 1) % face.len()];
            let edge = key(a.0, b.0);
            let links = &edges[&edge];
            if links.len() > 2 {
                return Err("选区包含非流形边，无法融并");
            }
            if let Some(&(other, k)) = links.iter().find(|(f, _)| *f != row && rows.contains(f)) {
                if protected.contains(&edge) {
                    return Err(UV_SPLIT);
                }
                let opposite = &req.faces[other];
                let next = opposite[(k + 1) % opposite.len()];
                if b.0 != opposite[k].0 || a.0 != next.0 {
                    return Err("相邻面方向不一致，无法融并");
                }
                if !continuous(b, opposite[k]) || !continuous(a, next) {
                    if !req.interpolate_uv {
                        return Err("UV 不连续，请选择重新插值或保留该边");
                    }
                    reproject = true;
                }
            } else {
                if (remove.contains(&a.0) || remove.contains(&b.0)) && protected.contains(&edge) {
                    return Err(UV_SPLIT);
                }
                if boundary.insert(a.0, (b.0, (row, i))).is_some() {
                    return Err(INVALID);
                }
            }
        }
    }
    let &start = boundary.keys().next().ok_or(INVALID)?;
    let mut vertex = start;
    let mut ring = Vec::new();
    loop {
        let (next, corner) = boundary.remove(&vertex).ok_or(INVALID)?;
        if !remove.contains(&vertex) {
            ring.push(corner);
        }
        vertex = next;
        if vertex == start {
            break;
        }
    }
    if !boundary.is_empty() || ring.len() != kept.len() || ring.len() < 3 {
        return Err("融并会丢失面、形成孔洞或移除未选顶点，请调整选区");
    }
    let face: Vec<_> = ring.iter().map(|&(i, j)| req.faces[i][j]).collect();
    let n = normal(&face);
    if dot(n, n) < 1e-26 || rows.iter().any(|&r| dot(normal(&req.faces[r]), n) <= 0.) {
        return Err("融并会产生折叠或退化面，请选择方向接近的相邻面");
    }
    Ok((ring, reproject))
}

pub(super) fn plan(req: &Request, edges: &Edges) -> Result<Value> {
    let vertices = req.mode == "dissolveVertices";
    let mut remove = HashSet::new();
    let mut cuts = BTreeSet::new();
    if vertices {
        remove.extend(req.picked.iter().copied());
        let mut found = HashSet::new();
        for &[a, b] in edges.keys() {
            if remove.contains(&a) || remove.contains(&b) {
                cuts.insert([a, b]);
                found.extend([a, b]);
            }
        }
        if !remove.is_subset(&found) {
            return Err("请选择连接到面的顶点");
        }
    } else {
        if req.picked.len() % 2 != 0 {
            return Err("请选择要融并的边");
        }
        cuts.extend(req.picked.chunks_exact(2).map(|v| key(v[0], v[1])));
    }
    if cuts.is_empty() {
        return Err("请先选择要融并的点或边");
    }
    let protected: HashSet<_> = req.protected.iter().map(|&[a, b]| key(a, b)).collect();
    let mut adjacency = BTreeMap::<usize, Vec<usize>>::new();
    for edge in &cuts {
        if protected.contains(edge) {
            return Err(UV_SPLIT);
        }
        match edges.get(edge).map(Vec::as_slice) {
            Some([(a, _), (b, _)]) if a != b => {
                adjacency.entry(*a).or_default().push(*b);
                adjacency.entry(*b).or_default().push(*a);
            }
            Some([(a, _)]) if vertices => {
                adjacency.entry(*a).or_default();
            }
            _ => return Err("请选择两面共用的内部边，边界边不能直接融并"),
        }
    }
    let mut groups = Vec::new();
    let mut consumed = HashSet::new();
    while let Some(&start) = adjacency.keys().next() {
        let mut rows = BTreeSet::new();
        let mut stack = vec![start];
        while let Some(row) = stack.pop() {
            if let Some(neighbours) = adjacency.remove(&row) {
                rows.insert(row);
                stack.extend(neighbours);
            }
        }
        if vertices {
            let touched: HashSet<u32> = rows
                .iter()
                .flat_map(|&r| &req.faces[r])
                .map(|c| c.0)
                .filter(|v| remove.contains(v))
                .collect();
            if !consumed.is_disjoint(&touched) {
                return Err("顶点连接到分离面，无法安全融并");
            }
            consumed.extend(touched);
        }
        let (ring, reproject) = outline(req, edges, &rows, &remove, &protected)?;
        groups.push((rows, ring, reproject));
    }
    let collapsed = if !vertices && req.use_verts {
        redundant(req, edges, &cuts, &groups)
    } else {
        BTreeSet::new()
    };
    let result: Vec<_> = groups
        .into_iter()
        .map(|(rows, mut ring, reproject)| {
            let before = ring.len();
            ring.retain(|&(i, j)| !collapsed.contains(&req.faces[i][j].0));
            json!({"rows":rows,"ring":ring,"simplified":ring.len()!=before,"reproject":reproject})
        })
        .collect();
    Ok(json!({"groups":result,"collapsed":collapsed}))
}

// Only collapse a cut endpoint if every incident polygon is rebuilt, its
// two surviving sides form a straight line and UV interpolation is unchanged.
fn redundant(
    req: &Request,
    edges: &Edges,
    cuts: &BTreeSet<Edge>,
    groups: &[(BTreeSet<usize>, Vec<Link>, bool)],
) -> BTreeSet<u32> {
    let rows: HashSet<_> = groups
        .iter()
        .flat_map(|(rows, _, _)| rows.iter().copied())
        .collect();
    let mut eligible: BTreeSet<_> = cuts.iter().flatten().copied().collect();
    let mut sides = BTreeMap::<u32, Vec<u32>>::new();
    for (edge, links) in edges {
        if cuts.contains(edge) {
            continue;
        }
        for [a, b] in [*edge, [edge[1], edge[0]]] {
            if !eligible.contains(&a) {
                continue;
            }
            if links.len() > 2 || links.iter().any(|(r, _)| !rows.contains(r)) {
                eligible.remove(&a);
            } else {
                sides.entry(a).or_default().push(b);
            }
        }
    }
    eligible.retain(|id|matches!(sides.get(id).map(Vec::as_slice),Some([a,b]) if !edges.contains_key(&key(*a,*b))));
    for (_, ring, reproject) in groups {
        let at = |i: usize| {
            let (r, j) = ring[i % ring.len()];
            req.faces[r][j]
        };
        let n = ring.len();
        for i in 0..n {
            let (v, p, uv) = at(i);
            if !eligible.contains(&v) {
                continue;
            }
            let (_, a, ua) = at(i + n - 1);
            let (_, b, ub) = at(i + 1);
            let span = super::sub(b, a);
            let d = super::sub(p, a);
            let length = dot(span, span);
            let t = dot(d, span) / length;
            let residual = super::sub(d, span.map(|x| x * t));
            if !(0. < t && t < 1.)
                || dot(residual, residual) > length * 1e-10
                || !reproject && (0..2).any(|k| (ua[k] + (ub[k] - ua[k]) * t - uv[k]).abs() > 1e-5)
            {
                eligible.remove(&v);
            }
        }
        if ring
            .iter()
            .filter(|&&(r, j)| !eligible.contains(&req.faces[r][j].0))
            .count()
            < 3
        {
            for &(r, j) in ring {
                eligible.remove(&req.faces[r][j].0);
            }
        }
    }
    eligible
}
