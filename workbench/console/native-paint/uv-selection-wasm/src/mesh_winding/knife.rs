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

// Split all incident half-edges at the same geometric points. UVs and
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
    let count = req.segments.unwrap_or(1);
    if !(1..=64).contains(&count) {
        return Err("切割次数应为 1 到 64");
    }
    let mut selected = Vec::new();
    for &[a, b] in req.picked.as_chunks::<2>().0 {
        let edge = key(a, b);
        if splits.points.contains_key(&edge) {
            continue;
        }
        let links = edges.get(&edge).ok_or(CHANGED)?;
        if selected.len() + count + 1 > crate::capacity::FACES * 3 {
            return Err("细分后边数超过预算");
        }
        let mut prev = a;
        for j in 1..=count {
            let mid = splits.anchor(edges, links[0].0, (a, b, j as f64 / (count + 1) as f64))?;
            selected.push([prev, mid]);
            prev = mid;
        }
        selected.push([prev, b]);
    }
    for values in splits.points.values_mut() {
        values.sort_by(|a, b| a.0.total_cmp(&b.0));
    }
    let mut chords = BTreeMap::new();
    let endpoints: BTreeSet<_> = req.picked.iter().copied().collect();
    let mut retained = BTreeSet::new();
    for &row in &splits.affected {
        let face = &req.faces[row];
        // If selected edges cover every vertex of the original face, keep
        // the untouched sides selected too, without subdividing those sides.
        if req.subdivision_v2 && face.iter().all(|c| endpoints.contains(&c.0)) {
            for (a, b) in face.iter().zip(face.iter().cycle().skip(1)) {
                let edge = key(a.0, b.0);
                if !splits.points.contains_key(&edge) && retained.insert(edge) {
                    selected.push(edge);
                }
            }
        }
        if !convex(face) {
            continue;
        }
        let chains: Vec<_> = face
            .iter()
            .enumerate()
            .filter_map(|(i, c)| {
                let (a, b) = (c.0, face[(i + 1) % face.len()].0);
                let points = splits.points.get(&key(a, b))?;
                Some(
                    (0..count)
                        .map(|j| points[if a < b { j } else { count - 1 - j }].1)
                        .collect::<Vec<_>>(),
                )
            })
            .collect();
        if req.subdivision_v2 && face.len() == 4 && chains.len() == 3 {
            // Orient the three cut sides left -> top -> right. Route the two
            // corners symmetrically and carry the rest across the face.
            let gap = (0..4)
                .find(|&i| {
                    !splits
                        .points
                        .contains_key(&key(face[i].0, face[(i + 1) % 4].0))
                })
                .ok_or(CHANGED)?;
            let mut rails = chains;
            rails.rotate_left(gap % 3);
            let (left, top, right) = (&rails[0], &rails[1], &rails[2]);
            let mut links = Vec::with_capacity(2 * count);
            for j in 0..count.div_ceil(2) {
                links.push([left[count - 1 - j], top[j]]);
                links.push([top[count - 1 - j], right[j]]);
            }
            for j in 0..=count / 2 {
                links.push([left[j], right[count - 1 - j]]);
            }
            chords.insert(row, links);
        } else if chains.len() == 2 {
            let links = chains[0]
                .iter()
                .zip(chains[1].iter().rev())
                .map(|(&a, &b)| [a, b])
                .collect();
            chords.insert(row, links);
        } else if chains.len() >= 3 && !(chains.len() == face.len() && use_grid(face.len(), count))
        {
            let links = (0..chains.len())
                .map(|i| [chains[i][count - 1], chains[(i + 1) % chains.len()][0]])
                .collect();
            chords.insert(row, links);
        }
    }
    finish(req, splits, chords, selected)
}

// Keep the original one-cut polygon order for stored selection indices.
fn use_grid(sides: usize, cuts: usize) -> bool {
    sides == 4 || (sides == 3 && cuts > 1)
}

