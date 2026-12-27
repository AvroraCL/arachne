//! Smart projection, density normalization and padded UV island packing.
//! Output is indexed by triangle corner, so projection may introduce seams.
use super::uv_space::Space;
use serde::Deserialize;
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};

#[path = "uv_correction.rs"]
mod correction;
#[path = "uv_gap.rs"]
mod gap;
#[cfg(target_arch = "wasm32")]
#[path = "uv_atlas_wire.rs"]
pub(super) mod wire;
#[path = "uv_diagnostics.rs"]
pub(crate) mod diagnostics;

type Point = [f64; 3];
type Uv = [f64; 2];
#[derive(Deserialize)]
struct Part {
    positions: Vec<Point>,
    indices: Vec<usize>,
    groups: Option<Vec<usize>>,
    uv: Vec<Uv>,
    islands: Vec<usize>,
    selected: Option<HashSet<usize>>,
    #[serde(default)]
    seams: Vec<[usize; 2]>,
}
#[derive(Deserialize)]
struct Request {
    parts: Vec<Part>,
    angle: Option<f64>,
    margin: u32,
    size: Option<[u32; 2]>,
    tile: Option<u16>,
    rotate: bool,
    #[serde(default)]
    normalize: bool,
    #[serde(default)]
    correct: bool,
    #[serde(default)]
    repair: bool,
    #[serde(default)]
    share: bool,
    #[serde(default)]
    recover: bool,
    #[serde(default)]
    compact: bool,
    #[serde(default)]
    report: bool,
    #[serde(default, rename = "keepSize")]
    keep_size: bool,
}
fn sub(a: Point, b: Point) -> Point {
    [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
}
fn cross([x, y, z]: Point, [a, b, c]: Point) -> Point {
    [y * c - z * b, z * a - x * c, x * b - y * a]
}
fn dot(a: Point, b: Point) -> f64 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}
fn unit(a: Point) -> Point {
    let len = dot(a, a).sqrt();
    if len == 0.0 {
        return [0.; 3];
    }
    a.map(|v| v / len)
}
fn area(a: Uv, b: Uv, c: Uv) -> f64 {
    (b[0] - a[0]) * (c[1] - a[1]) - (c[0] - a[0]) * (b[1] - a[1])
}

// Separating axes of two consistently wound triangles. Touching is allowed.
fn overlap(a: &[Uv], b: &[Uv]) -> bool {
    for (p, q) in [(a, b), (b, a)] {
        for i in 0..3 {
            let x = p[i];
            let y = p[(i + 1) % 3];
            let eps = area(x, y, p[(i + 2) % 3]).abs() * 1e-9;
            if q.iter().all(|&z| area(x, y, z) <= eps) {
                return false;
            }
        }
    }
    true
}

pub(super) struct Chart {
    part: usize,
    faces: Vec<usize>,
    pub(super) min: Uv,
    pub(super) size: Uv,
}
fn chart(part: usize, faces: Vec<usize>, points: &[Uv]) -> Chart {
    let mut min = [f64::INFINITY; 2];
    let mut max = [f64::NEG_INFINITY; 2];
    for &f in &faces {
        for p in &points[3 * f..3 * f + 3] {
            for k in 0..2 {
                min[k] = min[k].min(p[k]);
                max[k] = max[k].max(p[k]);
            }
        }
    }
    Chart {
        part,
        faces,
        min,
        size: [max[0] - min[0], max[1] - min[1]],
    }
}

