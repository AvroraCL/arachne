//! Deterministic face winding and triangle pairing. Primitive boundaries,
//! explicit seams and authored hard edges are never joined into a new quad.
mod bevel;
mod dissolve;
mod grid;
mod inset;
mod knife;
mod patch;
mod strip;
mod walls;

use serde::Deserialize;
use serde_json::{json, Value};
use std::collections::{BTreeMap, HashSet};

type Point = [f64; 3];
type Corner = (u32, Point, [f64; 2]);
type Edge = [u32; 2];
type Link = (usize, usize);
type Edges = BTreeMap<Edge, Vec<Link>>;
type Result<T> = std::result::Result<T, &'static str>;

#[derive(Default, Deserialize)]
struct Request {
    mode: String,
    faces: Vec<Vec<Corner>>,
    selected: HashSet<usize>,
    #[serde(default)]
    protected: Vec<Edge>,
    #[serde(default)]
    picked: Vec<u32>,
    #[serde(default)]
    delta: Point,
    #[serde(default, rename = "nextVertex")]
    next_vertex: u32,
    #[serde(default)]
    cuts: Vec<knife::Segment>,
    #[serde(default)]
    segments: Option<usize>,
    #[serde(default)]
    twist: i32,
    #[serde(default)]
    ease: bool,
    #[serde(default, rename = "useVerts")]
    use_verts: bool,
    #[serde(default, rename = "interpolateUv")]
    interpolate_uv: bool,
    #[serde(default, rename = "subdivisionV2")]
    subdivision_v2: bool,
    #[serde(default, rename = "bridgeUV")]
    bridge_uv: bool,
}

fn sub(a: Point, b: Point) -> Point {
    [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
}
fn dot(a: Point, b: Point) -> f64 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}
fn cross(a: Point, b: Point) -> Point {
    [
        a[1] * b[2] - a[2] * b[1],
        a[2] * b[0] - a[0] * b[2],
        a[0] * b[1] - a[1] * b[0],
    ]
}
fn unit(a: Point) -> Point {
    let s = dot(a, a).sqrt();
    if s > 0. {
        a.map(|v| v / s)
    } else {
        a
    }
}
fn normal(face: &[Corner]) -> Point {
    let mut n = [0.; 3];
    let p = face[0].1;
    for edge in face[1..].windows(2) {
        let tri = cross(sub(edge[0].1, p), sub(edge[1].1, p));
        for i in 0..3 {
            n[i] += tri[i];
        }
    }
    n
}
fn walk_edges(req: &Request, mut visit: impl FnMut(Edge, Link)) -> Result<()> {
    if req.faces.len() > crate::capacity::FACES
        || req.selected.iter().any(|&i| i >= req.faces.len())
    {
        return Err("面选区无效或超过 200 万个面");
    }
    for (row, face) in req.faces.iter().enumerate() {
        if face.len() < 3 {
            return Err("面顶点数量不足");
        }
        for (j, corner) in face.iter().enumerate() {
            let (a, b) = (corner.0, face[(j + 1) % face.len()].0);
            if a == b {
                return Err("网格包含零长度边，请先合并重复顶点");
            }
            visit([a.min(b), a.max(b)], (row, j));
        }
    }
    Ok(())
}

fn edges(req: &Request) -> Result<Edges> {
    let mut edges = Edges::new();
    walk_edges(req, |key, link| edges.entry(key).or_default().push(link))?;
    Ok(edges)
}

