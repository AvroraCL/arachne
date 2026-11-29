//! Bake high-mesh shading into the registered low-mesh UV atlas.

use crate::mesh_vectors::{cross, difference, dot, unit, Point, Triangle};
use std::ffi::c_void;
use std::mem::MaybeUninit;
use std::ops::{Mul, Sub};
use std::slice::{from_raw_parts, from_raw_parts_mut};

type Shading = [[f32; 3]; 3];
type Authored = [[f32; 4]; 3];

fn sign(value: f64) -> f64 {
    if value == 0.0 { 0.0 } else { value.signum() }
}

struct Interpolation {
    base: Point,
    du: Point,
    dv: Point,
}

impl Interpolation {
    fn from_corners<T: Copy + Into<f64> + Sub<Output = T>, const N: usize>([a, b, c]: [[T; N]; 3]) -> Self {
        let base = std::array::from_fn(|i| a[i].into());
        let du = std::array::from_fn(|i| (b[i] - a[i]).into());
        let dv = std::array::from_fn(|i| (c[i] - a[i]).into());
        Self { base, du, dv }
    }

    fn sample(&self, u: f64, v: f64) -> Point {
        std::array::from_fn(|i| self.base[i] + u * self.du[i] + v * self.dv[i])
    }
}

struct Ray {
    origin: Point,
    direction: Point,
    inverse: Point,
    best: f64,
    detail: Option<Point>,
    face: Option<usize>,
}

impl Ray {
    fn reaches(&self, [low, high]: [Point; 2]) -> bool {
        let (mut entry, mut exit) = (0.0_f64, self.best);
        for axis in 0..3 {
            let origin = self.origin[axis];
            if self.direction[axis] == 0.0 {
                if origin < low[axis] || origin > high[axis] {
                    return false;
                }
            } else {
                let a = (low[axis] - origin) * self.inverse[axis];
                let b = (high[axis] - origin) * self.inverse[axis];
                entry = entry.max(a.min(b));
                exit = exit.min(a.max(b));
            }
        }
        entry <= exit
    }

    fn sample(&mut self, face: usize, [origin, e1, e2]: Triangle, [n0, n1, n2]: Shading) {
        let h = cross(self.direction, e2);
        let det = dot(h, e1);
        if det == 0.0 {
            return;
        }
        let reciprocal = det.recip();
        let delta = difference(self.origin, origin);
        let u = dot(delta, h) * reciprocal;
        let q = cross(delta, e1);
        let v = dot(q, self.direction) * reciprocal;
        let t = dot(q, e2) * reciprocal;
        let closer = t < self.best || (t == self.best && self.face.is_none_or(|current| face > current));
        if u >= -1e-8 && v >= -1e-8 && u + v <= 1.0 + 1e-8 && t >= 0.0 && closer {
            // The authored corner normal differences are calculated at source f32 precision.
            let normal = std::array::from_fn(|i| {
                f64::from(n0[i]) + u * f64::from(n1[i] - n0[i]) + v * f64::from(n2[i] - n0[i])
            });
            if dot(normal, self.direction) < 0.0 {
                self.best = t;
                self.face = Some(face);
                self.detail = Some(normal);
            }
        }
    }
}

struct Node {
    bounds: [Point; 2],
    escape: usize,
    start: usize,
    end: usize,
}

pub struct HighIndex {
    nodes: Vec<Node>,
    faces: Vec<usize>,
}

fn triangle_bounds([a, b, c]: Triangle) -> [Point; 2] {
    [
        std::array::from_fn(|axis| a[axis].min(b[axis]).min(c[axis])),
        std::array::from_fn(|axis| a[axis].max(b[axis]).max(c[axis])),
    ]
}

fn include([low, high]: &mut [Point; 2], [a, b]: [Point; 2]) {
    for axis in 0..3 {
        low[axis] = low[axis].min(a[axis]);
        high[axis] = high[axis].max(b[axis]);
    }
}

impl HighIndex {
    fn from_triangles(triangles: &mut [Triangle]) -> Option<Self> {
        if triangles.is_empty() {
            return None;
        }
        let mut bounds = Vec::with_capacity(triangles.len());
        let mut centers = Vec::with_capacity(triangles.len());
        for triangle in triangles.iter_mut() {
            if !triangle.iter().flatten().all(|value| value.is_finite()) {
                return None;
            }
            let [low, high] = triangle_bounds(*triangle);
            bounds.push([low, high]);
            centers.push(std::array::from_fn(|axis| (low[axis] + high[axis]) * 0.5));
            triangle[1] = difference(triangle[1], triangle[0]);
            triangle[2] = difference(triangle[2], triangle[0]);
        }
        let mut index = Self {
            nodes: Vec::new(),
            faces: (0..triangles.len()).collect(),
        };
        Self::partition(&mut index.nodes, &mut index.faces, 0, &bounds, &centers);
        Some(index)
    }

