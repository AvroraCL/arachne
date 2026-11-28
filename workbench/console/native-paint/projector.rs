//! Orthographic decal visibility at the original UV sample positions.

use std::ffi::c_void;
use std::mem::MaybeUninit;
use std::slice::{from_raw_parts, from_raw_parts_mut};

type Point = [f32; 3];
type Triangle = [Point; 3];

struct Occluder {
    origin: [f32; 2],
    weight_a: [f32; 2],
    weight_b: [f32; 2],
    denominator: f32,
    depths: [f32; 3],
}

impl Occluder {
    fn new([a, b, c]: Triangle) -> Option<Self> {
        let weight_a = [b[1] - c[1], c[0] - b[0]];
        let weight_b = [c[1] - a[1], a[0] - c[0]];
        let denominator = weight_a[0] * (a[0] - c[0]) + weight_a[1] * (a[1] - c[1]);
        (denominator.abs() > 1e-12).then_some(Self {
            origin: [c[0], c[1]], weight_a, weight_b, denominator, depths: [a[2], b[2], c[2]],
        })
    }

    fn blocks(&self, [x, y, z]: Point) -> bool {
        let [dx, dy] = [x - self.origin[0], y - self.origin[1]];
        // Dividing each numerator preserves rounding at triangle edges.
        let a = (self.weight_a[0] * dx + self.weight_a[1] * dy) / self.denominator;
        let b = (self.weight_b[0] * dx + self.weight_b[1] * dy) / self.denominator;
        let c = 1.0 - a - b;
        if a >= -1e-6 && b >= -1e-6 && c >= -1e-6 {
            let [za, zb, zc] = self.depths;
            a * za + b * zb + c * zc > z + 0.0002
        } else {
            false
        }
    }
}

fn bin(value: f32, bins: usize) -> isize {
    let scaled = (value + 0.5) * bins as f32;
    // Match the cast used by the NumPy projector for indices outside the integer range.
    if scaled >= isize::MAX as f32 || scaled.is_nan() {
        isize::MIN
    } else {
        scaled.floor() as isize
    }
}

struct Occluders {
    bins: usize,
    cells: Vec<Vec<usize>>,
    faces: Vec<Occluder>,
}

const DENSE_SAMPLES: usize = 500_000;

impl Occluders {
    fn new(triangles: &[Triangle], dense: bool) -> Self {
        let bins = if dense { 64 } else { 32 };
        let last = bins as isize - 1;
        let mut cells = vec![Vec::new(); bins * bins];
        let mut faces = Vec::new();
        for &triangle in triangles {
            let Some(face) = Occluder::new(triangle) else { continue };
            let bounds = |axis| {
                let [a, b, c]: [f32; 3] = triangle.map(|point| point[axis]);
                let low = bin(a.min(b).min(c), bins).max(0);
                let high = bin(a.max(b).max(c), bins).min(last);
                low..=high
            };
            let cols = bounds(0);
            for row in bounds(1) {
                for col in cols.clone() {
                    cells[row as usize * bins + col as usize].push(faces.len());
                }
            }
            faces.push(face);
        }
        Self { bins, cells, faces }
    }

    fn blocks(&self, point: Point) -> bool {
        let last = self.bins as isize - 1;
        let [col, row] = [point[0], point[1]].map(|value| bin(value, self.bins).clamp(0, last) as usize);
        self.cells[row * self.bins + col].iter().any(|&face| self.faces[face].blocks(point))
    }
}

/// Evaluate occlusion in projector space for a batch of UV samples.
///
/// # Safety
/// Both input arrays are aligned and initialized for their declared lengths.
/// Visible is a disjoint writable buffer of point_count bytes.
#[no_mangle]
pub unsafe extern "C" fn arachne_projector_visibility_v1(
    triangles: *const Triangle, triangle_count: usize, points: *const Point, point_count: usize,
    visible: *mut MaybeUninit<u8>,
) {
    if point_count == 0 {
        return;
    }
    let (triangles, points, visible) = unsafe {
        (from_raw_parts(triangles, triangle_count), from_raw_parts(points, point_count),
         from_raw_parts_mut(visible, point_count))
    };
    let occluders = Occluders::new(triangles, point_count > DENSE_SAMPLES);
    for (&point, flag) in points.iter().zip(visible) {
        flag.write(u8::from(!occluders.blocks(point)));
    }
}