// Each shared edge should be traced once in each direction. Propagate the
// XOR relation across components before choosing a global sign per shell.
// A signed volume only has an exterior interpretation for closed shells.
// On an open patch prefer unselected neighbours, then the larger area.
struct Orientation {
    reverse: Vec<usize>,
    shells: Vec<Vec<usize>>,
}
fn winding(req: &Request, edges: &Edges) -> Result<Orientation> {
    let n = req.faces.len();
    let mut adjacency = vec![Vec::new(); n];
    let mut boundary = vec![false; n];
    for edge in edges.values() {
        if let &[(a, i), (b, j)] = edge.as_slice() {
            let same = req.faces[a][i].0 == req.faces[b][j].0;
            adjacency[a].push((b, same));
            adjacency[b].push((a, same));
        } else {
            for &(f, _) in edge {
                boundary[f] = true;
            }
        }
    }
    let mut flip = vec![None; n];
    let mut components = Vec::new();
    let mut reverse = Vec::new();
    for root in 0..n {
        if !req.selected.contains(&root) || flip[root].is_some() {
            continue;
        }
        let mut stack = vec![root];
        flip[root] = Some(false);
        let origin = req.faces[root][0].1;
        let mut component = Vec::new();
        let (mut closed, mut volume, mut votes, mut anchors) = (true, 0., 0., 0.);
        while let Some(f) = stack.pop() {
            component.push(f);
            let reversed = flip[f].unwrap();
            let side = if reversed { -1. } else { 1. };
            closed &= !boundary[f];
            let face = &req.faces[f];
            let normal = normal(face);
            let area = dot(normal, normal).sqrt();
            let p = sub(face[0].1, origin);
            for edge in face[1..].windows(2) {
                volume += side * dot(p, cross(sub(edge[0].1, origin), sub(edge[1].1, origin)));
            }
            votes += side * area;
            if !req.selected.contains(&f) {
                anchors += side * area;
            }
            for &(neighbor, same) in &adjacency[f] {
                let next = reversed ^ same;
                if let Some(prev) = flip[neighbor] {
                    if next != prev {
                        return Err("网格无法连续定向，请先检查重叠面与非流形边");
                    }
                } else {
                    flip[neighbor] = Some(next);
                    stack.push(neighbor);
                }
            }
        }
        let sign = if closed && volume.abs() > votes.abs().powf(1.5) * 1e-12 {
            volume
        } else if anchors.abs() > 0. {
            anchors
        } else {
            votes
        };
        let invert = (sign < 0.) ^ (req.mode == "inside");
        for &f in &component {
            if req.selected.contains(&f) && flip[f].unwrap() != invert {
                reverse.push(f);
            }
        }
        if matches!(req.mode.as_str(), "repairSolid" | "autoPairs") {
            components.push(component);
        }
    }
    reverse.sort_unstable();
    Ok(Orientation {
        reverse,
        shells: components,
    })
}

fn quad_pairs(req: &Request, shared: impl Iterator<Item = (Edge, [Link; 2])>) -> Vec<[usize; 4]> {
    let marked: HashSet<Edge> = req
        .protected
        .iter()
        .map(|e| [e[0].min(e[1]), e[0].max(e[1])])
        .collect();
    let mut candidates = Vec::new();
    let all = req.selected.len() == req.faces.len();
    for (key, [(a, i), (b, j)]) in shared {
        if marked.contains(&key)
            || !all && (!req.selected.contains(&a) || !req.selected.contains(&b))
        {
            continue;
        }
        let (f, g) = (&req.faces[a], &req.faces[b]);
        if f.len() != 3
            || g.len() != 3
            || f[i].0 != g[(j + 1) % 3].0
            || f[(i + 1) % 3].0 != g[j].0
            || f[(i + 2) % 3].0 == g[(j + 2) % 3].0
        {
            continue;
        }
        if f[i].2 != g[(j + 1) % 3].2 || f[(i + 1) % 3].2 != g[j].2 {
            continue;
        }
        let (n, m) = (unit(normal(f)), unit(normal(g)));
        let cosine = dot(n, m);
        if cosine < 0.8660254037844386 {
            continue;
        }
        let points = [f[(i + 1) % 3].1, f[(i + 2) % 3].1, f[i].1, g[(j + 2) % 3].1];
        // Only convex quads. Prefer a rectangular join if a triangle has
        // several legal neighbours. Use stable IDs for ties.
        let mut score = 2. * (1. - cosine);
        let mut valid = true;
        for k in 0..4 {
            let x = unit(sub(points[(k + 1) % 4], points[k]));
            let y = unit(sub(points[(k + 3) % 4], points[k]));
            if dot(cross(x, y), n) < 1e-6 {
                valid = false;
                break;
            }
            score += dot(x, y).abs();
        }
        if valid {
            candidates.push((score, [a, i, b, j]));
        }
    }
    candidates.sort_unstable_by(|a, b| a.0.total_cmp(&b.0).then(a.1.cmp(&b.1)));
    let mut used = vec![false; req.faces.len()];
    candidates
        .into_iter()
        .filter_map(|(_, entry)| {
            let [a, _, b, _] = entry;
            if used[a] || used[b] {
                return None;
            }
            used[a] = true;
            used[b] = true;
            Some(entry)
        })
        .collect()
}