    fn partition(
        nodes: &mut Vec<Node>,
        faces: &mut [usize],
        offset: usize,
        bounds: &[[Point; 2]],
        centers: &[Point],
    ) {
        let first = faces[0];
        let mut limits = bounds[first];
        let mut center_limits = [centers[first]; 2];
        for &face in &faces[1..] {
            include(&mut limits, bounds[face]);
            include(&mut center_limits, [centers[face]; 2]);
        }
        let node = nodes.len();
        nodes.push(Node { bounds: limits, escape: node + 1, start: offset, end: offset });
        if faces.len() <= 8 {
            nodes[node].end += faces.len();
            return;
        }
        let spread = difference(center_limits[1], center_limits[0]);
        let mut axis = 0;
        for candidate in 1..3 {
            if spread[candidate] > spread[axis] {
                axis = candidate;
            }
        }
        let half = faces.len() / 2;
        faces.select_nth_unstable_by(half, |&a, &b| {
            centers[a][axis].total_cmp(&centers[b][axis]).then_with(|| a.cmp(&b))
        });
        let (left, right) = faces.split_at_mut(half);
        Self::partition(nodes, right, offset + half, bounds, centers);
        Self::partition(nodes, left, offset, bounds, centers);
        nodes[node].escape = nodes.len();
    }
}

struct Surface<'a> {
    nodes: &'a [Node],
    faces: &'a [usize],
    triangles: &'a [Triangle],
    shading: &'a [Shading],
}

impl Surface<'_> {
    fn project(&self, origin: Point, direction: Point, distance: f64) -> Option<Point> {
        let mut ray = Ray { origin, direction, inverse: direction.map(f64::recip),
                            best: distance, detail: None, face: None };
        let mut index = 0;
        while let Some(node) = self.nodes.get(index) {
            if !ray.reaches(node.bounds) {
                index = node.escape;
                continue;
            }
            // Equal-distance hits use original face order, independent of
            // median partition and the order in which Ray reaches a leaf.
            for &face in &self.faces[node.start..node.end] {
                ray.sample(face, self.triangles[face], self.shading[face]);
            }
            index += 1;
        }
        ray.detail.map(unit)
    }
}

/// Builds the spatial index and changes triangle corners into relative edges.
///
/// # Safety
/// Triangles is an aligned writable buffer of initialized triples. Keep the
/// same buffer order when passing the returned index to the atlas baker.
#[no_mangle]
pub unsafe extern "C" fn arachne_prepare_normal_high_v1(
    triangles: *mut Triangle,
    count: usize,
) -> *mut HighIndex {
    let triangles = unsafe { from_raw_parts_mut(triangles, count) };
    HighIndex::from_triangles(triangles)
        .map_or(std::ptr::null_mut(), |index| Box::into_raw(Box::new(index)))
}

/// # Safety
/// Pass a live index returned by arachne_prepare_normal_high_v1 exactly once.
#[no_mangle]
pub unsafe extern "C" fn arachne_release_normal_high_v1(index: *mut HighIndex) {
    drop(unsafe { Box::from_raw(index) });
}

#[repr(C)]
pub struct FloatArray {
    data: *const c_void,
    wide: bool,
}

enum Floats<'a, F, D> {
    Narrow(&'a [F]),
    Wide(&'a [D]),
}

impl FloatArray {
    // The caller supplies aligned storage of the declared layout and length.
    unsafe fn borrow<F, D>(&self, count: usize) -> Floats<'_, F, D> {
        if self.wide {
            Floats::Wide(unsafe { from_raw_parts(self.data.cast(), count) })
        } else {
            Floats::Narrow(unsafe { from_raw_parts(self.data.cast(), count) })
        }
    }
}

#[repr(C)]
pub struct HighMesh {
    triangles: *const Triangle,
    shading: *const Shading,
    face_count: usize,
    index: *const HighIndex,
}

impl HighMesh {
    unsafe fn surface(&self) -> Surface<'_> {
        unsafe {
            let index = &*self.index;
            Surface {
                nodes: &index.nodes,
                faces: &index.faces,
                triangles: from_raw_parts(self.triangles, self.face_count),
                shading: from_raw_parts(self.shading, self.face_count),
            }
        }
    }
}

#[repr(C)]
pub struct LowMesh {
    triangles: *const Shading,
    shading: FloatArray,
    uv: FloatArray,
    tangents: *const Authored,
    face_count: usize,
}

#[repr(C)]
pub struct Atlas {
    ids: *const i32,
    valid_count: usize,
    owners: *const i32,
    positions: FloatArray,
    width: usize,
    height: usize,
    pixels: *mut MaybeUninit<[u8; 3]>,
}

