//! Translate selection by primitive and corner identities. UV seams can give
//! one model vertex or edge several UV counterparts, never the reverse.
use serde::Deserialize;
use serde_json::{json, Value};
use std::collections::{BTreeSet, HashMap, HashSet};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Part {
    primitive: u32,
    indices: Vec<usize>,
    aliases: Vec<u32>,
    corners: Vec<usize>,
    vertex_base: usize,
    edge_base: usize,
    edges: Vec<[usize; 2]>,
    faces: Vec<usize>,
    #[serde(default)]
    selected: Vec<usize>,
}

#[derive(Deserialize)]
struct Request {
    mode: u8,
    #[serde(default)]
    seams: bool,
    // Some(empty) deselects in the model. None reads the model selection.
    uv: Option<HashSet<usize>>,
    parts: Vec<Part>,
}

fn pair<T: Ord>(a: T, b: T) -> (T, T) {
    if a < b {
        (a, b)
    } else {
        (b, a)
    }
}

// A UV seam is exactly two visible UV edges sharing one model edge,
// not merely a pair of coincident UV coordinates. Count hidden polygon
// diagonals as incident faces too, so a third face cannot pass this check.
fn seam_pairs(p: &Part, exposed: &HashMap<(usize, usize), usize>, pairs: &mut Vec<[usize; 2]>) {
    enum Link {
        First(u32, usize),
        Pair([usize; 2]),
        Invalid,
    }
    let mut links = HashMap::new();
    for (tri, corners) in p.indices.chunks_exact(3).zip(p.corners.chunks_exact(3)) {
        for i in 0..3 {
            let j = (i + 1) % 3;
            let a = p.aliases[tri[i]];
            let b = p.aliases[tri[j]];
            if a == b {
                continue;
            }
            let edge = exposed.get(&pair(corners[i], corners[j])).copied();
            links
                .entry(pair(a, b))
                .and_modify(|link| {
                    *link = match (&*link, edge) {
                        (Link::First(start, first), Some(second))
                            if *start != a && *first != second =>
                        {
                            Link::Pair([(*first).min(second), (*first).max(second)])
                        }
                        _ => Link::Invalid,
                    };
                })
                .or_insert_with(|| edge.map_or(Link::Invalid, |id| Link::First(a, id)));
        }
    }
    pairs.extend(links.into_values().filter_map(|link| match link {
        Link::Pair(edges) => Some(edges),
        _ => None,
    }));
}

fn translate(req: Request) -> Option<Value> {
    let mut result = Vec::new();
    let mut pairs = Vec::new();
    let mut uv_ids = BTreeSet::new();
    for p in req.parts {
        if p.indices.len() != p.corners.len()
            || p.indices.len() != p.faces.len().checked_mul(3)?
            || p.indices.iter().any(|&i| i >= p.aliases.len())
        {
            return None;
        }
        let mut rows = Vec::new();
        let mut seen = HashSet::new();
        match req.mode {
            0 => {
                let keys: HashSet<_> = p
                    .selected
                    .iter()
                    .filter_map(|&row| p.aliases.get(row))
                    .copied()
                    .collect();
                for (&row, &corner) in p.indices.iter().zip(&p.corners) {
                    let uv = p.vertex_base.checked_add(corner)?;
                    let alias = p.aliases[row];
                    if let Some(input) = &req.uv {
                        if input.contains(&uv) && seen.insert(pair(alias, alias)) {
                            rows.push(row);
                        }
                    } else if keys.contains(&alias) {
                        uv_ids.insert(uv);
                    }
                }
            }
            1 => {
                let mut keys = HashSet::new();
                for edge in p.selected.chunks_exact(2) {
                    keys.insert(pair(*p.aliases.get(edge[0])?, *p.aliases.get(edge[1])?));
                }
                // Only the boundary edges exposed by the UV editor are eligible.
                // A polygon's internal triangulation is never a selectable edge.
                let mut matched = HashMap::new();
                for (i, &[a, b]) in p.edges.iter().enumerate() {
                    matched.insert(pair(a, b), p.edge_base.checked_add(i)?);
                }
                if req.seams {
                    seam_pairs(&p, &matched, &mut pairs);
                    continue;
                }
                for (tri, uv_tri) in p.indices.chunks_exact(3).zip(p.corners.chunks_exact(3)) {
                    for i in 0..3 {
                        let j = (i + 1) % 3;
                        let Some(&uv) = matched.get(&pair(uv_tri[i], uv_tri[j])) else {
                            continue;
                        };
                        let key = pair(p.aliases[tri[i]], p.aliases[tri[j]]);
                        if let Some(input) = &req.uv {
                            if input.contains(&uv) && seen.insert(key) {
                                rows.extend([tri[i], tri[j]]);
                            }
                        } else if keys.contains(&key) {
                            uv_ids.insert(uv);
                        }
                    }
                }
            }
            2 => {
                if let Some(input) = &req.uv {
                    for (i, face) in p.faces.iter().enumerate() {
                        if input.contains(face) {
                            rows.push(i);
                        }
                    }
                } else {
                    for &row in &p.selected {
                        uv_ids.insert(*p.faces.get(row)?);
                    }
                }
            }
            _ => return None,
        }
        if !rows.is_empty() {
            result.push(json!({"primitive":p.primitive,"selected":rows}));
        }
    }
    if req.seams {
        pairs.sort_unstable();
        return Some(json!({"pairs":pairs}));
    }
    Some(json!({"ids":uv_ids,"parts":result}))
}

pub(super) fn process(bytes: &[u8]) -> Value {
    serde_json::from_slice(bytes)
        .ok()
        .and_then(translate)
        .unwrap_or_else(|| json!({"error":"UV 与模型拓扑不匹配，请重新载入网格"}))
}
