//! Orthographic decal visibility at the original UV sample positions.

use crate::registration_cache::FaceIndices;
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

                fn blocks(&self, [x, y]: [$scalar; 2], depth_limit: $scalar, ceiling: $scalar) -> bool {
                    let [dx, dy] = [x - self.origin[0], y - self.origin[1]];
                    // Dividing each numerator preserves rounding at triangle edges.
                    let a = (self.weight_a[0] * dx + self.weight_a[1] * dy) / self.denominator;
                    let b = (self.weight_b[0] * dx + self.weight_b[1] * dy) / self.denominator;
                    let c = 1.0 - a - b;
                    if a >= -1e-6 && b >= -1e-6 && c >= -1e-6 {
                        let [za, zb, zc] = self.depths;
                        // Clip at the ray intersection, including triangles crossing the near plane.
                        let z = a * za + b * zb + c * zc;
                        z > depth_limit && z <= ceiling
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
                    self.blocks_until([x, y, z], <$scalar>::INFINITY)
                }

                pub(super) fn blocks_until(&self, [x, y, z]: Point, ceiling: $scalar) -> bool {
                    let xy = [x, y];
                    self.blocks_in_cell(xy, xy.map(|value| bin(value, self.bins)), z + 0.0002, ceiling)
                }

                pub(super) fn blocks_in_cell(&self, xy: [$scalar; 2], indices: [isize; 2], depth_limit: $scalar, ceiling: $scalar) -> bool {
                    let last = self.bins as isize - 1;
                    let [col, row] = indices.map(|index| index.clamp(0, last) as usize);
                    self.cells[row * self.bins + col].iter().any(|&face| self.faces[face].blocks(xy, depth_limit, ceiling))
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

    pub(crate) fn visible_until(&self, [x, y, z]: [f32; 3], ceiling: f64) -> bool {
        let xy = [x, y];
        let indices = xy.map(|value| single::bin(value, self.0.bins));
        !self.0.blocks_in_cell(xy.map(f64::from), indices, f64::from(z + 0.0002), ceiling)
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
        flag.write(u8::from(visibility.visible_until(point, f64::INFINITY)));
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

fn gpu_accessibility(
    triangles: &[Triangle], receivers: &[Receiver], normals: &[Point], counts: &[usize],
) -> Option<(Vec<f32>, Vec<f32>)> {
    use crate::gpu::bake;
    if !bake::enabled(receivers.len(), true) || triangles.len() > 1_000_000 { return None; }
    let samples: Vec<_> = receivers.iter().map(|r| {
        let [x,y,z] = r.point.map(f32::to_bits);
        [x,y,z,r.face]
    }).collect();
    let mut sums = vec![0.; normals.len()];
    let grids = sky_views().filter_map(|basis| {
        let mut data = Vec::with_capacity(9 + normals.len() + triangles.len()*10);
        data.extend_from_slice(basis.as_flattened());
        let mut facing = 0;
        for ((&normal, &count), sum) in normals.iter().zip(counts).zip(&mut sums) {
            let w = dot(normal, basis[2]).max(0.);
            data.push(w);
            *sum += w;
            if w > 0. { facing += count; }
        }
        if facing == 0 { return None; }
        let project = |point| basis.map(|axis| dot(point, axis));
        let grid = Occluders::new(triangles.iter().map(|t| t.map(project)), facing > DENSE_SAMPLES);
        let base = data.len();
        for f in grid.faces {
            data.extend(f.origin);
            data.extend(f.weight_a);
            data.extend(f.weight_b);
            data.push(f.denominator);
            data.extend(f.depths);
        }
        // CSR offsets into the same index buffer, followed by face addresses.
        let size = grid.cells.len();
        let refs: usize = grid.cells.iter().map(Vec::len).sum();
        if refs > 16_000_000 { return Some((vec![], vec![])); }
        let mut index = Vec::with_capacity(size + 2 + refs);
        index.resize(size + 2, 0);
        index[0] = grid.bins as u32;
        for (i, cell) in grid.cells.iter().enumerate() {
            index[1+i] = index.len() as u32;
            index.extend(cell.iter().map(|&f| (base + 10*f) as u32));
        }
        index[size+1] = index.len() as u32;
        Some((data,index))
    });
    let result = bake::compute(bake::Kind::Sky, &samples, grids)?;
    Some((result.into_iter().map(f32::from_bits).collect(), sums))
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

pub(crate) fn bake_ao_atlas(
    triangles: &[Triangle], normals: &[Point], atlas: &crate::mesh_bake::BakeUv,
) -> Vec<u8> {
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
    let mut receivers = Vec::with_capacity(atlas.ids.len());
    let mut counts = vec![0; normals.len()];
    for &id in &atlas.ids {
        let id = id as usize;
        let face = atlas.owners[id] as usize;
        counts[face] += 1;
        receivers.push(Receiver { point: normalize(atlas.points[id]), face: face as u32 });
    }
    let (visible, weights) = gpu_accessibility(&projected, &receivers, normals, &counts)
        .unwrap_or_else(|| accessibility(&projected, &receivers, normals, &counts));
    let mut pixels = vec![255; atlas.side * atlas.side];
    for ((&id, receiver), value) in atlas.ids.iter().zip(&receivers).zip(visible) {
        let byte = (value / weights[receiver.face as usize].max(1e-8) * 255.0).round_ties_even() as u8;
        pixels[atlas.png_index(id as usize)] = byte;
    }
    pixels
}

#[cfg(test)]
mod ao_tests {
    use super::*;

    #[test]
    #[ignore = "requires a hardware compute adapter"]
    fn gpu_bake_sky_matches_cpu_with_partial_occlusion() {
        let roof = [[[-0.3, -0.3, 0.05], [0.3, -0.3, 0.05], [0., 0.3, 0.05]]];
        let samples: Vec<_> = (0..65539).map(|i| Receiver {
            point: [((i%256) as f32-128.)/500., ((i/256) as f32-128.)/500., 0.], face: 0
        }).collect();
        let normals = [[0.,0.,1.]];
        let counts = [samples.len()];
        let (a,w) = accessibility(&roof,&samples,&normals,&counts);
        let (b,v) = gpu_accessibility(&roof,&samples,&normals,&counts).unwrap();
        assert_eq!(w,v);
        assert!(a.iter().zip(b).all(|(x,y)| (x-y).abs()<1e-5));
    }

    #[test]
    fn untextured_roof_shadows_a_receiver_and_empty_uvs_stay_white() {
        let triangles = [
            [[-10., -10., 0.], [10., -10., 0.], [10., 10., 0.]],
            [[-10., -10., 0.], [10., 10., 0.], [-10., 10., 0.]],
            [[-4., -4., 0.05], [4., -4., 0.05], [4., 4., 0.05]],
            [[-4., -4., 0.05], [4., 4., 0.05], [-4., 4., 0.05]],
        ];
        let normals = [[0., 0., 1.]];
        let atlas = crate::mesh_bake::BakeUv {
            side: 2, ids: vec![0, 3], owners: vec![0, -1, -1, 0],
            points: vec![[0., 0., 0.], [0.; 3], [0.; 3], [8., 0., 0.]],
        };
        let pixels = bake_ao_atlas(&triangles, &normals, &atlas);
        assert_eq!(pixels, [255, 255, 0, 255]);
    }
}

// Keep optional controls separate from the published v2 C layout.
#[derive(Default, serde::Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub(crate) struct ProjectionLimits {
    front_depth: Option<f32>,
    max_angle: Option<f64>,
    occlusion: Occlusion,
}

#[derive(Default, serde::Deserialize)]
#[serde(rename_all = "lowercase")]
enum Occlusion {
    #[default]
    Scene,
    Volume,
}

pub(crate) struct ProjectionWindow {
    front: f32,
    back: f32,
    pub(crate) cutoff: f64,
    pub(crate) ceiling: f32,
}

impl ProjectionLimits {
    pub(crate) fn window(&self, back: f32) -> Option<ProjectionWindow> {
        let front = self.front_depth.unwrap_or(back);
        if self.front_depth.is_some() && !(0.005..=15.).contains(&front) {
            return None;
        }
        let cutoff = match self.max_angle {
            None => 0.15, // Exact legacy threshold, including f32 rounding.
            Some(90.) => 0.,
            Some(angle) if (1.0..90.).contains(&angle) => angle.to_radians().cos(),
            _ => return None,
        };
        let ceiling = match self.occlusion {
            Occlusion::Scene => f32::INFINITY,
            Occlusion::Volume => front,
        };
        Some(ProjectionWindow { front, back, cutoff, ceiling })
    }
}

impl ProjectionWindow {
    pub(crate) fn inside(&self, [x, y, z]: Point) -> bool {
        x.abs() <= 0.5 && y.abs() <= 0.5 && z >= -self.back && z <= self.front
    }

    pub(crate) fn reach(&self) -> f32 {
        self.front.max(self.back)
    }
}

#[repr(C)]
#[derive(serde::Deserialize)]
pub struct SpatialProjector {
    center: Point,
    normal: Point,
    up: Point,
    size: f32,
    depth: f32,
    rotation: f64,
    #[serde(skip)]
    width: usize,
    #[serde(skip)]
    height: usize,
}

#[repr(C)]
pub struct ProjectorSamples {
    ids: *const c_void,
    owners: *const c_void,
    points: *const Point,
    normals: *const Point,
    triangles: *const Triangle,
    count: usize,
    atlas_count: usize,
    face_count: usize,
    triangle_count: usize,
    wide_ids: bool,
    wide_owners: bool,
}

fn cross([x, y, z]: Point, [a, b, c]: Point) -> Point {
    [y * c - z * b, z * a - x * c, x * b - y * a]
}

fn direction(vector: Point) -> Option<Point> {
    let [x, y, z] = vector;
    // Preserve the saved projector's ARM64 three-component norm rounding.
    let length = ((x * x + z * z) + y * y).sqrt();
    (length.is_finite() && length > 0.0).then(|| vector.map(|x| x / length))
}

impl SpatialProjector {
    pub(crate) fn with_image(mut self, [width, height]: [usize; 2]) -> Self {
        self.width = width;
        self.height = height;
        self
    }

    fn basis(&self) -> Option<(Triangle, Point)> {
        let normal = direction(self.normal)?;
        let right = direction(cross(self.up, normal))?;
        let up = cross(normal, right);
        let angle = self.rotation.to_radians();
        let (cos, sin) = (angle.cos() as f32, angle.sin() as f32);
        let largest = self.width.max(self.height) as f32;
        let dx = self.size * self.width as f32 / largest;
        let dy = self.size * self.height as f32 / largest;
        if !(dx.is_finite() && dx > 0.0 && dy.is_finite() && dy > 0.0) {
            return None;
        }
        let basis = std::array::from_fn(|i| {
            [
                (right[i] * cos + up[i] * sin) / dx,
                -(up[i] * cos - right[i] * sin) / dy,
                normal[i],
            ]
        });
        Some((basis, normal))
    }
}

fn facing_dot([x, y, z]: Point, [a, b, c]: Point) -> f32 {
    z.mul_add(c, y.mul_add(b, x * a))
}

fn local_point<const FULL: bool>(point: Point, center: Point, basis: &Triangle) -> Point {
    let [x, y, z] = std::array::from_fn(|i| point[i] - center[i]);
    std::array::from_fn(|i| {
        let xy = y.mul_add(basis[1][i], x * basis[0][i]);
        // Match the previous projection's four-row blocks and short tail.
        // Triangle matrices always take the three-row path.
        if FULL { z.mul_add(basis[2][i], xy) } else { xy + z * basis[2][i] }
    })
}

struct DecalTexel<I> {
    id: I,
    point: Point,
}

fn spatial_project<I: Copy + Into<i64>, O: Copy + Into<i64>>(
    ids: &[I],
    owners: &[O],
    points: &[Point],
    normals: &[Point],
    triangles: &[Triangle],
    projector: &SpatialProjector,
    limits: &ProjectionLimits,
) -> Option<(Vec<I>, Vec<[f32; 2]>)> {
    if ids.is_empty() {
        return Some((Vec::new(), Vec::new()));
    }
    let (basis, normal) = projector.basis()?;
    let window = limits.window(projector.depth)?;
    let facing: Vec<_> = normals.iter().map(|&face| facing_dot(face, normal) > window.cutoff as f32).collect();
    let mut inside_samples = Vec::new();
    let mut append = |(id, point)| {
        if window.inside(point) {
            inside_samples.push(DecalTexel { id, point });
        }
    };
    let mut pending = [(ids[0], [0.0; 3]); 4];
    let mut count = 0;
    let mut processed = 0;
    for &id in ids {
        let index = id.into() as usize;
        let &owner = owners.get(index)?;
        if !*facing.get(owner.into() as usize)? {
            continue;
        }
        pending[count] = (id, *points.get(index)?);
        count += 1;
        if count == pending.len() {
            for (id, point) in pending {
                append((id, local_point::<true>(point, projector.center, &basis)));
            }
            processed += pending.len();
            count = 0;
        }
    }
    for &(id, point) in &pending[..count] {
        // The previous ARM64 path used fused products for a single sample
        // and for the tails of batches of at least 2,048 facing texels.
        let point = if processed + count == 1 || processed + count >= 2048 {
            local_point::<true>(point, projector.center, &basis)
        } else {
            local_point::<false>(point, projector.center, &basis)
        };
        append((id, point));
    }
    if inside_samples.is_empty() {
        return Some((Vec::new(), Vec::new()));
    }

    let projected = triangles.iter().map(|triangle| {
        triangle.map(|point| local_point::<false>(point, projector.center, &basis))
    });
    let occluders = Occluders::new(projected, inside_samples.len() > DENSE_SAMPLES);
    let mut selected = Vec::new();
    let mut uv = Vec::new();
    for DecalTexel { id, point } in inside_samples {
        if !occluders.blocks_until(point, window.ceiling) {
            selected.push(id);
            uv.push([point[0] + 0.5, point[1] + 0.5]);
        }
    }
    Some((selected, uv))
}

pub struct DecalProjection {
    ids: FaceIndices,
    uv: Vec<[f32; 2]>,
}

impl DecalProjection {
    pub(crate) fn transfer(&mut self, lookup:impl FnOnce(&[i32])->(Vec<i32>,Vec<usize>)) {
        let FaceIndices::Narrow(ids)=&self.ids else {unreachable!("bake projections use i32 atlas IDs")};
        let (dest,rows)=lookup(ids);
        self.uv=rows.into_iter().map(|row|self.uv[row]).collect();
        self.ids=FaceIndices::Narrow(dest);
    }

    pub(crate) fn prepare(
        atlas: &crate::material_atlas::MaterialAtlas, mesh: &crate::material_mesh::MaterialMesh,
        projector: &SpatialProjector,
        limits: &ProjectionLimits,
    ) -> Result<Self, &'static str> {
        use crate::material_atlas::Positions;
        let geometry = atlas.geometry()?;
        let Positions::Narrow(points) = &geometry.positions else {
            return Err("三维贴花的表面或投影图像格式无效");
        };
        let (ids, uv) = match &atlas.owner {
            FaceIndices::Narrow(owners) => spatial_project(&geometry.ids,owners,points,&mesh.normals,&mesh.positions,projector,limits),
            FaceIndices::Wide(owners) => spatial_project(&geometry.ids,owners,points,&mesh.normals,&mesh.positions,projector,limits),
        }.ok_or("三维贴花的变换或原 UV 索引无效")?;
        Ok(Self {ids:FaceIndices::Narrow(ids),uv})
    }

    pub(crate) fn tile(&self, start: usize, end: usize, allowed: &[u8]) -> (Vec<isize>, Vec<[f32;2]>) {
        let FaceIndices::Narrow(ids) = &self.ids else {unreachable!("bake projections use i32 atlas IDs");};
        let first = ids.partition_point(|&id| (id as usize) < start);
        let end = ids.partition_point(|&id| (id as usize) < end);
        ids[first..end].iter().zip(&self.uv[first..end]).filter_map(|(&id,&uv)| {
            let index = id as usize;
            (allowed[index] != 0).then_some(((index - start) as isize,uv))
        }).unzip()
    }
}

#[repr(C)]
pub struct DecalView {
    ids: *const u8,
    uv: *const [f32; 2],
    count: usize,
}

/// Project the atlas on a rectangular decal plane and compact its visible UVs.
/// # Safety
/// Input arrays are initialized for their declared counts. The returned view
/// borrows the successful result handle and stays valid until it is freed.
#[no_mangle]
pub unsafe extern "C" fn arachne_project_spatial_decal_v2(
    samples: &ProjectorSamples,
    projector: &SpatialProjector,
    view: &mut DecalView,
) -> *mut DecalProjection {
    unsafe { project_samples(samples, projector, &ProjectionLimits::default(), view) }
}

/// As v2, with independent front depth, facing angle and optional near clipping.
/// Zero selects the legacy value for either numeric option.
/// # Safety
/// Same buffer and lifetime contract as arachne_project_spatial_decal_v2.
#[no_mangle]
pub unsafe extern "C" fn arachne_project_spatial_decal_v3(
    samples: &ProjectorSamples, projector: &SpatialProjector, view: &mut DecalView,
    front: f32, angle: f64, clip: bool,
) -> *mut DecalProjection {
    let limits = ProjectionLimits {
        front_depth: (front != 0.).then_some(front),
        max_angle: (angle != 0.).then_some(angle),
        occlusion: if clip { Occlusion::Volume } else { Occlusion::Scene },
    };
    unsafe { project_samples(samples, projector, &limits, view) }
}

unsafe fn project_samples(
    samples: &ProjectorSamples, projector: &SpatialProjector,
    limits: &ProjectionLimits, view: &mut DecalView,
) -> *mut DecalProjection {
    let (points, normals, triangles) = unsafe {
        (from_raw_parts(samples.points, samples.atlas_count), from_raw_parts(samples.normals, samples.face_count),
            from_raw_parts(samples.triangles, samples.triangle_count))
    };
    macro_rules! project {
        ($id:ty, $owner:ty, $variant:ident) => {{
            let (ids, owners) = unsafe {
                (
                    from_raw_parts(samples.ids.cast::<$id>(), samples.count),
                    from_raw_parts(samples.owners.cast::<$owner>(), samples.atlas_count),
                )
            };
            spatial_project(ids, owners, points, normals, triangles, projector, limits)
                .map(|(ids, uv)| DecalProjection { ids: FaceIndices::$variant(ids), uv })
        }};
    }
    let result = match (samples.wide_ids, samples.wide_owners) {
        (false, false) => project!(i32, i32, Narrow),
        (false, true) => project!(i32, i64, Narrow),
        (true, false) => project!(i64, i32, Wide),
        (true, true) => project!(i64, i64, Wide),
    };
    let Some(result) = result else { return std::ptr::null_mut() };
    let ids = match &result.ids {
        FaceIndices::Narrow(ids) => ids.as_ptr().cast(),
        FaceIndices::Wide(ids) => ids.as_ptr().cast(),
    };
    *view = DecalView { ids, uv: result.uv.as_ptr(), count: result.uv.len() };
    Box::into_raw(Box::new(result))
}

/// # Safety
/// Free only a live handle returned by arachne_project_spatial_decal_v2.
#[no_mangle]
pub unsafe extern "C" fn arachne_free_spatial_decal_v2(result: *mut DecalProjection) {
    drop(unsafe { Box::from_raw(result) });
}
