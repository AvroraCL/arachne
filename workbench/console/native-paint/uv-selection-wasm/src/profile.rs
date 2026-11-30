//! SVG profile meshes. The input contains sampled rings in SVG coordinates.
//! The bevel and crease rules follow the previous Three.js geometry (MIT).

use earcut::Earcut;
use serde::Deserialize;
use std::{collections::HashMap, f64::consts::PI};

type Point = [f64; 2];
type Vector = [f64; 3];
const INVALID: &str = "存在零面积轮廓，请移除空路径或重叠线段";
const INVALID_FORM: &str = "请选择有效的轮廓造型并输入俯仰角";
const INVALID_SIZE: &str = "厚度须大于零，倒角须小于半厚，金属度和粗糙度须在 0 到 1 之间";
const DOME_HOLE: &str = "圆壳需要无孔的闭合实心轮廓";

#[derive(Deserialize)]
struct Part {
    base: f64,
    depth: f64,
    bevel: f64,
    #[serde(default)]
    pitch: f64,
    #[serde(default)]
    form: Form,
    shapes: Vec<Shape>,
    finish: Option<Finish>,
}

#[derive(Deserialize)]
pub(super) struct Finish {
    pub(super) name: String,
    pub(super) color: [f64; 3],
    pub(super) metalness: f64,
    pub(super) roughness: f64,
}

#[derive(Default, Deserialize)]
#[serde(rename_all = "lowercase")]
enum Form {
    #[default]
    Extrude,
    Dome,
}

#[derive(Deserialize)]
struct Shape {
    outline: Vec<Point>,
    holes: Vec<Vec<Point>>,
}

#[derive(Clone, Copy)]
pub(super) struct Vertex {
    pub(super) position: [f32; 3],
    pub(super) normal: [f32; 3],
    pub(super) uv: [f32; 2],
}

impl Vertex {
    fn new(position: Vector, normal: Vector, uv: Point) -> Self {
        Self {
            position: position.map(|n| n as f32),
            normal: normal.map(|n| n as f32),
            uv: uv.map(|n| n as f32),
        }
    }

    fn rotate_x(&mut self, (sin, cos): (f64, f64)) {
        self.position = rotate_x(self.position, sin, cos).map(|n| n as f32);
        self.normal = normalize(rotate_x(self.normal, sin, cos)).map(|n| n as f32);
    }
}

fn rotate_x([x, y, z]: [f32; 3], sin: f64, cos: f64) -> Vector {
    let (y, z) = (f64::from(y), f64::from(z));
    [f64::from(x), y * cos - z * sin, y * sin + z * cos]
}

fn sub<const N: usize>(a: [f64; N], b: [f64; N]) -> [f64; N] {
    std::array::from_fn(|i| a[i] - b[i])
}

fn dot<const N: usize>(a: [f64; N], b: [f64; N]) -> f64 {
    a.into_iter().zip(b).map(|(a, b)| a * b).sum()
}

fn normalize<const N: usize>(v: [f64; N]) -> [f64; N] {
    let length = dot(v, v).sqrt();
    if length > 0.0 {
        v.map(|n| n / length)
    } else {
        v
    }
}

fn area([x, y]: Point, [u, v]: Point) -> f64 {
    x * v - y * u
}

fn signed_area(ring: &[Point]) -> f64 {
    ring.iter()
        .zip(ring.iter().cycle().skip(1))
        .map(|(&a, &b)| area(a, b))
        .sum()
}

fn distance_squared(a: Point, b: Point) -> f64 {
    let d = sub(a, b);
    dot(d, d)
}

fn close_extrude_points(a: Point, b: Point) -> bool {
    let scale = a.into_iter().chain(b).map(f64::abs).fold(0.0, f64::max);
    distance_squared(a, b) <= 1e-20 * scale * scale
}

fn collapse_ring(ring: &mut Vec<Point>, close: impl Fn(Point, Point) -> bool) {
    ring.dedup_by(|b, a| close(*a, *b));
    if ring.len() > 1 && close(ring[0], ring[ring.len() - 1]) {
        // The extruder kept the closing sample when it merged the wrap.
        ring.remove(0);
    }
}