// For long diagonal parts try aligning the rectangle to edges from the
// projected mesh. Keep the original basis unless the footprint shrinks.
fn orient(c: &mut Chart, points: &mut [Uv]) {
    let corners = || c.faces.iter().flat_map(|&f| 3 * f..3 * f + 3);
    let mut best = c.size[0] * c.size[1];
    let mut basis = None;
    let mut directions = Vec::new();
    for i in corners().step_by((c.faces.len() / 16).max(1)) {
        let [x, y] = points[i];
        let [a, b] = points[if i % 3 == 2 { i - 2 } else { i + 1 }];
        let len = (a - x).hypot(b - y);
        if len == 0. {
            continue;
        }
        let (cos, sin) = ((a - x) / len, (b - y) / len);
        if directions
            .iter()
            .any(|&(u, v): &(f64, f64)| (cos * u + sin * v).abs() > 0.99999)
        {
            continue;
        }
        directions.push((cos, sin));
        let mut min = [f64::INFINITY; 2];
        let mut max = [f64::NEG_INFINITY; 2];
        for j in corners() {
            let [x, y] = points[j];
            for (k, v) in [x * cos + y * sin, y * cos - x * sin]
                .into_iter()
                .enumerate()
            {
                min[k] = min[k].min(v);
                max[k] = max[k].max(v);
            }
        }
        let size = [max[0] - min[0], max[1] - min[1]];
        if size[0] * size[1] < best * 0.99999 {
            best = size[0] * size[1];
            c.min = min;
            c.size = size;
            basis = Some((cos, sin));
        }
    }
    if let Some((cos, sin)) = basis {
        for i in corners() {
            let [x, y] = points[i];
            points[i] = [x * cos + y * sin, y * cos - x * sin];
        }
    }
}

fn project(part: usize, p: &Part, angle: f64, out: &mut [Uv], charts: &mut Vec<Chart>, chart_limit: usize) {
    let count = p.indices.len() / 3;
    let mut aliases = Vec::new();
    if p.groups.is_none() {
        aliases.resize(p.positions.len(), 0);
        crate::model_weld::position_aliases(&p.positions, &mut aliases);
    }
    let id = |i: usize| p.groups.as_ref().map_or_else(|| aliases[i] as usize, |g| g[i]);
    let seams: HashSet<_> = p
        .seams
        .iter()
        .map(|&[a, b]| {
            let (a, b) = (id(a), id(b));
            (a.min(b), a.max(b))
        })
        .collect();
    let mut edges = HashMap::new();
    let mut normals = Vec::new();
    let mut order = Vec::new();
    for (face, t) in p.indices.chunks_exact(3).enumerate() {
        let [a, b, c] = [t[0], t[1], t[2]].map(|i| p.positions[i]);
        let n = cross(sub(b, a), sub(c, a));
        normals.push(unit(n));
        if p.selected
            .as_ref()
            .is_some_and(|ids| !ids.contains(&p.islands[face]))
        {
            continue;
        }
        order.push((face, dot(n, n)));
        for j in 0..3 {
            let (u, v) = (id(t[j]), id(t[(j + 1) % 3]));
            if u != v && !seams.contains(&(u.min(v), u.max(v))) {
                edges
                    .entry((u.min(v), u.max(v)))
                    .or_insert_with(Vec::new)
                    .push((face, u));
            }
        }
    }
    let mut neighbors = vec![Vec::new(); count];
    for edge in edges.values() {
        if let &[(a, u), (b, v)] = edge.as_slice() {
            if u != v {
                neighbors[a].push(b);
                neighbors[b].push(a);
            }
        }
    }
    for row in &mut neighbors {
        row.sort_unstable();
    }
    // Large faces seed each projection. Limit deviation from the seed as
    // well as across edges to prevent a smooth cylinder folding onto itself.
    order.sort_by(|a, b| b.1.total_cmp(&a.1));
    let limit = angle.to_radians().cos();
    let mut taken = vec![false; count];
    let mut tried = vec![usize::MAX; count];
    for (seed, _) in order {
        if taken[seed] {
            continue;
        }
        let n = normals[seed];
        let axis = if n[1].abs() < 0.95 {
            [0., 1., 0.]
        } else {
            [0., 0., 1.]
        };
        let u = unit(cross(axis, n));
        let v = cross(n, u);
        let origin = p.positions[p.indices[seed * 3]];
        let mut faces: Vec<usize> = Vec::new();
        let mut stack = vec![seed];
        while let Some(f) = stack.pop() {
            if taken[f] || tried[f] == seed {
                continue;
            }
            tried[f] = seed;
            if f != seed && dot(normals[f], n) < limit {
                continue;
            }
            let tri = [0, 1, 2].map(|k| {
                let a = sub(p.positions[p.indices[3 * f + k]], origin);
                [dot(a, u), dot(a, v)]
            });
            // Bound quadratic overlap work on large, flat imported panels.
            if faces.len() >= chart_limit { break; }
            if faces.iter().any(|&i| overlap(&tri, &out[3 * i..3 * i + 3])) {
                continue;
            }
            out[3 * f..3 * f + 3].copy_from_slice(&tri);
            taken[f] = true;
            faces.push(f);
            for &other in &neighbors[f] {
                if !taken[other] && dot(normals[f], normals[other]) >= limit {
                    stack.push(other);
                }
            }
        }
        // Projection uses a right-handed basis and positive area for the
        // separating-axis test. glTF stores the vertical axis downwards.
        for &f in &faces {
            for p in &mut out[3 * f..3 * f + 3] {
                p[1] = -p[1];
            }
        }
        charts.push(chart(part, faces, out));
    }
}

