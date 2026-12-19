//! Insert a shared vertex on each crossed edge, but compute UVs separately
//! for each side. Only rows receiving a cut or a split edge are rewritten.
use super::{dot, normal, Edge, Edges, Request, Result};
use serde_json::{json, Value};
use std::collections::{BTreeMap, BTreeSet, HashMap};

pub(super) type Anchor = (u32, u32, f64);
pub(super) type Segment = (usize, Anchor, Anchor);
type PointRef = (u32, usize, f64);
const CHANGED: &str = "切线与当前网格不一致，请重新选取边";
const SHORT: &str = "切线与现有边重合，请在不同的边上落刀";
const CROSS: &str = "同一面内的切线不能相交，请分次切割";
fn key(a: u32, b: u32) -> Edge {
    [a.min(b), a.max(b)]
}

#[derive(Default)]
struct Splits {
    next: u32,
    points: BTreeMap<Edge, Vec<(f64, u32)>>,
    affected: BTreeSet<usize>,
}
impl Splits {
    fn anchor(&mut self, edges: &Edges, row: usize, (a, b, t): Anchor) -> Result<u32> {
        let edge = key(a, b);
        let links = edges.get(&edge).ok_or(CHANGED)?;
        if !(0.0..=1.0).contains(&t) || !links.iter().any(|&(i, _)| row == i) {
            return Err(CHANGED);
        }
        if t <= 1e-6 {
            return Ok(a);
        }
        if t >= 1.0 - 1e-6 {
            return Ok(b);
        }
        let value = if a < b { t } else { 1. - t };
        let entries = self.points.entry(edge).or_default();
        if let Some(&(_, id)) = entries.iter().find(|(v, _)| (v - value).abs() < 1e-6) {
            return Ok(id);
        }
        let id = self.next;
        self.next = id.checked_add(1).ok_or(CHANGED)?;
        entries.push((value, id));
        self.affected.extend(links.iter().map(|l| l.0));
        Ok(id)
    }
}

fn bisect(polygons: &mut Vec<Vec<PointRef>>, a: u32, b: u32) -> Result<()> {
    let (index, first, last) = polygons
        .iter()
        .enumerate()
        .find_map(|(index, p)| {
            let i = p.iter().position(|c| c.0 == a)?;
            let j = p.iter().position(|c| c.0 == b)?;
            Some((index, i.min(j), i.max(j)))
        })
        .ok_or(CROSS)?;
    let polygon = &mut polygons[index];
    if last <= first + 1 || last - first + 1 == polygon.len() {
        return Err(SHORT);
    }
    let other = polygon[first..=last].to_vec();
    polygon.drain(first + 1..last);
    polygons.push(other);
    Ok(())
}

pub(super) fn plan(req: &Request, edges: &Edges) -> Result<Value> {
    if !(1..=4096).contains(&req.cuts.len())
        || req.faces.len() + req.cuts.len() > crate::capacity::FACES
    {
        return Err("请指定有效切线，切割后不能超过 200 万个面");
    }
    if req.faces.iter().flatten().any(|c| c.0 >= req.next_vertex) {
        return Err(CHANGED);
    }
    let mut splits = Splits {
        next: req.next_vertex,
        ..Default::default()
    };
    let mut chords = BTreeMap::<usize, Vec<Edge>>::new();
    let mut seen = BTreeSet::new();
    let mut selected = Vec::new();
    for &(row, p, q) in &req.cuts {
        let a = splits.anchor(edges, row, p)?;
        let b = splits.anchor(edges, row, q)?;
        if a == b || key(p.0, p.1) == key(q.0, q.1) {
            return Err(SHORT);
        }
        if !seen.insert((row, key(a, b))) {
            continue;
        }
        chords.entry(row).or_default().push([a, b]);
        selected.push([a, b]);
        splits.affected.insert(row);
    }
    finish(req, splits, chords, selected)
}

fn convex(face: &[super::Corner]) -> bool {
    let n = normal(face);
    (0..face.len()).all(|i| {
        let [a, b, c] = [i, i + 1, i + 2].map(|k| face[k % face.len()].1);
        dot(n, super::cross(super::sub(b, a), super::sub(c, b))) > 1e-10 * dot(n, n)
    })
}