fn bevel_vector(p: Point, before: Point, after: Point) -> Point {
    let prev = sub(p, before);
    let next = sub(after, p);
    let turn = area(prev, next);
    let previous_length = dot(prev, prev).sqrt();
    if turn.abs() <= f64::EPSILON {
        if dot(prev, next) > 0.0 {
            return [-prev[1] / previous_length, prev[0] / previous_length];
        }
        return prev.map(|v| v / (dot(prev, prev) / 2.0).sqrt());
    }
    let next_length = dot(next, next).sqrt();
    let a = [
        before[0] - prev[1] / previous_length,
        before[1] + prev[0] / previous_length,
    ];
    let b = [
        after[0] - next[1] / next_length,
        after[1] + next[0] / next_length,
    ];
    let shift = area(sub(b, a), next) / turn;
    let result = [a[0] + prev[0] * shift - p[0], a[1] + prev[1] * shift - p[1]];
    let square = dot(result, result);
    if square > 2.0 {
        result.map(|n| n / (square / 2.0).sqrt())
    } else {
        result
    }
}

#[derive(Clone, Copy)]
struct Chart {
    cells: [usize; 2],
    position: [usize; 2],
}

impl Chart {
    fn new(index: usize, count: usize) -> Self {
        let columns = (count as f64).sqrt().ceil() as usize;
        Self {
            cells: [columns, count.div_ceil(columns)],
            position: [index % columns, index / columns],
        }
    }

    fn map(self, [u, v]: Point) -> Point {
        [
            (self.position[0] as f64 + u) / self.cells[0] as f64,
            (self.position[1] as f64 + v) / self.cells[1] as f64,
        ]
    }
}

fn face_normal([a, b, c]: [Vector; 3]) -> Vector {
    let [x, y, z] = sub(c, b);
    let [u, v, w] = sub(a, b);
    normalize([y * w - z * v, z * u - x * w, x * v - y * u])
}

fn js_integer(value: f64) -> i32 {
    value.trunc().rem_euclid(4294967296.0) as u64 as i32
}

fn crease_normals(vertices: &mut [Vertex], cap_count: usize, bevel: f64, depths: [f32; 2]) {
    let mut adjacent = HashMap::<[i32; 3], Vec<Vector>>::new();
    let keys = |p: [f32; 3]| p.map(|n| js_integer(f64::from(n) * ((1.0 + 1e-10) * 100.0)));
    let faces: Vec<_> = vertices
        .chunks_exact(3)
        .map(|triangle| {
            let p = std::array::from_fn(|i| triangle[i].position.map(f64::from));
            let n = face_normal(p);
            for vertex in triangle {
                adjacent.entry(keys(vertex.position)).or_default().push(n);
            }
            n
        })
        .collect();
    let threshold = (PI / 5.0).cos();
    for (i, vertex) in vertices.iter_mut().enumerate().skip(cap_count) {
        let z = vertex.position[2];
        let n = if bevel > 0.0 && z == depths[0] {
            [0., 0., -1.]
        } else if bevel > 0.0 && z == depths[1] {
            [0., 0., 1.]
        } else {
            let original = faces[i / 3];
            let mut sum = [0.; 3];
            for &other in &adjacent[&keys(vertex.position)] {
                if dot(original, other) > threshold {
                    for i in 0..3 {
                        sum[i] += other[i];
                    }
                }
            }
            normalize(sum)
        };
        vertex.normal = n.map(|n| n as f32);
    }
}