fn receivers<I: Copy + Into<i64>, O: Copy + Into<i64>>(
    ids: &[I], owners: &[O], points: &[Point], facing: &[u8], center: &Point,
    selected: &mut [MaybeUninit<I>], offsets: &mut [MaybeUninit<Point>],
) -> usize {
    let mut written = 0;
    for &id in ids {
        let index = id.into() as usize;
        let Some(&owner) = owners.get(index) else { return usize::MAX };
        let Some(&front) = facing.get(owner.into() as usize) else { return usize::MAX };
        if front != 0 {
            let point = points[index];
            selected[written].write(id);
            offsets[written].write(std::array::from_fn(|axis| point[axis] - center[axis]));
            written += 1;
        }
    }
    written
}

/// Gather front-facing atlas samples in their original order and subtract the
/// projector center. Both output arrays have room for count samples.
///
/// # Safety
/// IDs and owners contain count and atlas_count aligned signed integers of the
/// indicated widths. Points contains atlas_count triples. Facing contains
/// face_count bytes. Selected and offsets are separate writable buffers.
/// Only the returned number of entries is initialized, or usize::MAX on error.
#[no_mangle]
pub unsafe extern "C" fn arachne_projector_receivers_v1(
    ids: *const c_void, count: usize, wide_ids: bool, owners: *const c_void, wide_owners: bool,
    points: *const Point, atlas_count: usize, facing: *const u8, face_count: usize, center: &Point,
    selected: *mut c_void, offsets: *mut MaybeUninit<Point>,
) -> usize {
    let (points, facing, offsets) = unsafe {
        (from_raw_parts(points, atlas_count), from_raw_parts(facing, face_count), from_raw_parts_mut(offsets, count))
    };
    macro_rules! gather {
        ($id:ty, $owner:ty) => {{
            let (ids, owners, selected) = unsafe {
                (from_raw_parts(ids.cast::<$id>(), count), from_raw_parts(owners.cast::<$owner>(), atlas_count),
                 from_raw_parts_mut(selected.cast::<MaybeUninit<$id>>(), count))
            };
            receivers(ids, owners, points, facing, center, selected, offsets)
        }};
    }
    match (wide_ids, wide_owners) {
        (false, false) => gather!(i32, i32),
        (false, true) => gather!(i32, i64),
        (true, false) => gather!(i64, i32),
        (true, true) => gather!(i64, i64),
    }
}

fn inside([x, y, z]: Point, depth: f32) -> bool {
    x.abs() <= 0.5 && y.abs() <= 0.5 && z.abs() <= depth
}

fn decal_uvs<I: Copy>(
    ids: &[I], points: &[Point], triangles: &[Triangle], depth: f32,
    selected: &mut [MaybeUninit<I>], uv: &mut [MaybeUninit<[f32; 2]>],
) -> usize {
    let in_volume = points.iter().filter(|&&point| inside(point, depth)).take(DENSE_SAMPLES + 1).count();
    if in_volume == 0 {
        return 0;
    }
    let occluders = Occluders::new(triangles, in_volume > DENSE_SAMPLES);
    let mut written = 0;
    for (&id, &point) in ids.iter().zip(points) {
        if inside(point, depth) && !occluders.blocks(point) {
            selected[written].write(id);
            uv[written].write([point[0] + 0.5, point[1] + 0.5]);
            written += 1;
        }
    }
    written
}

/// Clip projected atlas points, discard blocked points, and return compact UVs.
///
/// # Safety
/// IDs and points each have count aligned entries. Triangles contains
/// triangle_count triples of points. Selected and UV are disjoint output
/// arrays with room for count samples. Only the returned prefix is initialized.
#[no_mangle]
pub unsafe extern "C" fn arachne_projector_uvs_v1(
    ids: *const c_void, count: usize, wide_ids: bool, points: *const Point,
    triangles: *const Triangle, triangle_count: usize, depth: f32,
    selected: *mut c_void, uv: *mut MaybeUninit<[f32; 2]>,
) -> usize {
    let (points, triangles, uv) = unsafe {
        (from_raw_parts(points, count), from_raw_parts(triangles, triangle_count), from_raw_parts_mut(uv, count))
    };
    macro_rules! gather {
        ($id:ty) => {{
            let (ids, selected) = unsafe {
                (from_raw_parts(ids.cast::<$id>(), count), from_raw_parts_mut(selected.cast::<MaybeUninit<$id>>(), count))
            };
            decal_uvs(ids, points, triangles, depth, selected, uv)
        }};
    }
    if wide_ids { gather!(i64) } else { gather!(i32) }
}