#[derive(Clone, Copy)]
pub(super) struct Placement {
    pub(super) x: f64,
    pub(super) y: f64,
    pub(super) turn: bool,
}
// Integer pixel skyline. A single gap is reserved between neighbors and
// on the tile boundary. Try both orientations without reflecting the UVs.
fn place(charts: &[Chart], scale: f64, pad: f64, rotate: bool, size: Uv) -> Option<Vec<Placement>> {
    let mut skyline = vec![(pad, pad)];
    let mut result = Vec::with_capacity(charts.len());
    for c in charts {
        let [width, height] = c.size.map(|v| (v * scale).ceil().max(1.) + pad);
        let mut best = None;
        for turn in [false, true] {
            if turn && (!rotate || width == height) {
                continue;
            }
            let (w, h) = if turn {
                (height, width)
            } else {
                (width, height)
            };
            for (i, &(x, y)) in skyline.iter().enumerate() {
                if x + w > size[0] {
                    break;
                }
                let mut top = y;
                for &(next, base) in &skyline[i + 1..] {
                    if next >= x + w {
                        break;
                    }
                    top = top.max(base);
                }
                if top + h > size[1] {
                    continue;
                }
                let candidate = (top + h, x, turn, i, x + w, top);
                if best.is_none_or(|prev| candidate < prev) {
                    best = Some(candidate);
                }
            }
        }
        let (height, x, turn, i, end, y) = best?;
        let j = skyline.partition_point(|&(a, _)| a < end);
        let tail = skyline[j - 1].1;
        skyline.splice(i..j, [(x, height)]);
        if end < size[0] && skyline.get(i + 1).is_none_or(|s| s.0 > end) {
            skyline.insert(i + 1, (end, tail));
        }
        result.push(Placement { x, y, turn });
    }
    Some(result)
}

struct Layout {
    coords: Vec<Vec<Uv>>,
    count: usize,
    fixed: usize,
    area: f64,
    adjusted: Option<[usize; 2]>,
    report: Vec<[u32; 10]>,
}

// Native import uses the same layout engine without serializing millions of corners.
#[cfg(not(target_arch = "wasm32"))]
#[allow(dead_code)]
pub(crate) fn unwrap_mesh(positions: Vec<Point>, indices: Vec<usize>) -> Result<Vec<Uv>, &'static str> {
    let part = Part {
        uv: vec![[0.; 2]; positions.len()], islands: vec![0; indices.len() / 3],
        groups: Some((0..positions.len()).collect()), positions, indices,
        seams: Vec::new(), selected: None,
    };
    let layout = layout(Request {
        parts: vec![part], angle: Some(55.), margin: 2, size: None, tile: None, rotate: true,
        normalize: false, correct: false, repair: false, share: false, recover: false, compact: false, report: false, keep_size: false,
    }, 1024)?;
    Ok(layout.coords.into_iter().next().unwrap())
}