fn pair(req: &Request, edges: &Edges) -> Value {
    let shared = edges
        .iter()
        .filter_map(|(&key, links)| Some((key, links.as_slice().try_into().ok()?)));
    json!({"pairs":quad_pairs(req, shared)})
}

// The interactive loop tool can send a triangle-only cage without converting
// millions of corner scalars to JSON. Keep validation, scoring and tie order
// shared with "quads". Non-triangular and legacy requests still use solve().
fn packed_quads(values: &mut [f64], count: usize) -> Option<usize> {
    if count > crate::capacity::FACES || count.checked_mul(19)? > values.len() {
        return None;
    }
    let (triangles, marks) = values.split_at(count * 19);
    if marks.len() % 2 != 0 {
        return None;
    }
    let id = |v: f64| (v == f64::from(v as u32)).then_some(v as u32);
    let mut request = Request {
        mode: "quads".into(),
        faces: Vec::with_capacity(count),
        ..Request::default()
    };
    for (i, row) in triangles.chunks_exact(19).enumerate() {
        match row[0] {
            0. => (),
            1. => {
                request.selected.insert(i);
            }
            _ => return None,
        }
        let mut face = Vec::with_capacity(3);
        for c in row[1..].chunks_exact(6) {
            if !c[1..].iter().all(|n| n.is_finite()) {
                return None;
            }
            face.push((id(c[0])?, [c[1], c[2], c[3]], [c[4], c[5]]));
        }
        request.faces.push(face);
    }
    for mark in marks.chunks_exact(2) {
        request.protected.push([id(mark[0])?, id(mark[1])?]);
    }
    // Sort by edge, then by input corner. This preserves the original
    // face order without storing a separate allocation for every edge.
    let mut links = Vec::with_capacity(count * 3);
    walk_edges(&request, |key, (row, corner)| {
        links.push((key, row * 3 + corner))
    })
    .ok()?;
    links.sort_unstable();
    let shared = links.chunk_by(|a, b| a.0 == b.0).filter_map(|group| {
        let &[(key, a), (_, b)] = group else {
            return None;
        };
        Some((key, [(a / 3, a % 3), (b / 3, b % 3)]))
    });
    let pairs = quad_pairs(&request, shared);
    // The greedy plan uses each face at most once, so four scalars per
    // pair always fit in the input. Do not retain references to scratch.
    for (out, pair) in values.chunks_exact_mut(4).zip(&pairs) {
        out.copy_from_slice(&pair.map(|v| v as f64));
    }
    Some(pairs.len())
}

/// # Safety
/// The caller supplies an exclusive allocation of length initialized f64s.
#[no_mangle]
pub unsafe extern "C" fn edit_quad_pairs(ptr: *mut f64, length: usize, count: usize) -> i32 {
    let values = unsafe { std::slice::from_raw_parts_mut(ptr, length) };
    packed_quads(values, count).map_or(-1, |pairs| pairs as i32)
}

fn solve(req: Request) -> Result<Value> {
    if req.mode == "wallLayout" {
        return walls::layout(&req);
    }
    let edges = edges(&req)?;
    match req.mode.as_str() {
        "gridLayout" => grid::layout(&req),
        "quadPatch" => patch::quads(&req, &edges),
        "repairSolid" => patch::repair(req, edges),
        "outside" | "inside" => Ok(json!({"reverse":winding(&req,&edges)?.reverse})),
        "vertexCaps" => bevel::caps(&req),
        "openBevel" => bevel::plan(&req, &edges),
        "loopBevel" => strip::plan(&req, &edges),
        "inset" => inset::plan(&req, &edges),
        "autoPairs" => patch::auto_pairs(req, &edges),
        "quads" => Ok(pair(&req, &edges)),
        "dissolveVertices" | "dissolveEdges" => dissolve::plan(&req, &edges),
        "subdivideEdges" => knife::subdivide(&req, &edges),
        "knife" => knife::plan(&req, &edges),
        "extrudeEdges" => patch::extrude(&req, &edges),
        "fillEdges" | "fillVertices" | "bridgeEdges" => patch::close(&req, &edges),
        _ => Err("未知的面操作"),
    }
}
pub(super) fn process(bytes: &[u8]) -> Value {
    serde_json::from_slice(bytes)
        .map_err(|_| "面数据无效")
        .and_then(solve)
        .unwrap_or_else(|error| json!({"error":error}))
}