// Split every incident half-edge at the same geometric midpoint. UVs and
// custom normals are still interpolated independently on each side.
pub(super) fn subdivide(req: &Request, edges: &Edges) -> Result<Value> {
    if req.picked.is_empty()
        || req.picked.len() % 2 != 0
        || req.faces.iter().flatten().any(|c| c.0 >= req.next_vertex)
    {
        return Err(CHANGED);
    }
    let mut splits = Splits {
        next: req.next_vertex,
        ..Default::default()
    };
    let mut selected = Vec::new();
    for &[a, b] in req.picked.as_chunks::<2>().0 {
        let edge = key(a, b);
        if splits.points.contains_key(&edge) {
            continue;
        }
        let links = edges.get(&edge).ok_or(CHANGED)?;
        let mid = splits.anchor(edges, links[0].0, (a, b, 0.5))?;
        selected.extend([[a, mid], [mid, b]]);
    }
    let mut chords = BTreeMap::new();
    for &row in &splits.affected {
        let face = &req.faces[row];
        // A previous split can leave collinear sides. Joining those
        // midpoints would cut off a zero-area polygon.
        if !convex(face) {
            continue;
        }
        let mids: Vec<_> = face
            .iter()
            .enumerate()
            .filter_map(|(i, c)| {
                splits
                    .points
                    .get(&key(c.0, face[(i + 1) % face.len()].0))
                    .map(|p| p[0].1)
            })
            .collect();
        if mids.len() == 2 {
            chords.insert(row, vec![[mids[0], mids[1]]]);
        } else if mids.len() >= 3 && !(mids.len() == 4 && face.len() == 4) {
            let mut links: Vec<_> = mids.windows(2).map(|w| [w[0], w[1]]).collect();
            links.push([*mids.last().unwrap(), mids[0]]);
            chords.insert(row, links);
        }
    }
    finish(req, splits, chords, selected)
}

fn finish(
    req: &Request,
    mut splits: Splits,
    chords: BTreeMap<usize, Vec<Edge>>,
    selected: Vec<Edge>,
) -> Result<Value> {
    let mut size = req.faces.len();
    for values in splits.points.values_mut() {
        values.sort_by(|a, b| a.0.total_cmp(&b.0));
    }
    let mut edits = Vec::new();
    for &row in &splits.affected {
        let source = &req.faces[row];
        let mut face = Vec::new();
        let mut positions = HashMap::new();
        for (i, c) in source.iter().enumerate() {
            let d = source[(i + 1) % source.len()];
            let [a, b] = [c.0, d.0];
            face.push((a, i, 0.0));
            positions.insert(a, *c);
            if let Some(points) = splits.points.get(&key(a, b)) {
                for j in 0..points.len() {
                    let (fraction, id) = points[if a < b { j } else { points.len() - 1 - j }];
                    let t = if a < b { fraction } else { 1. - fraction };
                    let p = std::array::from_fn(|k| c.1[k] + (d.1[k] - c.1[k]) * t);
                    positions.insert(id, (id, p, [0.; 2]));
                    face.push((id, i, t));
                }
            }
        }
        let n = normal(source);
        let mut polygons = if req.mode == "subdivideEdges"
            && source.len() == 4
            && face.len() == 8
            && convex(source)
        {
            let id = splits.next;
            splits.next = id.checked_add(1).ok_or(CHANGED)?;
            let center = std::array::from_fn(|k| source.iter().map(|c| c.1[k] * 0.25).sum());
            positions.insert(id, (id, center, [0.; 2]));
            // A corner index past the end denotes the face average.
            (0..4)
                .map(|i| {
                    vec![
                        face[2 * i],
                        face[2 * i + 1],
                        (id, 4, 0.),
                        face[(2 * i + 7) % 8],
                    ]
                })
                .collect()
        } else {
            vec![face]
        };
        for &[a, b] in chords.get(&row).into_iter().flatten() {
            bisect(&mut polygons, a, b)?;
        }
        size += polygons.len() - 1;
        if size > crate::capacity::FACES {
            return Err("细分结果超过面数预算");
        }
        for polygon in &polygons {
            let corners: Vec<_> = polygon.iter().map(|(v, _, _)| positions[v]).collect();
            if dot(n, normal(&corners)) <= 1e-12 * dot(n, n) {
                return Err("切割会产生退化面，请调整落刀位置");
            }
        }
        edits.push((row, polygons));
    }
    let marks: Vec<_> = splits
        .points
        .into_iter()
        .map(|([a, b], sequence)| {
            let mut chain = vec![a];
            chain.extend(sequence.into_iter().map(|v| v.1));
            chain.push(b);
            chain
        })
        .collect();
    Ok(json!({"edits":edits,"nextVertex":splits.next,"edges":selected,"chains":marks}))
}