fn layout(req: Request, chart_limit: usize) -> Result<Layout, &'static str> {
    if !(1..=128).contains(&req.margin) || req.angle.is_some_and(|a| !(1.0..=85.0).contains(&a)) {
        return Err("请检查切分角度和 UV 间距");
    }
    // Legacy atlas jobs and native model import use a square 4K reference.
    let pixels = req.size.unwrap_or([4096, 4096]);
    if !pixels.iter().all(|n| (1..=65536).contains(n)) {
        return Err("贴图尺寸无效");
    }
    let size = pixels.map(f64::from);
    let longest_side = size[0].max(size[1]);
    if size[0].min(size[1]) <= 2. * f64::from(req.margin) {
        return Err("间距大于贴图可用空间，请减小间距");
    }
    // A requested UDIM is a constraint, not a destination. Legacy jobs with
    // no tile still pack into the base square. Work in local coordinates so
    // the same projection, gap search and margin logic handles every tile.
    let origin = match req.tile {
        None => [0., 0.],
        Some(n @ 1001..=1999) => [f64::from((n - 1001) % 10), -f64::from((n - 1001) / 10)],
        _ => return Err("UDIM 编号应在 1001 至 1999 之间"),
    };
    let mut coords = Vec::new();
    let mut charts = Vec::new();
    let mut stationary = Vec::new();
    if req.keep_size && (req.angle.is_some() || req.normalize || (req.correct && !req.share)) {
        return Err("保持原尺寸不可与展开、比例校正或统一密度同时使用");
    }
    for (part, p) in req.parts.iter().enumerate() {
        if p.indices.len() % 3 != 0
            || p.uv.len() != p.positions.len()
            || p.indices.iter().any(|&i| i >= p.uv.len())
            || p.seams.iter().flatten().any(|&i| i >= p.uv.len())
            || p.groups.as_ref().is_some_and(|g| g.len() != p.uv.len())
            || p.islands.len() != p.indices.len() / 3
        {
            return Err("UV 网格索引无效");
        }
        let mut out: Vec<_> = p.indices.iter().map(|&i| p.uv[i]).collect();
        if req.tile.is_some() {
            for (i, tri) in out.chunks_exact_mut(3).enumerate() {
                let moving = p.selected.as_ref().is_none_or(|ids| ids.contains(&p.islands[i]));
                for pt in tri {
                    for k in 0..2 {
                        pt[k] -= origin[k];
                        if moving && !(0.0..=1.0).contains(&pt[k]) {
                            return Err("选中的 UV 岛不完全位于指定的 UDIM 瓦片内");
                        }
                    }
                }
            }
        }
        if req.angle.is_none() || p.selected.is_some() {
            let mut groups = std::collections::BTreeMap::new();
            for (i, &id) in p.islands.iter().enumerate() {
                groups.entry(id).or_insert_with(Vec::new).push(i);
            }
            if p.selected
                .as_ref()
                .is_some_and(|ids| ids.iter().any(|i| !groups.contains_key(i)))
            {
                return Err("选中的 UV 岛已变化，请重新选择");
            }
            for (id, faces) in groups {
                if p.selected.as_ref().is_some_and(|ids| !ids.contains(&id)) {
                    stationary.push(chart(part, faces, &out));
                } else if req.angle.is_none() {
                    // Keep stationary corners bit-exact. Move and rotate the
                    // others in pixel aspect, including proportional scaling
                    // and chart correction on a non-square texture.
                    if size[0] != size[1] {
                        for &face in &faces {
                            for point in &mut out[3 * face..3 * face + 3] {
                                point[0] *= size[0] / longest_side;
                                point[1] *= size[1] / longest_side;
                            }
                        }
                    }
                    charts.push(chart(part, faces, &out));
                }
            }
        }
        if let Some(angle) = req.angle {
            project(part, p, angle, &mut out, &mut charts, chart_limit);
        }
        coords.push(out);
    }
    if charts.is_empty() {
        return Err("请先选择需要排列的 UV 岛");
    }
    if req.repair && (charts.len() != 1 || !req.correct || req.normalize || req.angle.is_some()) {
        return Err("校正整岛需要单独选择一个 UV 岛，不能同时展开或统一密度");
    }
    if req.share && (charts.len() < 2 || stationary.is_empty() || req.normalize || req.angle.is_some()) {
        return Err("局部互让需要选择至少两个岛并保留其他岛，不能同时展开或统一密度");
    }
    if req.recover && !req.share {
        return Err("逐岛利用余量需要开启局部互让");
    }
    let mut adjusted = [0usize; 2];
    if req.correct {
        for c in &mut charts {
            let counts = correction::correct(&req.parts[c.part], c, &mut coords[c.part])?;
            adjusted[0] += counts[0];
            adjusted[1] += counts[1];
        }
    }
    if req.normalize {
        for c in &mut charts {
            let p = &req.parts[c.part];
            let points = &mut coords[c.part];
            let (mut surface, mut paper) = (0., 0.);
            for &i in &c.faces {
                let [a, b, d] = [0, 1, 2].map(|k| p.positions[p.indices[3 * i + k]]);
                let n = cross(sub(b, a), sub(d, a));
                surface += dot(n, n).sqrt();
                let tri = &points[3 * i..3 * i + 3];
                paper += area(tri[0], tri[1], tri[2]).abs();
            }
            if surface <= 1e-20 || paper <= 1e-20 {
                return Err("存在无面积的 UV 岛，请先检查或展开");
            }
            // World triangles and UV triangles have the same factor of 1/2.
            // Uniform chart scale preserves the exact original shape.
            let factor = (surface / paper).sqrt();
            for &i in &c.faces {
                for v in &mut points[3 * i..3 * i + 3] {
                    for k in 0..2 {
                        v[k] = (v[k] - c.min[k]) * factor;
                    }
                }
            }
            c.min = [0.; 2];
            c.size = c.size.map(|v| v * factor);
        }
    }
    if req.rotate && (req.angle.is_some() || req.correct) {
        for c in &mut charts {
            orient(c, &mut coords[c.part]);
        }
    }
    let longest = |c: &Chart| c.size[0].max(c.size[1]);
    charts.sort_by(|a, b| longest(b).total_cmp(&longest(a)));
    let extent = charts.first().map_or(0., longest);
    if !extent.is_finite() || extent <= 0. {
        return Err("UV 没有有效面积，请先自动展开");
    }
    let pad = req.margin as f64;
    let reserved = if stationary.is_empty() {
        None
    } else {
        if charts.len() > 4096 || stationary.len() > 8192 {
            return Err("局部布局过于复杂，请分批选择或改为全部打包");
        }
        Some(Space::reserve(&stationary, pad, size, false).ok_or("空闲区域过碎，请减小间距或改为全部打包")?)
    };
    let (mut lo, mut hi) = (0., longest_side / extent);
    let mut result = None;
    for _ in 0..if req.keep_size { 1 } else { 22 } {
        let scale = if req.keep_size { longest_side } else { (lo + hi) * 0.5 };
        let placed = if let Some(space) = &reserved {
            space.pack(charts.iter(), scale, pad, req.rotate, None)
        } else {
            place(&charts, scale, pad, req.rotate, size)
        };
        if let Some(placed) = placed {
            lo = scale;
            result = Some(placed);
        } else {
            hi = scale;
        }
    }
    // Never discard a successful skyline candidate for a smaller one.
    // Omitted size is the legacy packing convention (including model import).
    if req.compact && req.size.is_some() && reserved.is_none() && !(req.keep_size && result.is_some()) {
        if req.angle.is_none() && !req.normalize && !req.correct {
            if let Some((scale, placed)) = super::uv_space::compact_existing(
                &charts, size, pad, req.keep_size, lo,
            ) {
                lo = scale;
                result = Some(placed);
            }
        }
        if let Some((scale, placed)) = super::uv_space::improve_skyline(
            &charts, size, pad, req.rotate, req.keep_size, lo,
        ) {
            lo = scale;
            result = Some(placed);
        }
    }
    // Reuse the original chart slots in a second pass. The projected or
    // normalized chart origins no longer describe their locations, so only
    // try this on plain packs of existing islands.
    let nearby = req.compact && req.size.is_some() && req.angle.is_none()
        && !req.normalize && !req.correct && charts.len() <= 256 && lo < longest_side;
    if nearby {
        if let Some(reserved) = &reserved {
            let exact = Space::reserve(&stationary, pad, size, true);
            let space = exact.as_ref().unwrap_or(reserved);
            let mut upper = longest_side;
            for i in 0..if req.keep_size { 1 } else { 10 } {
                let scale = if i == 0 { longest_side } else { (lo + upper) * 0.5 };
                // Try the corner of each containing slot first. A second
                // pass may keep interior positions if this crowds a neighbor.
                let placed = [true, false].into_iter().find_map(|tight| {
                    space.pack(charts.iter(), scale, pad, req.rotate, Some((longest_side, tight)))
                });
                if let Some(placed) = placed {
                    lo = scale;
                    result = Some(placed);
                } else {
                    upper = scale;
                }
                if upper <= lo * 1.0001 { break; }
            }
        }
    }
    // Correction preserves chart area. Prefer the existing density over
    // filling empty space. When a bounding box forces a reduction, also try
    // the real gaps between fixed islands and keep the better result.
    let preserve = req.repair || req.share;
    let try_gap = ((preserve || nearby && charts.len() <= 8) && lo < longest_side)
        || (req.keep_size && req.size.is_some() && charts.len() == 1 && result.is_none());
    let mut scales = None;
    let grid = (try_gap && !stationary.is_empty())
        .then(|| gap::Grid::new(&charts, &stationary, &coords, size, pad))
        .flatten();
    if let Some(mut grid) = grid {
        if let Some((scale, placed)) = grid.fit(&charts, req.rotate, lo) {
            if !req.keep_size || scale >= longest_side {
                lo = scale;
                result = Some(placed);
            }
        }
        if req.recover && !req.keep_size && lo < longest_side {
            if let Some(positions) = result.as_mut() {
                scales = Some(grid.recover(&charts, positions, req.rotate, lo));
            }
        }
    }
    if preserve {
        lo = lo.min(longest_side);
    }
    if result.is_none() && req.keep_size {
        return Err("放不下原尺寸，请减小间距或允许缩放");
    }
    if result.is_none() && reserved.is_some() {
        return Err("其余 UV 岛间没有足够空位，请减小间距或改为全部打包");
    }
    // Projection creates new islands. Compare original and final f32
    // corners of the same affected faces rather than counting a transient
    // pre-correction projection or reporting new island IDs as old ones.
    let inspect_projection = req.report && req.angle.is_some();
    if inspect_projection {
        adjusted = [0; 2];
    }
    let mut report = Vec::new();
    let mut coverage = 0.;
    for (index, (c, pos)) in charts
        .iter()
        .zip(result.ok_or("UV 岛过多，请减小间距或增大切分角度")?)
        .enumerate()
    {
        let scale = scales.as_ref().map_or(lo, |s| s[index]);
        for &face in &c.faces {
            let tri = &mut coords[c.part][3 * face..3 * face + 3];
            for pt in tri.iter_mut() {
                let (a, b) = (pt[0] - c.min[0], pt[1] - c.min[1]);
                let (x, y) = if pos.turn { (c.size[1] - b, a) } else { (a, b) };
                *pt = [
                    origin[0] + (pos.x + x * scale) / size[0],
                    origin[1] + (pos.y + y * scale) / size[1],
                ];
            }
            coverage += area(tri[0], tri[1], tri[2]).abs() * 0.5;
        }
        if req.report {
            let row = correction::compare(&req.parts[c.part], c, &coords[c.part], size);
            if inspect_projection {
                adjusted[0] += row[6] as usize;
                adjusted[1] += row[7] as usize;
            } else {
                report.push(row);
            }
        }
    }
    if req.tile.is_some() {
        // Re-read fixed corners from the original data. Subtracting and then
        // adding a distant tile offset can erase subpixel values near zero.
        for chart in &stationary {
            let part = &req.parts[chart.part];
            for &face in &chart.faces {
                for i in 3 * face..3 * face + 3 {
                    coords[chart.part][i] = part.uv[part.indices[i]];
                }
            }
        }
    }
    Ok(Layout { coords, count: charts.len(), fixed: stationary.len(), area: coverage, report,
        adjusted: (req.correct || inspect_projection).then_some(adjusted) })
}

fn atlas(req: Request) -> Result<Value, &'static str> {
    let Layout { coords, count, fixed, area, adjusted, report } = layout(req, usize::MAX)?;
    let mut result = json!({"coords":coords,"count":count,"fixed":fixed,"area":area});
    if let Some(adjusted) = adjusted {
        result["adjusted"] = json!(adjusted);
    }
    if !report.is_empty() {
        result["report"] = json!(report);
    }
    Ok(result)
}
pub(super) fn process(bytes: &[u8]) -> Value {
    serde_json::from_slice(bytes)
        .map_err(|_| "UV 布局数据无效")
        .and_then(atlas)
        .unwrap_or_else(|error| json!({"error":error}))
}
