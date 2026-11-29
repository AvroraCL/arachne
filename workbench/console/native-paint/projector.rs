//! Orthographic decal visibility at the original UV sample positions.

use std::ffi::c_void;
use std::mem::MaybeUninit;
use std::slice::{from_raw_parts, from_raw_parts_mut};

const DENSE_SAMPLES: usize = 500_000;

// Specialize the same box and barycentric tests at the precision of the
// caller. Registered model coordinates can straddle the depth tolerance in f32.
macro_rules! projected_occluders {
    ($module:ident, $scalar:ty, $entry:ident) => {
        mod $module {
            use super::{from_raw_parts, from_raw_parts_mut, DENSE_SAMPLES, MaybeUninit};

            pub(super) type Point = [$scalar; 3];
            pub(super) type Triangle = [Point; 3];

            pub(super) struct Occluder {
                pub(super) origin: [$scalar; 2],
                pub(super) weight_a: [$scalar; 2],
                pub(super) weight_b: [$scalar; 2],
                pub(super) denominator: $scalar,
                pub(super) depths: [$scalar; 3],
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

                fn blocks(&self, [x, y]: [$scalar; 2], depth_limit: $scalar) -> bool {
                    let [dx, dy] = [x - self.origin[0], y - self.origin[1]];
                    // Dividing each numerator preserves rounding at triangle edges.
                    let a = (self.weight_a[0] * dx + self.weight_a[1] * dy) / self.denominator;
                    let b = (self.weight_b[0] * dx + self.weight_b[1] * dy) / self.denominator;
                    let c = 1.0 - a - b;
                    if a >= -1e-6 && b >= -1e-6 && c >= -1e-6 {
                        let [za, zb, zc] = self.depths;
                        a * za + b * zb + c * zc > depth_limit
                    } else {
                        false
                    }
                }
            }

            pub(super) fn bin(value: $scalar, bins: usize) -> isize {
                let scaled = (value + 0.5) * bins as $scalar;
                // Match the cast used by the NumPy projector for indices outside the integer range.
                if scaled >= isize::MAX as $scalar || scaled.is_nan() {
                    isize::MIN
                } else {
                    scaled.floor() as isize
                }
            }

            pub(super) struct Occluders {
                pub(super) bins: usize,
                pub(super) cells: Vec<Vec<usize>>,
                pub(super) faces: Vec<Occluder>,
            }

            impl Occluders {
                pub(super) fn new(triangles: impl IntoIterator<Item = Triangle>, dense: bool) -> Self {
                    let bins = if dense { 64 } else { 32 };
                    let last = bins as isize - 1;
                    let mut cells = vec![Vec::new(); bins * bins];
                    let mut faces = Vec::new();
                    for triangle in triangles {
                        let Some(face) = Occluder::new(triangle) else { continue };
                        let bounds = |axis| {
                            let [a, b, c]: [$scalar; 3] = triangle.map(|point| point[axis]);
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

                pub(super) fn blocks(&self, [x, y, z]: Point) -> bool {
                    let xy = [x, y];
                    self.blocks_in_cell(xy, xy.map(|value| bin(value, self.bins)), z + 0.0002)
                }

                pub(super) fn blocks_in_cell(&self, xy: [$scalar; 2], indices: [isize; 2], depth_limit: $scalar) -> bool {
                    let last = self.bins as isize - 1;
                    let [col, row] = indices.map(|index| index.clamp(0, last) as usize);
                    self.cells[row * self.bins + col].iter().any(|&face| self.faces[face].blocks(xy, depth_limit))
                }
            }

            /// Evaluate occlusion in projector space for a batch of UV samples.
            ///
            /// # Safety
            /// Both input arrays are aligned and initialized for their declared lengths.
            /// Visible is a disjoint writable buffer of point_count bytes.
            #[no_mangle]
            pub unsafe extern "C" fn $entry(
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
        }
    };
}

projected_occluders!(single, f32, arachne_projector_visibility_v1);
projected_occluders!(double, f64, arachne_projector_visibility_f64_v1);

pub(crate) struct MixedVisibility(double::Occluders);

impl MixedVisibility {
    pub(crate) fn new(triangles: impl IntoIterator<Item = double::Triangle>, count: usize) -> Self {
        Self(double::Occluders::new(triangles, count > DENSE_SAMPLES))
    }

    pub(crate) fn visible(&self, [x, y, z]: [f32; 3]) -> bool {
        let xy = [x, y];
        let indices = xy.map(|value| single::bin(value, self.0.bins));
        !self.0.blocks_in_cell(xy.map(f64::from), indices, f64::from(z + 0.0002))
    }
}

// Geometry coefficients and sample bounds round independently before
// mixed-precision barycentric interpolation, as in the NumPy arrays.
#[no_mangle]
pub unsafe extern "C" fn arachne_projector_visibility_f64_f32_v1(
    triangles: *const double::Triangle, triangle_count: usize,
    points: *const single::Point, point_count: usize, visible: *mut MaybeUninit<u8>,
) {
    if point_count == 0 {
        return;
    }
    // The caller supplies aligned input buffers and a disjoint byte output.
    let (triangles, points, visible) = unsafe {
        (from_raw_parts(triangles, triangle_count), from_raw_parts(points, point_count),
         from_raw_parts_mut(visible, point_count))
    };
    let visibility = MixedVisibility::new(triangles.iter().copied(), point_count);
    for (&point, flag) in points.iter().zip(visible) {
        flag.write(u8::from(visibility.visible(point)));
    }
}

#[no_mangle]
pub unsafe extern "C" fn arachne_projector_visibility_f32_f64_v1(
    triangles: *const single::Triangle, triangle_count: usize,
    points: *const double::Point, point_count: usize, visible: *mut MaybeUninit<u8>,
) {
    if point_count == 0 {
        return;
    }
    // The caller supplies aligned input buffers and a disjoint byte output.
    let (triangles, points, visible) = unsafe {
        (from_raw_parts(triangles, triangle_count), from_raw_parts(points, point_count),
         from_raw_parts_mut(visible, point_count))
    };
    let single::Occluders { bins, cells, faces } =
        single::Occluders::new(triangles.iter().copied(), point_count > DENSE_SAMPLES);
    let faces = faces.into_iter().map(|face| double::Occluder {
        origin: face.origin.map(f64::from),
        weight_a: face.weight_a.map(f64::from),
        weight_b: face.weight_b.map(f64::from),
        denominator: f64::from(face.denominator),
        depths: face.depths.map(f64::from),
    }).collect();
    let occluders = double::Occluders { bins, cells, faces };
    for (&point, flag) in points.iter().zip(visible) {
        flag.write(u8::from(!occluders.blocks(point)));
    }
}

#[repr(C)]
pub struct RegistrationView {
    pub(crate) center: double::Point,
    pub(crate) right: double::Point,
    pub(crate) up: double::Point,
    pub(crate) direction: double::Point,
    pub(crate) location: double::Point,
    pub(crate) span: f64,
    pub(crate) cutoff: f64,
}

#[repr(C)]
pub struct RegistrationViewBuffers {
    valid: *const u8,
    normals: *const double::Point,
    centers: *const single::Point,
    excluded: *const u8,
    receiver_count: usize,
    scores: *mut f32,
    candidates: *mut u8,
    partial: *mut u8,
}

/// Evaluate the center and inset samples in the same orthographic frame.
///
/// # Safety
/// Triangles and the validity mask have face_count entries. Other arrays
/// have receiver_count entries, in the order of the nonzero validity flags.
/// Outputs are initialized to zero, disjoint from the inputs and each other.
#[no_mangle]
pub unsafe extern "C" fn arachne_registration_view_v1(
    triangles: *const double::Triangle,
    face_count: usize,
    view: &mut RegistrationView,
    buffers: &RegistrationViewBuffers,
) -> bool {
    let count = buffers.receiver_count;
    let (triangles, valid, normals, centers, excluded, scores, candidates, partial) = unsafe {
        (
            from_raw_parts(triangles, face_count),
            from_raw_parts(buffers.valid, face_count),
            from_raw_parts(buffers.normals, count),
            from_raw_parts(buffers.centers, count),
            from_raw_parts(buffers.excluded, count),
            from_raw_parts_mut(buffers.scores, count),
            from_raw_parts_mut(buffers.candidates, count),
            from_raw_parts_mut(buffers.partial, count),
        )
    };
    registration_view(triangles, valid, normals, centers, excluded, view, scores, candidates, partial)
}

pub(crate) fn registration_view(
    triangles: &[double::Triangle], valid: &[u8], normals: &[double::Point], centers: &[single::Point],
    excluded: &[u8], view: &mut RegistrationView, scores: &mut [f32], candidates: &mut [u8], partial: &mut [u8],
) -> bool {
    use crate::mesh_vectors::{difference, dot};
    let count = centers.len();
    let center = view.center;
    let direction = view.direction;
    let frame = [
        view.right.map(|value| value / view.span),
        view.up.map(|value| value / view.span),
        direction,
    ];
    let project = |point| {
        let delta = difference(point, center);
        frame.map(|axis| dot(delta, axis))
    };
    let mut depth = f64::NEG_INFINITY;
    let projected = triangles.iter().map(|triangle| {
        triangle.map(|point| {
            let sample = project(point);
            depth = depth.max(sample[2]);
            sample
        })
    }).collect::<Vec<_>>();
    // Keep the stored frame and move only the eye past any edited geometry.
    if dot(difference(view.location, center), direction) <= depth + 1e-7 {
        view.location = std::array::from_fn(|i| center[i] + direction[i] * (depth + view.span));
    }

    let mut samples = Vec::new();
    let mut row = 0;
    for (face, &has_uv) in valid.iter().enumerate() {
        if has_uv == 0 {
            continue;
        }
        let Some(&normal) = normals.get(row) else { return false };
        let cosine = dot(normal, direction);
        if excluded[row] == 0 && cosine >= view.cutoff.max(1e-6) {
            let coords = project(centers[row].map(f64::from));
            if coords[..2].iter().all(|value| value.abs() <= 0.5) {
                samples.push((row, face, coords, cosine as f32));
            }
        }
        row += 1;
    }
    if row != count {
        return false;
    }
    if samples.is_empty() {
        return true;
    }
    let dense = samples.len() > DENSE_SAMPLES;
    let mut occluders = double::Occluders::new(projected.iter().copied(), dense);
    samples.retain(|&(row, _, coords, cosine)| {
        if occluders.blocks(coords) {
            return false;
        }
        scores[row] = cosine;
        candidates[row] = 1;
        true
    });
    if samples.is_empty() {
        return true;
    }
    // The previous passes chose bin counts from their own sample counts.
    // Reuse the same index when both passes would choose the same resolution.
    let dense_insets = samples.len() > DENSE_SAMPLES / 3;
    if dense_insets != dense {
        drop(occluders);
        occluders = double::Occluders::new(projected.into_iter(), dense_insets);
    }
    for (row, face, _, _) in samples {
        // Match the rounding of the stored f32 centroids before adding the corner.
        let inset_center = centers[row].map(|value| f64::from(value * 0.3_f32));
        partial[row] = u8::from(triangles[face].iter().any(|&corner| {
            let inset = std::array::from_fn(|i| corner[i] * 0.7 + inset_center[i]);
            occluders.blocks(project(inset))
        }));
    }
    true
}

use single::{Occluders, Point, Triangle};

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

pub(crate) fn inside([x, y, z]: Point, depth: f32) -> bool {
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
