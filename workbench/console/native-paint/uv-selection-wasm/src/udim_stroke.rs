//! Project a screen-space brush through visible triangles, including triangles
//! that straddle UDIM edges. No line is ever drawn between unrelated UV islands.
use serde::Deserialize;
use std::collections::BTreeMap;

#[derive(Deserialize)]
struct Request {
    width: usize,
    height: usize,
    size: usize,
    #[serde(default, rename = "tileSizes")]
    tile_sizes: Vec<(u16, usize)>,
    #[serde(default)]
    offset: Option<Point>,
    #[serde(default)]
    smear: Option<f64>,
    #[serde(default)]
    stamp: bool,
    #[serde(default)]
    opacity: Option<u8>,
}

const BIN: usize = 8;
const INVALID: &str = "三维笔触数据无效";
const LARGE: &str = "笔触范围过大，请分几笔绘制";
type Vertex = [f64; 6]; // screen x*w, y*w relative to brush, clip z, w, glTF u, v
type Point = [f64; 2];

fn distance(p: Vertex, edge: usize, r: &Request) -> f64 {
    match edge {
        0 => p[3] + p[2],
        1 => p[3] - p[2],
        2 => p[0],
        3 => p[3] * r.width as f64 - p[0],
        4 => p[1],
        _ => p[3] * r.height as f64 - p[1],
    }
}

// Clip before division. A small stroke on a large face visits only its local texels.
fn clip(poly: &mut Vec<Vertex>, scratch: &mut Vec<Vertex>, r: &Request) {
    for edge in 0..6 {
        let Some(mut a) = poly.last().copied() else {
            break;
        };
        let mut da = distance(a, edge, r);
        scratch.clear();
        for &b in poly.iter() {
            let db = distance(b, edge, r);
            if (da < 0.) != (db < 0.) {
                let t = da / (da - db);
                scratch.push(std::array::from_fn(|k| a[k] + (b[k] - a[k]) * t));
            }
            if db >= 0. {
                scratch.push(b);
            }
            a = b;
            da = db;
        }
        std::mem::swap(poly, scratch);
    }
}

#[derive(Clone, Copy)]
struct Basis {
    origin: Point,
    b: Point,
    c: Point,
}
fn cross(a: Point, b: Point) -> f64 {
    a[0] * b[1] - a[1] * b[0]
}
fn sub(a: Point, b: Point) -> Point {
    [a[0] - b[0], a[1] - b[1]]
}

impl Basis {
    fn new([a, b, c]: [Point; 3]) -> Option<Self> {
        let (b, c) = (sub(b, a), sub(c, a));
        let d = cross(b, c);
        if d.abs() < 1e-12 {
            return None;
        }
        Some(Self {
            origin: a,
            b: b.map(|v| v / d),
            c: c.map(|v| v / d),
        })
    }
    fn weights(&self, p: Point) -> Option<[f64; 3]> {
        let delta = sub(p, self.origin);
        let b = cross(delta, self.c);
        let c = cross(self.b, delta);
        let a = 1. - b - c;
        (a.min(b).min(c) >= -1e-8).then_some([a, b, c])
    }
}

struct Face {
    vertices: [Vertex; 3],
    screen: Basis,
    depth: [f64; 3],
    target: bool,
}

fn bounds(points: [Point; 3], k: usize) -> (i32, i32) {
    let values = points.map(|p| p[k]);
    let low = values.into_iter().fold(f64::INFINITY, f64::min);
    let high = values.into_iter().fold(f64::NEG_INFINITY, f64::max);
    (low.floor() as i32, high.ceil() as i32)
}

fn mix(w: [f64; 3], v: [f64; 3]) -> f64 {
    w[0] * v[0] + w[1] * v[1] + w[2] * v[2]
}

fn valid_size(size: usize) -> bool {
    matches!(size, 512 | 1024 | 2048 | 4096 | 8192)
}

// Intersect the clipped UV bounds with the UDIM grid before choosing a
// resolution. Only a face crossing a tile boundary needs multiple spans.
// Keep the same global texel centers as in a uniform-resolution projection.
struct Span {
    tile: u16,
    side: i32,
    xs: std::ops::Range<i32>,
    ys: std::ops::Range<i32>,
}

