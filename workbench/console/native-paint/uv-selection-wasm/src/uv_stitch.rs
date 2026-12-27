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

fn transform(
    points: &[Uv],
    size: [u32; 2],
    source: [usize; 2],
    target: [usize; 2],
) -> Result<(impl Fn(usize) -> Uv + '_, f64, f64), &'static str> {
    let [w, h] = size.map(f64::from);
    let delta = move |a: Uv, b: Uv| [(b[0] - a[0]) * w, (b[1] - a[1]) * h];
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
    let map = move |i: usize| {
        if i == source[0] {
            return a;
        }
        if i == source[1] {
            return b;
        }
        let [dx, dy] = delta(p, points[i]);
        let result = [a[0] + (c * dx - s * dy) / w, a[1] + (s * dx + c * dy) / h];
        result.map(|v| f64::from(v as f32))
    };
    Ok((map, c.hypot(s), s.atan2(c).to_degrees()))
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

    let (map, scale, angle) = transform(&points, size, source, target)?;
    let ids: BTreeSet<_> = moving.iter().flat_map(|&i| triangles[i]).collect();
    if !source.iter().all(|i| ids.contains(i)) {
        return Err("移动的 UV 岛不包含接缝");
    }
    let mut next = points.clone();
    for &i in &ids {
        next[i] = map(i);
    }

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
    Ok(json!({"points":changes,"scale":scale,"angle":angle}))
}

#[derive(Deserialize)]
pub(super) struct Search {
    points: Vec<Uv>,
    triangles: Vec<[usize; 3]>,
    islands: Vec<usize>,
    edges: Vec<[usize; 7]>,
}

// Test all directed seams against one index of the stationary geometry.
// Large jobs return an explicitly incomplete result under the same search
// budget as UV diagnostics. Preview rechecks the chosen direction exactly.
pub(super) fn find(request: Search, size: [u32; 2]) -> Result<Value, &'static str> {
    let Search {
        points,
        triangles,
        islands,
        edges,
    } = request;
    if triangles.len() != islands.len()
        || triangles.len() > crate::capacity::TRIANGLES
        || edges.len() > 3 * triangles.len()
        || points.len() > 3 * crate::capacity::TRIANGLES
        || triangles.iter().flatten().any(|&i| i >= points.len())
        || points.iter().flatten().any(|v| v.abs() > 65536.)
    {
        return Err("无效的 UV 接缝布局");
    }
    let mut groups = std::collections::HashMap::<usize, Vec<usize>>::new();
    let mut fixed = Vec::with_capacity(triangles.len());
    for (i, tri) in triangles.iter().enumerate() {
        groups.entry(islands[i]).or_default().push(i);
        if let Some(f) = face(i, tri.map(|id| points[id])) {
            fixed.push(f);
        }
    }
    let mut budget = 24_000_000usize;
    let mut hits = Vec::new();
    if fixed.is_empty() {
        return Ok(json!({"hits":[],"complete":true}));
    }
    let tree = Tree::build(&mut fixed, 0);
    let mut moved = Vec::new();
    'seam: for [edge, island, a, b, c, d, tile] in edges {
        if budget == 0 {
            break;
        }
        if [a, b, c, d].iter().any(|&i| i >= points.len()) {
            return Err("接缝端点无效");
        }
        if !(1001..=1999).contains(&tile) {
            return Err("接缝瓦片无效");
        }
        let x = ((tile - 1001) % 10) as f64;
        let y = -(((tile - 1001) / 10) as f64);
        let inside = |[u, v]: Uv| (x..=x + 1.).contains(&u) && (y..=y + 1.).contains(&v);
        let Some(chart) = groups.get(&island) else {
            return Err("接缝所属岛无效");
        };
        let Ok((map, scale, _)) = transform(&points, size, [a, b], [c, d]) else {
            continue;
        };
        moved.clear();
        let mut ends = [false; 2];
        let mut changed = false;
        for &i in chart {
            if budget == 0 {
                break 'seam;
            }
            budget -= 1;
            let tri = triangles[i];
            ends[0] |= tri.contains(&a);
            ends[1] |= tri.contains(&b);
            let uv = tri.map(&map);
            let orig = tri.map(|id| points[id]);
            changed |= orig != uv;
            if orig.iter().any(|&p| !inside(p))
                || uv.iter().any(|&p| !inside(p))
                || area(orig[0], orig[1], orig[2]) * area(uv[0], uv[1], uv[2]) <= 0.
            {
                continue 'seam;
            }
            let Some(f) = face(i, uv) else {
                continue 'seam;
            };
            if tree
                .hit_where(&fixed, &f, &mut budget, &|id| islands[id] != island)
                .is_some()
            {
                continue 'seam;
            }
            moved.push(f);
        }
        if !changed || ends != [true, true] {
            continue;
        }
        let own = Tree::build(&mut moved, 0);
        for f in &moved {
            if own.hit(&moved, f, &mut budget).is_some() {
                continue 'seam;
            }
            if budget == 0 {
                break 'seam;
            }
        }
        hits.push((edge, scale));
    }
    hits.sort_by(|&(a, x), &(b, y)| x.ln().abs().total_cmp(&y.ln().abs()).then(a.cmp(&b)));
    Ok(json!({"hits":hits,"complete":budget>0}))
}