fn finish(
    req: &Request,
    mut splits: Splits,
    chords: BTreeMap<usize, Vec<Edge>>,
    mut selected: Vec<Edge>,
) -> Result<Value> {
    let mut weights = Vec::new();
    let mut size = req.faces.len();
    if req.mode != "subdivideEdges" {
        for values in splits.points.values_mut() {
            values.sort_by(|a, b| a.0.total_cmp(&b.0));
        }
    }
    let mut edits = Vec::new();
    let mut fans = Vec::new();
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
        let nside = if req.mode == "subdivideEdges" {
            req.segments.unwrap_or(1) + 1
        } else {
            1
        };
        let mut polygons = if req.mode == "subdivideEdges"
            && use_grid(source.len(), nside - 1)
            && face.len() == source.len() * nside
            && convex(source)
        {
            if size + nside * nside - 1 > crate::capacity::FACES {
                return Err("细分结果超过面数预算");
            }
            grid(
                source,
                &face,
                nside,
                &mut splits.next,
                &mut positions,
                &mut weights,
            )?
        } else {
            vec![face]
        };
        for &[a, b] in chords.get(&row).into_iter().flatten() {
            bisect(&mut polygons, a, b)?;
        }
        if req.subdivision_v2 && polygons.len() == 1 && source.len() >= 3 && convex(source) {
            // A neighbouring face with just one refined side has a chain of
            // exactly collinear points. Ear clipping the rounded positions
            // can emit zero-area ears. Start the fan opposite the chain.
            let border = &polygons[0];
            if let Some(first) = border.iter().position(|p| p.2 > 0.) {
                let side = border[first].1;
                if border.iter().all(|p| p.2 == 0. || p.1 == side) {
                    let pivot = (first + border.len() - 2) % border.len();
                    fans.push((row, pivot));
                }
            }
        }
        size += polygons.len() - 1;
        if size > crate::capacity::FACES {
            return Err("细分结果超过面数预算");
        }
        if req.subdivision_v2 && polygons.len() > 1 {
            // Boundary chains are already selected. Every new interior edge
            // occurs twice with opposite directions. Emit it once, without
            // building another full adjacency map for dense grids.
            for poly in &polygons {
                for (a, b) in poly.iter().zip(poly.iter().cycle().skip(1)) {
                    if a.0 >= req.next_vertex && a.0 < b.0 && a.1 != b.1 {
                        if selected.len() >= crate::capacity::FACES * 3 {
                            return Err("细分后边数超过预算");
                        }
                        selected.push([a.0, b.0]);
                    }
                }
            }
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
    Ok(
        json!({"fans":fans,"edits":edits,"nextVertex":splits.next,"edges":selected,"chains":marks,"weights":weights}),
    )
}

// A fully selected triangle or quad receives a regular grid. Boundary entries
// come from the shared edge chains, interiors refer to local corner weights.
fn grid(
    source: &[super::Corner],
    border: &[PointRef],
    n: usize,
    next: &mut u32,
    positions: &mut HashMap<u32, super::Corner>,
    weights: &mut Vec<Vec<f64>>,
) -> Result<Vec<Vec<PointRef>>> {
    let tri = source.len() == 3;
    let mut rows = Vec::with_capacity(n + 1);
    for y in 0..=n {
        let end = if tri { n - y } else { n };
        let mut row = Vec::with_capacity(end + 1);
        for x in 0..=end {
            let point = if y == 0 {
                border[x]
            } else if x == end {
                border[n + y]
            } else if y == n {
                border[3 * n - x]
            } else if x == 0 {
                border[source.len() * n - y]
            } else {
                let u = x as f64 / n as f64;
                let v = y as f64 / n as f64;
                let w = if tri {
                    vec![1. - u - v, u, v]
                } else {
                    vec![(1. - u) * (1. - v), u * (1. - v), u * v, (1. - u) * v]
                };
                let id = *next;
                *next = next.checked_add(1).ok_or(CHANGED)?;
                let p =
                    std::array::from_fn(|k| source.iter().zip(&w).map(|(c, t)| c.1[k] * t).sum());
                positions.insert(id, (id, p, [0.; 2]));
                weights.push(w);
                (id, source.len() + weights.len() - 1, 0.)
            };
            row.push(point);
        }
        rows.push(row);
    }
    if !tri && n == 2 {
        let center = rows[1][1];
        return Ok((0..4)
            .map(|i| {
                vec![
                    border[2 * i],
                    border[2 * i + 1],
                    center,
                    border[(2 * i + 7) % 8],
                ]
            })
            .collect());
    }
    let mut result = Vec::with_capacity(n * n);
    for pair in rows.windows(2) {
        let (a, b) = (&pair[0], &pair[1]);
        for x in 0..a.len() - 1 {
            if tri {
                result.push(vec![a[x], a[x + 1], b[x]]);
                if x + 1 < b.len() {
                    result.push(vec![a[x + 1], b[x + 1], b[x]]);
                }
            } else {
                result.push(vec![a[x], a[x + 1], b[x + 1], b[x]]);
            }
        }
    }
    Ok(result)
}