fn spans(uv: [Point; 3], sizes: &[usize; 999]) -> impl Iterator<Item = Span> + '_ {
    let (left, right) = bounds(uv, 0);
    let (top, bottom) = bounds(uv, 1);
    (top.max(-99)..bottom.min(1)).flat_map(move |row| {
        (left.max(0)..right.min(10)).filter_map(move |col| {
            let index = (col - 10 * row) as usize;
            let side = *sizes.get(index)? as i32;
            let scaled = uv.map(|p| p.map(|v| v * f64::from(side)));
            let (x0, x1) = bounds(scaled, 0);
            let (y0, y1) = bounds(scaled, 1);
            Some(Span {
                tile: 1001 + index as u16,
                side,
                xs: x0.max(col * side)..x1.min((col + 1) * side),
                ys: y0.max(row * side)..y1.min((row + 1) * side),
            })
        })
    })
}

pub fn project(header: &[u8], triangles: &[u8], mask: &[u8]) -> Result<Vec<u8>, &'static str> {
    let r: Request = serde_json::from_slice(header).map_err(|_| INVALID)?;
    let opacity = r.opacity.unwrap_or(100);
    if !(1..=100).contains(&opacity) {
        return Err(INVALID);
    }
    let Request {
        width,
        height,
        size,
        ..
    } = r;
    if !(1..=8192).contains(&width)
        || !(1..=8192).contains(&height)
        || !valid_size(size)
        || r.tile_sizes.len() > 100
        || width * height * 4 != mask.len()
        || triangles.len() % (19 * 4) != 0
    {
        return Err(INVALID);
    }
    if r.smear.is_some_and(|d| !(0.0..=512.).contains(&d)) {
        return Err(INVALID);
    }
    let mut sizes = [0usize; 999];
    for &(tile, side) in &r.tile_sizes {
        if !(1001..=1999).contains(&tile) || !valid_size(side) {
            return Err(INVALID);
        }
        let entry = &mut sizes[usize::from(tile - 1001)];
        if *entry != 0 {
            return Err(INVALID);
        }
        *entry = side;
    }
    for side in &mut sizes {
        if *side == 0 {
            *side = size;
        }
    }
    let stride = width.div_ceil(BIN);
    let mut bins = vec![Vec::<usize>::new(); stride * height.div_ceil(BIN)];
    let mut faces = Vec::new();
    let (mut poly, mut scratch) = (Vec::with_capacity(10), Vec::with_capacity(10));
    let mut references = 0;
    for bytes in triangles.chunks_exact(19 * 4) {
        let mut values = bytes
            .chunks_exact(4)
            .map(|v| f32::from_le_bytes(v.try_into().unwrap()) as f64);
        let target = values.next().unwrap() != 0.;
        poly.clear();
        for _ in 0..3 {
            poly.push(std::array::from_fn(|_| values.next().unwrap()));
        }
        if !poly.iter().flatten().all(|x| x.is_finite()) {
            return Err(INVALID);
        }
        clip(&mut poly, &mut scratch, &r);
        for i in 2..poly.len() {
            let vertices = [poly[0], poly[i - 1], poly[i]];
            if vertices.iter().any(|p| p[3] <= 0.) {
                continue;
            }
            let xy = vertices.map(|p| [p[0] / p[3], p[1] / p[3]]);
            let Some(screen) = Basis::new(xy) else {
                continue;
            };
            let (x0, x1) = bounds(xy, 0);
            let (y0, y1) = bounds(xy, 1);
            for y in y0.max(0) as usize / BIN..(y1 as usize).min(height).div_ceil(BIN) {
                for x in x0.max(0) as usize / BIN..(x1 as usize).min(width).div_ceil(BIN) {
                    references += 1;
                    if references > 4_000_000 {
                        return Err(LARGE);
                    }
                    bins[y * stride + x].push(faces.len());
                }
            }
            faces.push(Face {
                vertices,
                screen,
                depth: vertices.map(|p| p[2] / p[3]),
                target,
            });
        }
    }
    // Pick the nearest surface first, including occluders. Screen-space
    // barycentrics require division by clip W before interpolating UVs.
    let source = |p: Point| -> Option<[u16; 3]> {
        if !(0.0..width as f64).contains(&p[0]) || !(0.0..height as f64).contains(&p[1]) {
            return None;
        }
        let bin = &bins[(p[1] as usize / BIN) * stride + p[0] as usize / BIN];
        let (_, f, w) = bin
            .iter()
            .filter_map(|&i| {
                let f = &faces[i];
                let w = f.screen.weights(p)?;
                Some((mix(w, f.depth), f, w))
            })
            .min_by(|a, b| a.0.total_cmp(&b.0))?;
        if !f.target {
            return None;
        }
        let w: [f64; 3] = std::array::from_fn(|i| w[i] / f.vertices[i][3]);
        let sum = w.iter().sum::<f64>();
        let uv = |k| mix(w, f.vertices.map(|v| v[k])) / sum;
        let (u, v) = (uv(4), uv(5));
        let col = u.floor();
        let row = (1. - v).floor();
        if !(0.0..10.).contains(&col) || row < 0. || row * 10. + col > 998. {
            return None;
        }
        Some([
            (1001. + row * 10. + col) as u16,
            ((u - col) * 65536.) as u16,
            ((v + row) * 65536.) as u16,
        ])
    };
    // Store horizontal runs instead of allocating a full image for every tile.
    let mut tiles = BTreeMap::<u16, Vec<u8>>::new();
    let mut work = 0u64;
    let mut runs = 0;
    for (index, face) in faces.iter().enumerate().filter(|(_, f)| f.target) {
        let v = face.vertices;
        let coordinates = v.map(|p| [p[4], p[5]]);
        for Span { tile, side, xs, ys } in spans(coordinates, &sizes) {
            let uv = coordinates.map(|p| p.map(|v| v * f64::from(side)));
            let Some(basis) = Basis::new(uv) else {
                continue;
            };
            work += xs.len() as u64 * ys.len() as u64;
            if work > 260_000_000 {
                return Err(LARGE);
            }
            let coverage = |x: i32, y: i32| -> Option<(u8, Option<[u16; 3]>)> {
                let w = basis.weights([x as f64 + 0.5, y as f64 + 0.5])?;
                let project = |k: usize| mix(w, [v[0][k], v[1][k], v[2][k]]);
                let inv = 1. / project(3);
                let p = [project(0) * inv, project(1) * inv];
                let (sx, sy) = (p[0] as usize, p[1] as usize);
                if sx >= width || sy >= height {
                    return None;
                }
                let alpha = mask[4 * (sy * width + sx) + 3];
                // Opacity caps the entire stroke, not each event. Stamps
                // retain channel-specific alpha until their individual blit.
                let alpha = if opacity == 100 || r.stamp { alpha } else {
                    ((u16::from(alpha) * u16::from(opacity) + 50) / 100) as u8
                };
                if alpha == 0 {
                    return None;
                }
                let z = project(2) * inv;
                // Exact subpixel depth, even at creases and UV seams. All materials occlude.
                for &other in &bins[(sy / BIN) * stride + sx / BIN] {
                    if index == other {
                        continue;
                    }
                    let candidate = &faces[other];
                    if let Some(weights) = candidate.screen.weights(p) {
                        if mix(weights, candidate.depth) < z - 1e-8 {
                            return None;
                        }
                    }
                }
                let sample = if r.stamp {
                    // Lossless screen sample shared across all brush output channels.
                    Some([sx as u16, sy as u16, 0])
                } else if let Some([dx, dy]) = r.offset {
                    Some(source([p[0] + dx, p[1] + dy])?)
                } else if let Some(d) = r.smear {
                    let at = 4 * (sy * width + sx);
                    let shift = |i: usize| (mask[at + i] as f64 - 128.) * d / 127.;
                    Some(source([p[0] + shift(0), p[1] + shift(1)])?)
                } else {
                    None
                };
                Some((alpha, sample))
            };
            for y in ys {
                let mut last = None;
                for x in xs.clone() {
                    let Some((alpha, sample)) = coverage(x, y) else {
                        last = None;
                        continue;
                    };
                    let data = tiles.entry(tile).or_default();
                    let end = (x % side + 1) as u16;
                    if let Some(coords) = sample {
                        runs += 1;
                        if runs > 4_000_000 {
                            return Err(LARGE);
                        }
                        for value in [y.rem_euclid(side) as u16, (x % side) as u16]
                            .into_iter()
                            .chain(coords)
                        {
                            data.extend(value.to_le_bytes());
                        }
                        data.push(alpha);
                    } else if last == Some(alpha) {
                        let n = data.len();
                        data[n - 3..n - 1].copy_from_slice(&end.to_le_bytes());
                    } else {
                        runs += 1;
                        if runs > 2_000_000 {
                            return Err(LARGE);
                        }
                        for value in [y.rem_euclid(side) as u16, (x % side) as u16, end] {
                            data.extend(value.to_le_bytes());
                        }
                        data.push(alpha);
                        last = Some(alpha);
                    }
                }
            }
            if tiles.len() > 100 {
                return Err("一个纹理集最多 100 个瓦片，请缩小绘制范围");
            }
        }
    }
    let mut bytes = vec![0];
    for (tile, data) in tiles {
        bytes.extend(tile.to_le_bytes());
        bytes.extend((data.len() as u32).to_le_bytes());
        bytes.extend(data);
    }
    Ok(bytes)
}