fn extrude(
    part: &Part,
    mut shape: Shape,
    chart: Chart,
    cutter: &mut Earcut<f64>,
) -> Result<(Vec<Vertex>, Vec<u32>), &'static str> {
    if signed_area(&shape.outline) >= 0.0 {
        shape.outline.reverse();
        for hole in &mut shape.holes {
            if signed_area(hole) < 0.0 {
                hole.reverse();
            }
        }
    }
    let mut rings = vec![shape.outline];
    rings.append(&mut shape.holes);
    for ring in &mut rings {
        collapse_ring(ring, close_extrude_points);
        if ring.len() < 3 {
            return Err(INVALID);
        }
    }
    let mut starts = vec![0_u32];
    for ring in &rings {
        starts.push(starts.last().unwrap() + ring.len() as u32);
    }
    let length = starts[rings.len()] as usize;
    let mut triangles = Vec::<u32>::new();
    cutter.earcut(
        rings.iter().flatten().copied(),
        &starts[1..rings.len()],
        &mut triangles,
    );
    if triangles.is_empty() {
        return Err(INVALID);
    }

    let bevel = part.bevel;
    let middle = part.depth - 2.0 * bevel;
    let mut levels = Vec::with_capacity(8);
    if bevel > 0.0 {
        for i in 0..3 {
            let angle = i as f64 / 3.0 * PI / 2.0;
            levels.push((-bevel * angle.cos(), bevel * angle.sin()));
        }
    }
    levels.extend([(0.0, bevel), (middle, bevel)]);
    if bevel > 0.0 {
        for i in (0..3).rev() {
            let angle = i as f64 / 3.0 * PI / 2.0;
            levels.push((middle + bevel * angle.cos(), bevel * angle.sin()));
        }
    }
    let points: Vec<_> = rings.iter().flatten().copied().collect();
    let mut directions = Vec::new();
    if bevel > 0.0 {
        for ring in &rings {
            let n = ring.len();
            for i in 0..n {
                directions.push(bevel_vector(
                    ring[i],
                    ring[(i + n - 1) % n],
                    ring[(i + 1) % n],
                ));
            }
        }
    }
    let mut positions = Vec::with_capacity(length * levels.len());
    for (z, radius) in levels.iter().copied() {
        for (i, [x, y]) in points.iter().copied().enumerate() {
            let [dx, dy] = directions.get(i).copied().unwrap_or([0.; 2]);
            positions.push([(x + dx * radius) as f32, (y + dy * radius) as f32, z as f32]);
        }
    }
    let (low, high) = bounds(positions.iter().copied());
    let size = (high[0] - low[0]).max(high[1] - low[1]);
    if !size.is_finite() || size <= 0.0 {
        return Err(INVALID);
    }
    let caps = triangles.len() * 2;
    let faces_per_edge = levels.len() - 1;
    let quads = length * faces_per_edge;
    let columns = ((quads * 3) as f64).sqrt().ceil() as usize;
    let rows = quads.div_ceil(columns);
    let mut vertices = Vec::with_capacity(caps + quads * 6);
    for top in [false, true] {
        let [origin, width] = if top { [0.70, 0.285] } else { [0.01, 0.68] };
        let offset = if top { length * faces_per_edge } else { 0 };
        for face in triangles.chunks_exact(3) {
            for corner in 0..3 {
                let i = face[if top { corner } else { 2 - corner }] as usize;
                let p = positions[offset + i].map(f64::from);
                vertices.push(Vertex::new(
                    p,
                    [0., 0., if top { 1. } else { -1. }],
                    chart.map([
                        origin + width * ((p[0] - low[0]) / size),
                        0.01 + width * ((p[1] - low[1]) / size),
                    ]),
                ));
            }
        }
    }
    let mut quad = 0;
    for ring in starts.windows(2) {
        let [start, end] = [ring[0] as usize, ring[1] as usize];
        for j in (start..end).rev() {
            let k = if j == start { end - 1 } else { j - 1 };
            for row in 0..faces_per_edge {
                let a = row * length + j;
                let b = row * length + k;
                let c = b + length;
                let d = a + length;
                for (i, [x, y]) in [a, b, d, b, c, d].into_iter().zip([
                    [0., 0.],
                    [1., 0.],
                    [0., 1.],
                    [1., 0.],
                    [1., 1.],
                    [0., 1.],
                ]) {
                    vertices.push(Vertex::new(
                        positions[i].map(f64::from),
                        [0.; 3],
                        chart.map([
                            ((quad % columns) as f64 + 0.035 + 0.93 * x) / columns as f64,
                            0.71 + 0.28 * ((quad / columns) as f64 + 0.035 + 0.93 * y)
                                / rows as f64,
                        ]),
                    ));
                }
                quad += 1;
            }
        }
    }
    crease_normals(&mut vertices, caps, bevel, [low[2] as f32, high[2] as f32]);
    let rotation = (PI / 2.0).sin_cos();
    for vertex in &mut vertices {
        vertex.rotate_x(rotation);
        vertex.position[1] =
            (f64::from(vertex.position[1]) + (part.base + part.depth - bevel)) as f32;
    }
    let indices = (0..vertices.len() as u32).collect();
    Ok((vertices, indices))
}