enum Tangent {
    Uv { tangent: Point, bitangent: Point },
    Authored { tangent: Interpolation, handedness: f64 },
}

struct LowFace {
    origin: Point,
    e1: Point,
    e2: Point,
    plane: Point,
    area: f64,
    shading: Interpolation,
    tangent: Tangent,
}

impl LowFace {
    fn new(points: Shading, shading: Interpolation, uv: ([f64; 2], [f64; 2], f64), authored: Authored) -> Self {
        let [origin, b, c] = points.map(|point| point.map(f64::from));
        let e1 = difference(b, origin);
        let e2 = difference(c, origin);
        let plane = cross(e1, e2);
        let area = dot(plane, plane);
        let handedness = f64::from(authored[0][3]);
        let tangent = if handedness != 0.0 {
            Tangent::Authored { tangent: Interpolation::from_corners(authored), handedness }
        } else {
            // GLB UVs use top-down V. The atlas stores bottom-up V.
            let ([du1, dv1], [du2, dv2], direction) = uv;
            let axis = |a, b| std::array::from_fn(|i| (e2[i] * a - e1[i] * b) * direction);
            Tangent::Uv { tangent: axis(dv1, dv2), bitangent: axis(du1, du2) }
        };
        Self { origin, e1, e2, plane, area, shading, tangent }
    }

    fn bake(&self, xyz: Point, mesh: &Surface<'_>, front: f64, distance: f64) -> Option<[u8; 3]> {
        let delta = difference(xyz, self.origin);
        let u = dot(cross(delta, self.e2), self.plane) / self.area;
        let v = dot(cross(self.e1, delta), self.plane) / self.area;
        let normal = unit(self.shading.sample(u, v));
        let origin = std::array::from_fn(|i| xyz[i] + normal[i] * front);
        let detail = mesh.project(origin, normal.map(|value| -value), distance)?;
        let orthogonalize = |tangent: Point| {
            let projection = dot(normal, tangent);
            unit(std::array::from_fn(|i| tangent[i] - normal[i] * projection))
        };
        let (tangent, bitangent) = match &self.tangent {
            Tangent::Uv { tangent, bitangent } => {
                let tangent = orthogonalize(*tangent);
                let orthogonal = cross(normal, tangent);
                let handedness = sign(dot(orthogonal, *bitangent));
                (tangent, orthogonal.map(|value| value * handedness))
            }
            Tangent::Authored { tangent, handedness } => {
                let tangent = orthogonalize(tangent.sample(u, v));
                (tangent, cross(normal, tangent).map(|value| value * handedness))
            }
        };
        let projected = unit([dot(detail, tangent), dot(detail, bitangent), dot(detail, normal)]);
        Some(projected.map(|v| (((v * 0.5 + 0.5).clamp(0.0, 1.0)) * 255.0).round_ties_even() as u8))
    }
}

fn uv_basis<T: Copy + Into<f64> + Sub<Output = T> + Mul<Output = T>>(
    [a, b, c]: [[T; 2]; 3],
) -> ([f64; 2], [f64; 2], f64) {
    let [du1, dv1] = [b[0] - a[0], b[1] - a[1]];
    let [du2, dv2] = [c[0] - a[0], c[1] - a[1]];
    let direction = sign((du2 * dv1 - du1 * dv2).into());
    ([du1.into(), dv1.into()], [du2.into(), dv2.into()], direction)
}

