//! Native topology tools. The preview and editable subdivision share the same stencil.
#[path = "mesh_surface_preview.rs"]
mod preview;
#[path = "uv-selection-wasm/src/subdivision.rs"]
mod subdivision;
#[path = "uv-selection-wasm/src/surface_cache.rs"]
mod surface_cache;
use serde::{Deserialize, Serialize};
use std::{
    collections::HashMap,
    io::{self, BufReader, BufWriter, Read, Write},
};

type Point = [f64; 3];
type Face = Vec<(usize, [f64; 2])>;
impl subdivision::Channels for [f64; 2] {
    fn generate(width: usize, value: impl FnMut(usize) -> f64) -> Self {
        debug_assert_eq!(width, 2);
        std::array::from_fn(value)
    }
    fn midpoint(&self, other: &Self) -> Self {
        std::array::from_fn(|d| (self[d] + other[d]) * 0.5)
    }
}
#[derive(Deserialize)]
struct Request {
    points: Vec<Point>,
    faces: Vec<Face>,
    levels: usize,
    #[serde(default)]
    preview: bool,
    #[serde(default)]
    preview_parts: Vec<usize>,
    #[serde(default)]
    crease: Vec<(usize, usize, f64)>,
    #[serde(default)]
    resolution: usize,
    #[serde(default)]
    winding_repair: bool,
    #[serde(default)]
    marked: Vec<(usize, usize, u8)>,
}
#[derive(Default, Serialize)]
struct Surface {
    marked: Vec<(usize, usize, u8)>,
    points: Vec<Point>,
    faces: Vec<Face>,
}

pub fn run() -> Result<(), Box<dyn std::error::Error>> {
    let faces = arachne_paint::capacity::current(2);
    let mut req: Request = serde_json::from_reader(
        BufReader::new(io::stdin().lock()).take((faces as u64 * 400).max(1024 * 1024)),
    )?;
    let n = req.points.len();
    if n < 3
        || n > faces * 4
        || req.faces.is_empty()
        || req.faces.len() > faces
        || req
            .faces
            .iter()
            .any(|f| f.len() < 3 || f.iter().any(|(i, _)| *i >= n))
    {
        return Err("网格输入无效".into());
    }
    // Every input corner produces a quad, then each quad produces four.
    // Partitions remain contiguous because refinement preserves parent order.
    if !req.preview_parts.is_empty() {
        if req.resolution != 0 || !(1..=3).contains(&req.levels) {
            return Err("细分预览参数无效".into());
        }
        let mut rest = req.faces.as_slice();
        for len in &mut req.preview_parts {
            if *len == 0 || *len > rest.len() {
                return Err("细分预览材质范围无效".into());
            }
            let (part, tail) = rest.split_at(*len);
            *len = part.iter().map(Vec::len).sum::<usize>() * 4usize.pow(req.levels as u32 - 1);
            rest = tail;
        }
        if !rest.is_empty() {
            return Err("细分预览材质不完整".into());
        }
    }
    let result = if req.resolution > 0 {
        voxel(&req)?
    } else {
        let mut crease = HashMap::new();
        for (a, b, w) in req.crease {
            if a >= n || b >= n || a == b || !(0.0..=1.0).contains(&w) {
                return Err("折痕无效".into());
            }
            crease.insert((a.min(b), a.max(b)), w);
        }
        if !(1..=3).contains(&req.levels) {
            return Err("细分级别无效".into());
        }
        for _ in 0..req.levels {
            if req.faces.iter().map(Vec::len).sum::<usize>() > faces {
                return Err(format!("细分结果超过本机 {faces} 面预算，请降低细分级别").into());
            }
            let mut marks = HashMap::new();
            for (a, b, flag) in req.marked.drain(..) {
                *marks.entry((a.min(b), a.max(b))).or_insert(0u8) |= flag;
            }
            let mut marked_corners = Vec::new();
            if !marks.is_empty() {
                let mut corner = 0;
                for f in &req.faces {
                    for (i, (a, _)) in f.iter().enumerate() {
                        let b = f[(i + 1) % f.len()].0;
                        if let Some(flag) = marks.remove(&((*a).min(b), (*a).max(b))) {
                            marked_corners.push((corner, *a, b, flag));
                        }
                        corner += 1;
                    }
                }
            }
            req.faces = subdivision::refine_creased(&mut req.points, req.faces, 5, &mut crease);
            for (corner, a, b, flag) in marked_corners {
                let mid = req.faces[corner][1].0;
                req.marked.push((a, mid, flag));
                req.marked.push((mid, b, flag));
            }
        }
        Surface {
            marked: req.marked,
            points: req.points,
            faces: req.faces,
        }
    };
    if (req.preview || !req.preview_parts.is_empty()) && req.resolution == 0 {
        if let Some(bytes) = preview::pack(&result, &req.preview_parts) {
            io::stdout().lock().write_all(&bytes)?;
            return Ok(());
        }
    }
    let mut output = BufWriter::new(io::stdout().lock());
    serde_json::to_writer(&mut output, &result)?;
    output.flush()?;
    Ok(())
}