fn dome(part: &Part, shape: Shape, chart: Chart) -> Result<(Vec<Vertex>, Vec<u32>), &'static str> {
    let mut ring = shape.outline;
    ring.dedup_by(|b, a| distance_squared(*a, *b) <= 1e-14);
    if ring.len() > 1 && distance_squared(ring[0], ring[ring.len() - 1]) < 1e-14 {
        ring.pop();
    }
    if !shape.holes.is_empty() || ring.len() < 3 {
        return Err(DOME_HOLE);
    }
    if signed_area(&ring) < 0.0 {
        ring.reverse();
    }
    let n = ring.len();
    let center = ring
        .iter()
        .fold([0., 0.], |[a, b], &[x, y]| [a + x, b + y])
        .map(|n0| n0 * (1.0 / n as f64));
    let edges: Vec<_> = (0..n).map(|i| sub(ring[(i + 1) % n], ring[i])).collect();
    if edges
        .iter()
        .copied()
        .zip(&ring)
        .any(|(edge, &p)| area(edge, sub(center, p)) <= 0.0)
    {
        return Err("圆壳轮廓须能从中心连到每条边");
    }
    let mut lengths = vec![0.0];
    for &edge in &edges {
        lengths.push(lengths.last().unwrap() + dot(edge, edge).sqrt());
    }
    let tangents: Vec<_> = (0..n)
        .map(|i| {
            let [x, y] = normalize(edges[i]);
            let [a, b] = normalize(edges[(i + n - 1) % n]);
            normalize([x + a, y + b])
        })
        .collect();

    const BANDS: usize = 24;
    let mut vertices = Vec::with_capacity((BANDS + 1) * (n + 1));
    let mut indices = Vec::with_capacity(n * (BANDS - 1) * 6);
    for j in 0..=BANDS {
        let angle = (j as f64 / BANDS as f64 - 0.5) * PI;
        let (sin, mut cos) = angle.sin_cos();
        if j == 0 || j == BANDS {
            cos = 0.0;
        }
        for (k, &length) in lengths.iter().enumerate() {
            let i = k % n;
            let [x, z] = sub(ring[i], center);
            let [u, v] = tangents[i];
            vertices.push(Vertex::new(
                [
                    center[0] + cos * x,
                    part.base + part.depth * (1.0 + sin) / 2.0,
                    center[1] + cos * z,
                ],
                normalize([
                    part.depth * cos * v / 2.0,
                    sin * (x * v - z * u),
                    -part.depth * cos * u / 2.0,
                ]),
                chart.map([
                    0.01 + 0.98 * length / lengths[n],
                    0.01 + 0.98 * j as f64 / BANDS as f64,
                ]),
            ));
            if j < BANDS && k < n {
                let a = (j * (n + 1) + k) as u32;
                let b = a + n as u32 + 1;
                if j > 0 {
                    indices.extend([a, b, a + 1]);
                }
                if j + 1 < BANDS {
                    indices.extend([a + 1, b, b + 1]);
                }
            }
        }
    }
    Ok((vertices, indices))
}

fn bounds(positions: impl Iterator<Item = [f32; 3]>) -> (Vector, Vector) {
    let mut low = [f64::INFINITY; 3];
    let mut high = [f64::NEG_INFINITY; 3];
    for point in positions {
        for (i, coordinate) in point.map(f64::from).into_iter().enumerate() {
            low[i] = low[i].min(coordinate);
            high[i] = high[i].max(coordinate);
        }
    }
    (low, high)
}

pub(super) struct Mesh {
    pub(super) origin: Vector,
    pub(super) vertices: Vec<Vertex>,
    pub(super) indices: Vec<u32>,
    pub(super) finish: Option<Finish>,
}

impl Mesh {
    pub(super) fn uses_large_indices(&self) -> bool {
        // 0xffff is reserved as the fixed restart index for 16-bit GL draws.
        self.vertices.len() >= 65_536
    }
}