/// Bake the valid texels into an output buffer in PNG row order.
/// # Safety
/// HighMesh borrows a live prepared index and its aligned triangle and shading buffers. LowMesh arrays have face_count entries;
/// tangents can be null. Atlas positions, owners and the disjoint writable
/// output have width * height entries. IDs has valid_count entries. Float
/// widths match the arrays. A return of usize::MAX signals corrupt indices.
#[no_mangle]
pub unsafe extern "C" fn arachne_bake_normal_atlas_v2(
    high: &HighMesh,
    low: &LowMesh,
    atlas: &Atlas,
    front: f64,
    rear: f64,
) -> usize {
    let length = atlas.width * atlas.height;
    let (high, triangles, shading, uv, tangents, positions, ids, owners, output) = unsafe {
        (
            high.surface(),
            from_raw_parts(low.triangles, low.face_count),
            low.shading.borrow::<Shading, Triangle>(low.face_count),
            low.uv.borrow::<[[f32; 2]; 3], [[f64; 2]; 3]>(low.face_count),
            (!low.tangents.is_null()).then(|| from_raw_parts(low.tangents, low.face_count)),
            atlas.positions.borrow::<[f32; 3], Point>(length),
            from_raw_parts(atlas.ids, atlas.valid_count),
            from_raw_parts(atlas.owners, length),
            from_raw_parts_mut(atlas.pixels, length),
        )
    };
    output.fill(MaybeUninit::new([128, 128, 255]));
    let mut previous_face = usize::MAX;
    let mut prepared = None;
    let mut hits = 0;
    for &id in ids {
        let id = id as usize;
        let Some(&face) = owners.get(id) else { return usize::MAX };
        let face = face as usize;
        if face != previous_face || prepared.is_none() {
            let Some(&triangle) = triangles.get(face) else { return usize::MAX };
            let corners = match shading {
                Floats::Narrow(values) => Interpolation::from_corners(values[face]),
                Floats::Wide(values) => Interpolation::from_corners(values[face]),
            };
            let uv = match uv {
                Floats::Narrow(values) => uv_basis(values[face]),
                Floats::Wide(values) => uv_basis(values[face]),
            };
            let tangents = tangents.map_or([[0.0; 4]; 3], |values| values[face]);
            prepared = Some(LowFace::new(triangle, corners, uv, tangents));
            previous_face = face;
        }
        let xyz = match positions {
            Floats::Narrow(values) => values[id].map(f64::from),
            Floats::Wide(values) => values[id],
        };
        if let Some(pixel) = prepared.as_ref().unwrap().bake(xyz, &high, front, front + rear) {
            let row = atlas.height - 1 - id / atlas.width;
            output[row * atlas.width + id % atlas.width].write(pixel);
            hits += 1;
        }
    }
    hits
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn finite_rays_skip_backfaces_and_keep_equal_distance_order() {
        let triangle = |z| [[0., 0., z], [1., 0., 0.], [0., 1., 0.]];
        let bounds = [
            [[0., 0., 0.], [1., 1., 1.]],
            [[0., 0., 0.], [1., 1., 1.]],
            [[0., 0., 0.], [1., 1., 0.]],
        ];
        let surface = Surface {
            nodes: &[
                Node { bounds: bounds[0], escape: 3, start: 0, end: 0 },
                Node { bounds: bounds[1], escape: 2, start: 0, end: 2 },
                Node { bounds: bounds[2], escape: 3, start: 2, end: 3 },
            ],
            faces: &[0, 1, 2],
            triangles: &[triangle(1.), triangle(0.), triangle(0.)],
            shading: &[[[0., 0., -1.]; 3], [[0., 0., 1.]; 3], [[0., 1., 1.]; 3]],
        };
        let direction = [0., 0., -1.];
        assert_eq!(surface.project([0.25, 0.25, 2.], direction, 1.), None);
        assert_eq!(surface.project([1.25, 0.25, 2.], direction, 2.), None);
        let n = 2.0_f64.sqrt().recip();
        assert_eq!(surface.project([0.25, 0.25, 2.], direction, 2.), Some([0., n, n]));
    }

    #[test]
    fn partitioned_mesh_picks_last_source_face_at_equal_depth() {
        let plane = [[0., 0., 0.], [1., 0., 0.], [0., 1., 0.]];
        let mut triangles = [plane; 19];
        let mut shading = [[[0., 0., 1.]; 3]; 19];
        shading[17] = [[0., 1., 1.]; 3];
        shading[18] = [[0., 0., -1.]; 3];
        let index = HighIndex::from_triangles(&mut triangles).unwrap();
        let surface = Surface {
            nodes: &index.nodes, faces: &index.faces, triangles: &triangles, shading: &shading,
        };
        let n = 2.0_f64.sqrt().recip();
        assert_eq!(surface.project([0.5, 0.5, 1.], [0., 0., -1.], 1.), Some([0., n, n]));
        assert_eq!(surface.project([1.5, 0.5, 1.], [0., 0., -1.], 1.), None);
    }

    #[test]
    fn output_uses_atlas_v_and_authored_tangent_handedness() {
        let mesh = Surface {
            nodes: &[Node { bounds: [[0., 0., 0.1], [1., 1., 0.1]], escape: 1, start: 0, end: 1 }],
            faces: &[0],
            triangles: &[[[0., 0., 0.1], [1., 0., 0.], [0., 1., 0.]]],
            shading: &[[[0.4, 0.3, 1.]; 3]],
        };
        let points = [[0., 0., 0.], [1., 0., 0.], [0., 1., 0.]];
        let uv = uv_basis([[0.0_f32, 0.], [1., 0.], [0., 1.]]);
        for (tangents, expected) in [
            ([[0.; 4]; 3], [173, 93, 242]),
            ([[-1., 0., 0., 1.]; 3], [82, 93, 242]),
            ([[-1., 0., 0., -1.]; 3], [82, 162, 242]),
        ] {
            let shading = Interpolation::from_corners([[0.0_f32, 0., 1.]; 3]);
            let face = LowFace::new(points, shading, uv, tangents);
            assert_eq!(face.bake([0.25, 0.25, 0.], &mesh, 0.2, 0.2), Some(expected));
        }
    }
}