// Intersect each triangle with parallel scanlines through cell centres. Fill
// alternating spans and emit only exposed faces, sharing grid-corner indices.
fn voxel(req: &Request) -> Result<Surface, &'static str> {
    let n = req.resolution;
    if !(8..=128).contains(&n) {
        return Err("体素分辨率应为 8 到 128".into());
    }
    let mut lo = [f64::INFINITY; 3];
    let mut hi = [f64::NEG_INFINITY; 3];
    for p in &req.points {
        for i in 0..3 {
            lo[i] = lo[i].min(p[i]);
            hi[i] = hi[i].max(p[i]);
        }
    }
    let step = (0..3).map(|i| hi[i] - lo[i]).fold(0., f64::max) / n as f64;
    if !step.is_finite() || step < 1e-12 {
        return Err("模型尺寸无效");
    }
    let scaled: Vec<Point> = req
        .points
        .iter()
        .map(|p| std::array::from_fn(|i| (p[i] - lo[i]) / step))
        .collect();
    let mut cells = vec![0u8; n * n * n];
    let index = |p: [usize; 3]| (p[0] * n + p[1]) * n + p[2];
    let mut budget = if req.winding_repair {
        120_000_000usize
    } else {
        40_000_000usize
    };
    for axis in 0..if req.winding_repair { 3 } else { 1 } {
        let mut lines = vec![Vec::<(f64, i32)>::new(); n * n];

        for f in &req.faces {
            if f.len() != 3 {
                return Err("体素化需要三角面");
            }
            let [a, b, c] = [0, 1, 2].map(|i| {
                let mut p = scaled[f[i].0];
                p.rotate_left(axis);
                p
            });
            let span = |i: usize| {
                (a[i].min(b[i]).min(c[i]).floor() as usize)
                    ..(a[i].max(b[i]).max(c[i]).ceil() as usize).min(n)
            };
            let det = (b[1] - a[1]) * (c[2] - a[2]) - (c[1] - a[1]) * (b[2] - a[2]);
            if det.abs() < 1e-12 {
                continue;
            }
            for y in span(1) {
                for z in span(2) {
                    budget = budget
                        .checked_sub(1)
                        .ok_or("体素化计算量过大，请降低分辨率")?;
                    let dy = y as f64 + 0.50000013 - a[1];
                    let dz = z as f64 + 0.50000037 - a[2];
                    let u = (dy * (c[2] - a[2]) - dz * (c[1] - a[1])) / det;
                    let v = (dz * (b[1] - a[1]) - dy * (b[2] - a[2])) / det;
                    if u >= 0. && v >= 0. && u + v <= 1. {
                        lines[y * n + z].push((
                            a[0] + u * (b[0] - a[0]) + v * (c[0] - a[0]),
                            if det > 0. { 1 } else { -1 },
                        ));
                    }
                }
            }
        }
        for (j, line) in lines.iter_mut().enumerate() {
            line.sort_by(|a, b| a.0.total_cmp(&b.0));
            if !req.winding_repair && line.len() % 2 != 0 {
                return Err("体素重构需要闭合实体");
            }
            // A broken ray cannot vote. Nonzero winding fills overlapping folds
            // without punching parity holes in the overlap.
            if req.winding_repair && line.iter().map(|x| x.1).sum::<i32>() != 0 {
                continue;
            }
            let mut winding = 0;
            for pair in line.windows(2) {
                winding += if req.winding_repair { pair[0].1 } else { 1 };
                if if req.winding_repair {
                    winding == 0
                } else {
                    winding % 2 == 0
                } {
                    continue;
                }
                for x in (pair[0].0.round() as usize)..(pair[1].0.round() as usize).min(n) {
                    let mut p = [x, j / n, j % n];
                    p.rotate_right(axis);
                    cells[index(p)] += 1;
                }
            }
        }
    }
    let cells: Vec<_> = cells
        .into_iter()
        .map(|v| v >= if req.winding_repair { 2 } else { 1 })
        .collect();
    let mut ids = HashMap::new();
    let mut out = Surface::default();
    for (j, &filled) in cells.iter().enumerate() {
        if !filled {
            continue;
        }
        let p = [j / (n * n), (j / n) % n, j % n];
        for axis in 0..3 {
            for side in 0..2 {
                let mut q = p;
                q[axis] = if side == 0 {
                    q[axis].wrapping_sub(1)
                } else {
                    q[axis] + 1
                };
                if q[axis] < n && cells[index(q)] {
                    continue;
                }
                let mut face = Vec::new();
                for [u, v] in [[0, 0], [1, 0], [1, 1], [0, 1]] {
                    let mut a = p;
                    a[axis] += side;
                    a[(axis + 1) % 3] += u;
                    a[(axis + 2) % 3] += v;
                    let id = *ids.entry(a).or_insert_with(|| {
                        out.points
                            .push(std::array::from_fn(|i| lo[i] + step * a[i] as f64));
                        out.points.len() - 1
                    });
                    face.push((id, [u as f64, v as f64]));
                }
                if side == 0 {
                    face.reverse();
                }
                out.faces.push(face);
                if out.faces.len() > 150000 {
                    return Err("体素面数过多，请降低分辨率");
                }
            }
        }
    }
    if out.faces.is_empty() {
        return Err("没有检测到实体，请检查封闭性或提高分辨率");
    }
    // Relax voxel stair steps before packing independent UV charts.
    let mut sums = vec![[0.; 3]; out.points.len()];
    let mut counts = vec![0.; out.points.len()];
    let width = (out.faces.len() as f64).sqrt().ceil();
    for (k, f) in out.faces.iter_mut().enumerate() {
        for i in 0..4 {
            let a = f[i].0;
            let b = f[(i + 1) % 4].0;
            counts[a] += 1.;
            for axis in 0..3 {
                sums[a][axis] += out.points[b][axis];
            }
            for d in 0..2 {
                let tile = if d == 0 {
                    k as f64 % width
                } else {
                    (k as f64 / width).floor()
                };
                f[i].1[d] = (tile + 0.04 + 0.92 * f[i].1[d]) / width;
            }
        }
    }
    for (i, p) in out.points.iter_mut().enumerate() {
        for d in 0..3 {
            p[d] = 0.5 * (p[d] + sums[i][d] / counts[i]);
        }
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn inline_uv_matches_dynamic_channels_through_creases_and_seams() {
        let mut points = vec![[0., 0., 0.], [1., 0., 0.], [1., 1., 0.], [0., 1., 1.]];
        let mut faces: Vec<Face> = vec![
            vec![(0, [0., 0.]), (1, [1., 0.]), (2, [1., 1.])],
            vec![(0, [0.25, 0.]), (2, [0.75, 1.]), (3, [0., 1.])],
        ];
        let dynamic = |faces: &[Face]| {
            faces
                .iter()
                .map(|f| {
                    f.iter()
                        .map(|(id, uv)| (*id, uv.to_vec()))
                        .collect::<Vec<_>>()
                })
                .collect::<Vec<_>>()
        };
        let mut reference = dynamic(&faces);
        let mut positions = points.clone();
        let mut crease = HashMap::from([((0, 2), 0.75)]);
        let mut other = crease.clone();
        for _ in 0..3 {
            faces = subdivision::refine_creased(&mut points, faces, 5, &mut crease);
            reference = subdivision::refine_creased(&mut positions, reference, 5, &mut other);
            assert_eq!(points, positions);
            assert_eq!(dynamic(&faces), reference);
            assert_eq!(crease, other);
        }
    }
}