fn mesh(mut part: Part, cutter: &mut Earcut<f64>) -> Result<Mesh, &'static str> {
    if !part.pitch.is_finite() {
        return Err(INVALID_FORM);
    }
    if ![part.base, part.depth, part.bevel]
        .iter()
        .all(|n| n.is_finite())
        || part.depth <= 0.0
        || part.bevel < 0.0
        || (matches!(part.form, Form::Extrude) && part.bevel >= part.depth / 2.0)
    {
        return Err(INVALID_SIZE);
    }
    let count = part.shapes.len();
    let shapes = std::mem::take(&mut part.shapes);
    let mut output = Mesh {
        origin: [0.; 3],
        vertices: Vec::new(),
        indices: Vec::new(),
        finish: part.finish.take(),
    };
    let mut indices = HashMap::<[i32; 8], u32>::new();
    for (index, shape) in shapes.into_iter().enumerate() {
        if shape
            .outline
            .iter()
            .chain(shape.holes.iter().flatten())
            .flatten()
            .any(|&n| !(n as f32).is_finite())
        {
            return Err(INVALID);
        }
        let chart = Chart::new(index, count);
        let (vertices, order) = match part.form {
            Form::Dome => dome(&part, shape, chart)?,
            Form::Extrude => extrude(&part, shape, chart, cutter)?,
        };
        for i in order {
            let vertex = vertices[i as usize];
            let mut key = [0; 8];
            for (i, value) in vertex
                .position
                .into_iter()
                .chain(vertex.normal)
                .chain(vertex.uv)
                .enumerate()
            {
                if !value.is_finite() {
                    return Err(INVALID);
                }
                key[i] = js_integer(f64::from(value) * 10000.0 + 0.5);
            }
            let index = indices.entry(key).or_insert_with(|| {
                let i = output.vertices.len() as u32;
                output.vertices.push(vertex);
                i
            });
            output.indices.push(*index);
        }
    }
    let (low, high) = bounds(output.vertices.iter().map(|v| v.position));
    output.origin = std::array::from_fn(|i| (low[i] + high[i]) / 2.0);
    let rotation = (part.pitch * PI / 180.0).sin_cos();
    for vertex in &mut output.vertices {
        vertex.position = sub(vertex.position.map(f64::from), output.origin).map(|v| v as f32);
        if part.pitch != 0.0 {
            vertex.rotate_x(rotation);
        }
    }
    Ok(output)
}

fn append_u32(out: &mut Vec<u8>, n: u32) {
    out.extend(n.to_le_bytes());
}

pub(super) fn scene(input: &[u8]) -> Result<Vec<Mesh>, &'static str> {
    let parts: Vec<Part> = serde_json::from_slice(input).map_err(|_| INVALID)?;
    if parts.is_empty() || parts.iter().any(|p| p.shapes.is_empty()) {
        return Err(INVALID);
    }
    let mut cutter = Earcut::new();
    let mut meshes: Vec<_> = parts
        .into_iter()
        .map(|p| mesh(p, &mut cutter))
        .collect::<Result<_, _>>()?;
    let (mut low, mut high) = ([f64::INFINITY; 3], [f64::NEG_INFINITY; 3]);
    for mesh in &meshes {
        let (a, b) = bounds(mesh.vertices.iter().map(|v| v.position));
        for i in 0..3 {
            low[i] = low[i].min(a[i] + mesh.origin[i]);
            high[i] = high[i].max(b[i] + mesh.origin[i]);
        }
    }
    let length = sub(high, low).into_iter().fold(0.0, f64::max);
    if !length.is_finite() || length <= 0.0 {
        return Err(INVALID);
    }
    let center = std::array::from_fn(|i| (low[i] + high[i]) / 2.0);
    let scale = 4.0 / length;
    for mesh in &mut meshes {
        mesh.origin = sub(mesh.origin, center).map(|n| n * scale);
        for vertex in &mut mesh.vertices {
            vertex.position = vertex.position.map(|n| (f64::from(n) * scale) as f32);
        }
    }
    Ok(meshes)
}

pub(super) fn generate(input: &[u8]) -> Result<Vec<u8>, &'static str> {
    let meshes = scene(input)?;
    // Each chunk starts with vertex/index counts and its local origin, then
    // planar float attributes and the index array. Keep every chunk word aligned.
    let mut bytes = Vec::new();
    append_u32(&mut bytes, meshes.len() as u32);
    for mesh in meshes {
        let count = mesh.vertices.len();
        append_u32(&mut bytes, count as u32);
        append_u32(&mut bytes, mesh.indices.len() as u32);
        for n in mesh.origin {
            bytes.extend(n.to_le_bytes());
        }
        let positions = mesh.vertices.iter().flat_map(|v| v.position);
        let normals = mesh.vertices.iter().flat_map(|v| v.normal);
        let uvs = mesh.vertices.iter().flat_map(|v| v.uv);
        for n in positions.chain(normals).chain(uvs) {
            bytes.extend(n.to_le_bytes());
        }
        if mesh.uses_large_indices() {
            for i in mesh.indices {
                append_u32(&mut bytes, i);
            }
        } else {
            for i in mesh.indices {
                bytes.extend((i as u16).to_le_bytes());
            }
            bytes.resize(bytes.len().next_multiple_of(4), 0);
        }
    }
    Ok(bytes)
}
