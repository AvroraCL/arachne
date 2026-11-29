//! Bake high-mesh shading into the registered low-mesh UV atlas.

use std::ffi::c_void;
use std::mem::MaybeUninit;
use std::ops::{Mul, Sub};
use std::slice::{from_raw_parts, from_raw_parts_mut};

type Point = [f64; 3];
type Triangle = [Point; 3];
type Shading = [[f32; 3]; 3];
type Authored = [[f32; 4]; 3];

fn difference(a: Point, b: Point) -> Point {
    [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
}

fn cross(a: Point, b: Point) -> Point {
    [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
}

fn dot(a: Point, b: Point) -> f64 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

fn unit(point: Point) -> Point {
    let length = dot(point, point).sqrt().max(1e-20);
    point.map(|value| value / length)
}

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

    fn sample(&mut self, [origin, e1, e2]: Triangle, [n0, n1, n2]: Shading) {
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
        if u >= -1e-8 && v >= -1e-8 && u + v <= 1.0 + 1e-8 && t >= 0.0 && t <= self.best {
            // The authored corner normal differences are calculated at source f32 precision.
            let normal = std::array::from_fn(|i| {
                f64::from(n0[i]) + u * f64::from(n1[i] - n0[i]) + v * f64::from(n2[i] - n0[i])
            });
            if dot(normal, self.direction) < 0.0 {
                self.best = t;
                self.detail = Some(normal);
            }
        }
    }
}

struct Surface<'a> {
    bounds: &'a [[Point; 2]],
    nodes: &'a [[usize; 3]],
    faces: &'a [usize],
    triangles: &'a [Triangle],
    shading: &'a [Shading],
}

impl Surface<'_> {
    fn project(&self, origin: Point, direction: Point, distance: f64) -> Option<Point> {
        let mut ray = Ray { origin, direction, inverse: direction.map(f64::recip), best: distance, detail: None };
        let mut index = 0;
        while let Some(&[escape, first, end]) = self.nodes.get(index) {
            if !ray.reaches(self.bounds[index]) {
                index = escape;
                continue;
            }
            // Interior nodes have an empty face span. The following node is
            // their first child in traversal order.
            for &face in &self.faces[first..end] {
                ray.sample(self.triangles[face], self.shading[face]);
            }
            index += 1;
        }
        ray.detail.map(unit)
    }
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
    bounds: *const [Point; 2],
    nodes: *const [usize; 3],
    node_count: usize,
    faces: *const usize,
}

impl HighMesh {
    unsafe fn surface(&self) -> Surface<'_> {
        unsafe {
            Surface {
                bounds: from_raw_parts(self.bounds, self.node_count),
                nodes: from_raw_parts(self.nodes, self.node_count),
                faces: from_raw_parts(self.faces, self.face_count),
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
/// HighMesh contains aligned arrays of the declared lengths, with forward
/// escapes and valid face ranges. LowMesh arrays have face_count entries;
/// tangents can be null. Atlas positions, owners and the disjoint writable
/// output have width * height entries. IDs has valid_count entries. Float
/// widths match the arrays. A return of usize::MAX signals corrupt indices.
#[no_mangle]
pub unsafe extern "C" fn arachne_bake_normal_atlas_v1(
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
            bounds: &bounds,
            nodes: &[[3, 0, 0], [2, 0, 2], [3, 2, 3]],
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
    fn output_uses_atlas_v_and_authored_tangent_handedness() {
        let mesh = Surface {
            bounds: &[[[0., 0., 0.1], [1., 1., 0.1]]],
            nodes: &[[1, 0, 1]],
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
