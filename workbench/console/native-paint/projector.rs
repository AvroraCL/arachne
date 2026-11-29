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
    fn new(triangles: impl IntoIterator<Item = Triangle>, dense: bool) -> Self {
        let bins = if dense { 64 } else { 32 };
        let last = bins as isize - 1;
        let mut cells = vec![Vec::new(); bins * bins];
        let mut faces = Vec::new();
        for triangle in triangles {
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
    let occluders = Occluders::new(triangles.iter().copied(), point_count > DENSE_SAMPLES);
    for (&point, flag) in points.iter().zip(visible) {
        flag.write(u8::from(!occluders.blocks(point)));
    }
}

fn dot(a: Point, b: Point) -> f32 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

fn sky_views() -> impl Iterator<Item = [Point; 3]> {
    (0..32).map(|i| {
        let z = 1.0 - 2.0 * (f64::from(i) + 0.5) / 32.0;
        let angle = f64::from(i) * std::f64::consts::PI * (3.0 - 5.0_f64.sqrt());
        let (sin, cos) = angle.sin_cos();
        let radius = (1.0 - z * z).sqrt();
        let sky = [(radius * cos) as f32, (radius * sin) as f32, z as f32];
        let right = [-sin as f32, cos as f32, 0.0];
        let up = [-sky[2] * right[1], sky[2] * right[0], sky[0] * right[1] - sky[1] * right[0]];
        [right, up, sky]
    })
}

struct Receiver {
    point: Point,
    face: u32,
}

fn accessibility(
    triangles: &[Triangle],
    receivers: &[Receiver],
    normals: &[Point],
    counts: &[usize],
) -> (Vec<f32>, Vec<f32>) {
    let mut visible = vec![0.0; receivers.len()];
    let mut weight_sum = vec![0.0; normals.len()];
    let mut weights = vec![0.0; normals.len()];
    for basis in sky_views() {
        let mut facing = 0;
        for ((&normal, &count), (weight, sum)) in normals.iter().zip(counts)
            .zip(weights.iter_mut().zip(&mut weight_sum))
        {
            *weight = dot(normal, basis[2]).max(0.0);
            if *weight > 0.0 {
                facing += count;
                *sum += *weight;
            }
        }
        if facing == 0 {
            continue;
        }
        let project = |point| basis.map(|axis| dot(point, axis));
        let occluders = Occluders::new(triangles.iter().map(|triangle| triangle.map(project)), facing > DENSE_SAMPLES);
        for (receiver, value) in receivers.iter().zip(&mut visible) {
            let weight = weights[receiver.face as usize];
            if weight > 0.0 && !occluders.blocks(project(receiver.point)) {
                *value += weight;
            }
        }
    }
    (visible, weight_sum)
}

#[repr(C)]
pub struct AoAtlas {
    width: usize,
    height: usize,
    ids: *const i32,
    count: usize,
    owners: *const i32,
    positions: *const Point,
    pixels: *mut MaybeUninit<u8>,
}

/// Bake cosine-weighted sky visibility into the UV atlas in PNG row order.
/// # Safety
/// Triangles and normals contain the declared numbers of aligned entries.
/// Atlas has count readable IDs and width * height owners and positions.
/// Pixels is a disjoint output with width * height writable bytes.
#[no_mangle]
pub unsafe extern "C" fn arachne_bake_ao_atlas_v1(
    triangles: *const Triangle,
    triangle_count: usize,
    normals: *const Point,
    normal_count: usize,
    atlas: &AoAtlas,
) -> bool {
    let length = atlas.width * atlas.height;
    let (triangles, normals, ids, owners, positions, pixels) = unsafe {
        (
            from_raw_parts(triangles, triangle_count),
            from_raw_parts(normals, normal_count),
            from_raw_parts(atlas.ids, atlas.count),
            from_raw_parts(atlas.owners, length),
            from_raw_parts(atlas.positions, length),
            from_raw_parts_mut(atlas.pixels, length),
        )
    };
    let (mut low, mut high) = ([f32::INFINITY; 3], [f32::NEG_INFINITY; 3]);
    for triangle in triangles {
        for point in triangle {
            for axis in 0..3 {
                low[axis] = low[axis].min(point[axis]);
                high[axis] = high[axis].max(point[axis]);
            }
        }
    }
    let extent = std::array::from_fn(|axis| high[axis] - low[axis]);
    let span = (f64::from(dot(extent, extent).sqrt()) * 1.01).max(1e-12) as f32;
    let center: Point = std::array::from_fn(|axis| (high[axis] + low[axis]) * 0.5);
    let normalize = |point: Point| std::array::from_fn(|axis| (point[axis] - center[axis]) / span);
    // The full registered geometry casts shadows, including parts without target UVs.
    let projected: Vec<Triangle> = triangles.iter().map(|triangle| triangle.map(normalize)).collect();
    let mut receivers = Vec::with_capacity(ids.len());
    let mut counts = vec![0; normal_count];
    for &id in ids {
        let id = id as usize;
        let Some(&owner) = owners.get(id) else { return false };
        let face = owner as usize;
        let Some(count) = counts.get_mut(face) else { return false };
        *count += 1;
        receivers.push(Receiver { point: normalize(positions[id]), face: face as u32 });
    }
    let (visible, weights) = accessibility(&projected, &receivers, normals, &counts);
    pixels.fill(MaybeUninit::new(255));
    for ((&id, receiver), value) in ids.iter().zip(&receivers).zip(visible) {
        let id = id as usize;
        let row = atlas.height - 1 - id / atlas.width;
        let byte = (value / weights[receiver.face as usize].max(1e-8) * 255.0).round_ties_even() as u8;
        pixels[row * atlas.width + id % atlas.width].write(byte);
    }
    true
}

#[cfg(test)]
mod ao_tests {
    use super::*;

    #[test]
    fn untextured_roof_shadows_a_receiver_and_empty_uvs_stay_white() {
        let triangles = [
            [[-10., -10., 0.], [10., -10., 0.], [10., 10., 0.]],
            [[-10., -10., 0.], [10., 10., 0.], [-10., 10., 0.]],
            [[-4., -4., 0.05], [4., -4., 0.05], [4., 4., 0.05]],
            [[-4., -4., 0.05], [4., 4., 0.05], [-4., 4., 0.05]],
        ];
        let normals = [[0., 0., 1.]];
        let ids = [0, 3];
        let owners = [0, -1, -1, 0];
        let positions = [[0., 0., 0.], [0.; 3], [0.; 3], [8., 0., 0.]];
        let mut pixels = [MaybeUninit::<u8>::uninit(); 4];
        let atlas = AoAtlas {
            width: 2, height: 2, ids: ids.as_ptr(), count: ids.len(), owners: owners.as_ptr(),
            positions: positions.as_ptr(), pixels: pixels.as_mut_ptr(),
        };
        assert!(unsafe {
            arachne_bake_ao_atlas_v1(triangles.as_ptr(), triangles.len(), normals.as_ptr(), normals.len(), &atlas)
        });
        let pixels = pixels.map(|value| unsafe { value.assume_init() });
        assert_eq!(pixels, [255, 255, 0, 255]);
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
    let occluders = Occluders::new(triangles.iter().copied(), in_volume > DENSE_SAMPLES);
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
