//! Model-space triplanar coordinates and tangent frames for each shaded tile.

mod curved;
use crate::fill_frames::RegisteredFillFrames;
use crate::fill_projection::{accumulate, PlaneBasis, Samples};
use crate::material_atlas::MaterialAtlas;
use crate::material_mesh::MaterialMesh;
use serde::Deserialize;
use std::ffi::c_void;
use std::mem::MaybeUninit;
use std::ops::{Add, Div, Mul, Sub};
use std::slice::{from_raw_parts, from_raw_parts_mut};

type Output<T> = MaybeUninit<T>;
type Vector<T> = [T; 3];

trait Float:
    From<f32>
    + Copy
    + PartialOrd
    + Add<Output = Self>
    + Sub<Output = Self>
    + Mul<Output = Self>
    + Div<Output = Self>
{
    fn f64(self) -> f64;
    fn from_f64(value: f64) -> Self;
    fn abs(self) -> Self;
    fn sqrt(self) -> Self;
    fn max(self, other: Self) -> Self;
    fn powf(self, exponent: Self) -> Self;
    fn mul_add(self, multiplier: Self, offset: Self) -> Self;
}

macro_rules! projection_float {
    ($type:ty) => {
        impl Float for $type {
            fn f64(self) -> f64 {
                f64::from(self)
            }
            fn from_f64(value: f64) -> Self {
                value as Self
            }
            fn abs(self) -> Self {
                self.abs()
            }
            fn sqrt(self) -> Self {
                self.sqrt()
            }
            fn max(self, other: Self) -> Self {
                self.max(other)
            }
            fn powf(self, exponent: Self) -> Self {
                self.powf(exponent)
            }
            fn mul_add(self, multiplier: Self, offset: Self) -> Self {
                self.mul_add(multiplier, offset)
            }
        }
    };
}

projection_float!(f32);
projection_float!(f64);

fn dot<T: Float>(a: Vector<T>, b: Vector<T>) -> T {
    (a[0] * b[0] + a[1] * b[1]) + a[2] * b[2]
}

fn unit<T: Float>(v: Vector<T>) -> Vector<T> {
    let length = dot(v, v).sqrt().max(T::from_f64(1e-20));
    v.map(|component| component / length)
}

fn rotation([x, y, z]: [f64; 3]) -> [Vector<f32>; 3] {
    let (sx, cx) = x.to_radians().sin_cos();
    let (sy, cy) = y.to_radians().sin_cos();
    let (sz, cz) = z.to_radians().sin_cos();
    [
        [cz * cy, cz * sy * sx - sz * cx, cz * sy * cx + sz * sx],
        [sz * cy, sz * sy * sx + cz * cx, sz * sy * cx - cz * sx],
        [-sy, cy * sx, cy * cx],
    ]
    .map(|row| row.map(|value| value as f32))
}

fn rotate<T: Float>([x, y, z]: Vector<T>, basis: &[Vector<T>; 3]) -> Vector<T> {
    std::array::from_fn(|i| z.mul_add(basis[2][i], y.mul_add(basis[1][i], x * basis[0][i])))
}

fn weights<T: Float>(normal: Vector<T>, exponent: Option<T>) -> Vector<T> {
    let [x, y, z] = normal.map(Float::abs);
    let Some(exponent) = exponent else {
        let axis = if x >= y && x >= z {
            0
        } else if y >= z {
            1
        } else {
            2
        };
        let mut w = [T::from(0.0); 3];
        w[axis] = T::from(1.0);
        return w;
    };
    let maximum = x.max(y).max(z).max(T::from_f64(1e-12));
    let w = [x, y, z].map(|component| {
        let ratio = component / maximum;
        if ratio == T::from(1.0) {
            return ratio;
        }
        // Fade grazing axes between one and two thirds of the best projected area.
        let distance = (T::from(3.0) * ratio - T::from(1.0)).max(T::from(0.0));
        if distance == T::from(0.0) {
            return distance;
        }
        let distance = if distance > T::from(1.0) {
            T::from(1.0)
        } else {
            distance
        };
        let confidence = distance * distance * (T::from(3.0) - T::from(2.0) * distance);
        ratio.powf(exponent) * confidence
    });
    let sum = ((w[0] + w[1]) + w[2]).max(T::from_f64(1e-12));
    w.map(|component| component / sum)
}

#[repr(C)]
pub struct TileInput {
    positions: *const c_void,
    owners: *const c_void,
    triangles: *const [Vector<f32>; 3],
    gradients: *const [Vector<f32>; 2],
    shading: *const [Vector<f32>; 3],
    tangents: *const c_void,
    handed: *const f32,
    ids: *const isize,
    points: usize,
    faces: usize,
    rows: usize,
    low: Vector<f32>,
    high: Vector<f32>,
    rotation: [f64; 3],
    scale: f64,
    blend: f64,
    wide_owners: bool,
    wide_positions: bool,
    wide_tangents: bool,
}

#[repr(C)]
#[derive(Clone, Copy, Default)]
struct Pixel<T> {
    coordinates: Vector<T>,
    normal: Vector<T>,
    weights: Vector<T>,
}

enum Owners<'a> {
    Narrow(&'a [i32]),
    Wide(&'a [i64]),
}

impl Owners<'_> {
    fn face(&self, id: usize) -> usize {
        match self {
            Self::Narrow(owners) => owners[id] as usize,
            Self::Wide(owners) => owners[id] as usize,
        }
    }
}

enum Tangents<'a> {
    Single(&'a [Vector<f32>]),
    Double(&'a [Vector<f64>]),
}

impl Tangents<'_> {
    fn at<T: Float>(&self, face: usize) -> Vector<T> {
        match self {
            Self::Single(input) => input[face].map(T::from),
            Self::Double(input) => input[face].map(T::from_f64),
        }
    }
}

struct NormalMap<'a, T> {
    tangents: Tangents<'a>,
    handed: &'a [f32],
    axes: &'a mut [Output<Vector<T>>],
    bitangents: &'a mut [Output<Vector<T>>],
    basis: [Vector<T>; 3],
}

fn orthogonal_tangent<T: Float>(tangent: Vector<T>, normal: Vector<T>) -> Vector<T> {
    let parallel = dot(tangent, normal);
    unit(std::array::from_fn(|i| tangent[i] - normal[i] * parallel))
}

fn rotated_bitangent<T: Float>([x, y, z]: Vector<T>, [a, b, c]: Vector<T>, handed: T) -> Vector<T> {
    [y * c - z * b, z * a - x * c, x * b - y * a].map(|part| part * handed)
}

unsafe fn tile<P: Float, T: Float + From<P>, const TRIPLANAR: bool>(
    source: &TileInput,
    pixels: *mut c_void,
    output_tangent: *mut c_void,
    output_bitangent: *mut c_void,
) -> bool {
    let (positions, owners, triangles, gradients, shading, ids, pixels) = unsafe {
        (
            from_raw_parts(source.positions.cast::<Vector<P>>(), source.points),
            if source.wide_owners {
                Owners::Wide(from_raw_parts(source.owners.cast(), source.points))
            } else {
                Owners::Narrow(from_raw_parts(source.owners.cast(), source.points))
            },
            from_raw_parts(source.triangles, source.faces),
            from_raw_parts(source.gradients, source.faces),
            from_raw_parts(source.shading, source.faces),
            from_raw_parts(source.ids, source.rows),
            from_raw_parts_mut(pixels.cast::<Output<Pixel<P>>>(), source.rows),
        )
    };
    let basis = rotation(source.rotation);
    let mut normal_map = (!source.tangents.is_null()).then(|| unsafe {
        NormalMap {
            tangents: if source.wide_tangents {
                Tangents::Double(from_raw_parts(source.tangents.cast(), source.faces))
            } else {
                Tangents::Single(from_raw_parts(source.tangents.cast(), source.faces))
            },
            handed: from_raw_parts(source.handed, source.faces),
            axes: from_raw_parts_mut(output_tangent.cast(), source.rows),
            bitangents: from_raw_parts_mut(output_bitangent.cast(), source.rows),
            basis: basis.map(|row| row.map(<T as From<f32>>::from)),
        }
    });
    let basis = basis.map(|row| row.map(P::from));
    let [low, high] = [source.low, source.high];
    let center: Vector<P> = std::array::from_fn(|i| P::from((high[i] + low[i]) * 0.5));
    let span = (0..3).map(|i| high[i] - low[i]).fold(0.0, f32::max);
    let divisor = if span >= 1e-12 {
        P::from(span * source.scale as f32)
    } else {
        // Preserve collapsed models' scale floor.
        P::from_f64(1e-12 * source.scale)
    };
    let exponent = (source.blend != 0.0).then(|| P::from_f64(1.0 / source.blend));

    for (row, (&id, pixel)) in ids.iter().zip(pixels).enumerate() {
        let id = id as usize;
        let Some(&point) = positions.get(id) else {
            return false;
        };
        let face = owners.face(id);
        if face >= triangles.len() {
            return false;
        }
        let coordinates = || {
            let local = std::array::from_fn(|i| point[i] - center[i]);
            rotate(local, &basis).map(|coordinate| coordinate / divisor)
        };
        // A wrap/warp projection samples a single plane. Without a normal
        // map it only uses position, but still validates the ID and owner.
        if !TRIPLANAR && normal_map.is_none() {
            pixel.write(Pixel {
                coordinates: coordinates(),
                normal: [P::from(0.0); 3],
                weights: [P::from(0.0); 3],
            });
            continue;
        }
        let delta = std::array::from_fn(|i| point[i] - P::from(triangles[face][0][i]));
        let [b, c] = gradients[face].map(|g| dot(g.map(P::from), delta));
        let a = (P::from(1.0) - b) - c;
        let [p, q, r] = shading[face];
        let normal = unit(std::array::from_fn(|i| {
            (P::from(p[i]) * a + P::from(q[i]) * b) + P::from(r[i]) * c
        }));
        let rotated = rotate(normal, &basis);
        pixel.write(Pixel {
            coordinates: coordinates(),
            normal: rotated,
            weights: if TRIPLANAR { weights(rotated, exponent) } else { [P::from(0.0); 3] },
        });
        if let Some(map) = &mut normal_map {
            let tangent =
                orthogonal_tangent(map.tangents.at(face), normal.map(<T as From<P>>::from));
            let tangent = rotate(tangent, &map.basis);
            let bitangent = rotated_bitangent(
                rotated.map(<T as From<P>>::from),
                tangent,
                <T as From<f32>>::from(map.handed[face]),
            );
            map.axes[row].write(tangent);
            map.bitangents[row].write(bitangent);
        }
    }
    true
}

/// Compute triplanar spot coordinates and weights for one tile.
/// # Safety
/// Owners and positions have points entries. ID and face indices are checked.
/// Triangles, gradients, shading and optional tangents and handedness have
/// faces entries. All outputs have rows entries and are disjoint. Tangent
/// output uses double precision when either positions or source tangents do.
#[no_mangle]
pub unsafe extern "C" fn arachne_project_fill_tile_v2(
    source: &TileInput,
    pixels: *mut c_void,
    tangent: *mut c_void,
    bitangent: *mut c_void,
) -> bool {
    unsafe { project::<true>(source, pixels, tangent, bitangent) }
}

// Same pointer and length requirements as arachne_project_fill_tile_v2.
// Non-triplanar outputs must pass through ProjectionSettings::remap.
unsafe fn project<const TRIPLANAR: bool>(
    source: &TileInput,
    pixels: *mut c_void,
    tangent: *mut c_void,
    bitangent: *mut c_void,
) -> bool {
    unsafe {
        if source.wide_positions {
            tile::<f64, f64, TRIPLANAR>(source, pixels, tangent, bitangent)
        } else if source.wide_tangents {
            tile::<f32, f64, TRIPLANAR>(source, pixels, tangent, bitangent)
        } else {
            tile::<f32, f32, TRIPLANAR>(source, pixels, tangent, bitangent)
        }
    }
}

#[repr(C)]
pub struct AxisOutput {
    ids: *mut Output<isize>,
    u: *mut Output<f64>,
    v: *mut Output<f64>,
    signs: *mut Output<f64>,
    strength: *mut c_void,
}

fn projected_row<T: Float>(pixel: &Pixel<T>, axis: usize) -> Option<([f64; 2], f64, T)> {
    let weight = pixel.weights[axis];
    if !(weight > T::from(0.0)) {
        return None;
    }
    let (a, b) = ((axis + 1) % 3, (axis + 2) % 3);
    let sign = if pixel.normal[axis] < T::from(0.0) {
        -1.0
    } else {
        1.0
    };
    Some((
        [
            0.5 + sign * pixel.coordinates[a].f64(),
            0.5 + pixel.coordinates[b].f64(),
        ],
        sign,
        weight,
    ))
}

unsafe fn axis_samples<T: Float>(
    pixels: *const c_void,
    rows: usize,
    axis: usize,
    output: &AxisOutput,
) -> usize {
    let (pixels, ids, u, v, signs, strength) = unsafe {
        (
            from_raw_parts(pixels.cast::<Pixel<T>>(), rows),
            from_raw_parts_mut(output.ids, rows),
            from_raw_parts_mut(output.u, rows),
            from_raw_parts_mut(output.v, rows),
            from_raw_parts_mut(output.signs, rows),
            from_raw_parts_mut(output.strength.cast::<Output<T>>(), rows),
        )
    };
    let mut out = 0;
    for (i, pixel) in pixels.iter().enumerate() {
        if let Some(([x, y], sign, weight)) = projected_row(pixel, axis) {
            ids[out].write(i as isize);
            u[out].write(x);
            v[out].write(y);
            signs[out].write(sign);
            strength[out].write(weight);
            out += 1;
        }
    }
    out
}

#[derive(Deserialize)]
pub(crate) struct ProjectionSettings {
    mode: curved::Mode,
    #[serde(default)]
    offset: [f64; 3],
    #[serde(default)]
    corners: [[f64; 2]; 4],
    #[serde(default)]
    bend: f64,
    rotation: [f64; 3],
    scale: f64,
    blend: f64,
}

enum ProjectedPixels {
    Single(Vec<Pixel<f32>>),
    Double(Vec<Pixel<f64>>),
}

enum Basis {
    Single([Vec<Vector<f32>>; 2]),
    Double([Vec<Vector<f64>>; 2]),
}

pub(crate) struct ProjectedTile {
    pixels: ProjectedPixels,
    basis: Option<Basis>,
}

enum Strength {
    Single(Vec<f32>),
    Double(Vec<f64>),
}

pub(crate) struct AxisSamples {
    pub(crate) rows: Vec<isize>,
    pub(crate) uv: Vec<[f64; 2]>,
    sign: Vec<f64>,
    strength: Strength,
}

impl ProjectedTile {
    pub(crate) fn new(
        atlas: &MaterialAtlas,
        mesh: &MaterialMesh,
        frames: &RegisteredFillFrames,
        ids: &[isize],
        settings: &ProjectionSettings,
        normals: bool,
    ) -> Result<Self, &'static str> {
        let view = frames.view();
        let geometry = atlas.geometry()?;
        let (positions, wide_positions) = geometry.positions.view();
        let (owners, wide_owners) = atlas.owner.view();
        if view.count != mesh.target.len() || (normals && view.tangents.is_null()) {
            return Err("三平面投影的三角面或 UV 切线数量无效");
        }
        let wide_tangents = normals && view.wide_tangents;
        let input = TileInput {
            positions,
            owners: owners.cast(),
            triangles: mesh.target.as_ptr(),
            gradients: view.gradients,
            shading: view.shading,
            tangents: if normals {
                view.tangents.cast()
            } else {
                std::ptr::null()
            },
            handed: view.handed,
            ids: ids.as_ptr(),
            points: atlas.allowed.len(),
            faces: view.count,
            rows: ids.len(),
            low: mesh.bounds[0],
            high: mesh.bounds[1],
            rotation: settings.rotation,
            scale: settings.scale,
            blend: settings.blend,
            wide_owners,
            wide_positions,
            wide_tangents,
        };
        let mut pixels = if wide_positions {
            ProjectedPixels::Double(vec![Pixel::default(); ids.len()])
        } else {
            ProjectedPixels::Single(vec![Pixel::default(); ids.len()])
        };
        let mut basis = normals.then(|| {
            if wide_positions || wide_tangents {
                Basis::Double(std::array::from_fn(|_| vec![[0.; 3]; ids.len()]))
            } else {
                Basis::Single(std::array::from_fn(|_| vec![[0.; 3]; ids.len()]))
            }
        });
        let output = match &mut pixels {
            ProjectedPixels::Single(pixels) => pixels.as_mut_ptr().cast(),
            ProjectedPixels::Double(pixels) => pixels.as_mut_ptr().cast(),
        };
        let [tangent, bitangent] = match &mut basis {
            Some(Basis::Single(basis)) => basis.each_mut().map(|rows| rows.as_mut_ptr().cast()),
            Some(Basis::Double(basis)) => basis.each_mut().map(|rows| rows.as_mut_ptr().cast()),
            None => [std::ptr::null_mut(); 2],
        };
        // The checked mesh, projection frames and atlas own every borrowed
        // table. The dispatch flags correspond to the allocated output types.
        let triplanar = settings.mode == curved::Mode::Triplanar;
        let valid = unsafe {
            if triplanar {
                project::<true>(&input, output, tangent, bitangent)
            } else {
                project::<false>(&input, output, tangent, bitangent)
            }
        };
        if !valid {
            return Err("三平面投影的原 UV 图集索引与登记三角面不一致");
        }
        if !triplanar {
            match &mut pixels {
                ProjectedPixels::Single(p) => settings.remap(p, &mut basis),
                ProjectedPixels::Double(p) => settings.remap(p, &mut basis),
            }
        } else if settings.offset != [0.;3] {
            match &mut pixels {
                ProjectedPixels::Single(p) => settings.translate(p),
                ProjectedPixels::Double(p) => settings.translate(p),
            }
        }
        Ok(Self { pixels, basis })
    }

    pub(crate) fn axis(&self, axis: usize) -> AxisSamples {
        let mut rows = Vec::new();
        let mut uv = Vec::new();
        let mut sign = Vec::new();
        macro_rules! collect {
            ($pixels:expr, $kind:ident) => {{
                let mut strength = Vec::new();
                for (row, pixel) in $pixels.iter().enumerate() {
                    if let Some((sample, facing, weight)) = projected_row(pixel, axis) {
                        rows.push(row as isize);
                        uv.push(sample);
                        sign.push(facing);
                        strength.push(weight);
                    }
                }
                Strength::$kind(strength)
            }};
        }
        let strength = match &self.pixels {
            ProjectedPixels::Single(pixels) => collect!(pixels, Single),
            ProjectedPixels::Double(pixels) => collect!(pixels, Double),
        };
        AxisSamples {
            rows,
            uv,
            sign,
            strength,
        }
    }

    pub(crate) fn accumulate<const C: usize>(
        &self,
        values: &mut [[f32; C]],
        axis: usize,
        field: impl Fn(usize, usize) -> f32,
        samples: &AxisSamples,
        alpha: Option<(&mut [f32], Samples<'_>)>,
        normal: bool,
    ) {
        let weight = match &samples.strength {
            Strength::Single(rows) => Samples::Single(rows),
            Strength::Double(rows) => Samples::Double(rows),
        };
        let basis = normal.then(|| {
            let [tangent, bitangent] = match self
                .basis
                .as_ref()
                .expect("normal projection has a tangent basis")
            {
                Basis::Single(basis) => basis
                    .each_ref()
                    .map(|rows| Samples::Single(rows.as_flattened())),
                Basis::Double(basis) => basis
                    .each_ref()
                    .map(|rows| Samples::Double(rows.as_flattened())),
            };
            PlaneBasis {
                first: (axis + 1) % 3,
                second: (axis + 2) % 3,
                sign: &samples.sign,
                tangent,
                bitangent,
            }
        });
        accumulate(values, &samples.rows, weight, field, alpha, basis);
    }
}

/// Compact a projected axis in traversal order.
/// # Safety
/// Input is a tile of rows Pixel values of the indicated precision. Outputs
/// have rows entries, are disjoint, and strength has the same precision.
#[no_mangle]
pub unsafe extern "C" fn arachne_fill_axis_samples_v2(
    pixels: *const c_void,
    rows: usize,
    axis: usize,
    wide: bool,
    output: &AxisOutput,
) -> usize {
    unsafe {
        if wide {
            axis_samples::<f64>(pixels, rows, axis, output)
        } else {
            axis_samples::<f32>(pixels, rows, axis, output)
        }
    }
}

#[test]
fn curved_tiles_keep_the_same_coordinates_and_tangent_frame_without_axis_weights() {
    let points = [[0.5_f32, -0.125, 0.7], [0., 0., 0.], [-0.4, 0.48, 0.2]];
    let owners = [0_i32, 0, 0];
    let ids = [2_isize, 1, 0, 1];
    let triangles = [[[0.; 3], [1., 0., 0.], [0., 1., 0.]]];
    let gradients = [[[1., 0., 0.], [0., 1., 0.]]];
    let shading = [[[0.75, 0., 1.], [0.01, 1., 0.1], [0.02, 0.4, 1.]]];
    let tangents = [[0.5_f32, 0.3, 0.2]];
    let handed = [-1.];
    let mut input = TileInput {
        positions: points.as_ptr().cast(), owners: owners.as_ptr().cast(),
        triangles: triangles.as_ptr(), shading: shading.as_ptr(), gradients: gradients.as_ptr(),
        tangents: std::ptr::null(), handed: handed.as_ptr(), ids: ids.as_ptr(),
        points: points.len(), faces: triangles.len(), rows: ids.len(),
        low: [-1.; 3], high: [1.; 3], scale: 0.57, rotation: [22., -16., 35.], blend: 0.8,
        wide_owners: false, wide_positions: false, wide_tangents: false,
    };
    for normals in [false, true] {
        if normals { input.tangents = tangents.as_ptr().cast(); }
        for mode in [curved::Mode::Cylindrical, curved::Mode::Spherical, curved::Mode::Warp] {
            let settings = ProjectionSettings {
                mode, scale: input.scale, rotation: input.rotation, blend: input.blend,
                offset: [0.05, -0.12, 0.19], corners: [[0.05, 0.13]; 4], bend: 0.3,
            };
            let render = |full| {
                let mut pixels = [Pixel::<f32>::default(); 4];
                let mut basis = normals.then(|| Basis::Single(std::array::from_fn(|_| vec![[0.; 3]; 4])));
                let [t, b] = match &mut basis {
                    Some(Basis::Single(v)) => v.each_mut().map(|rows| rows.as_mut_ptr().cast()),
                    _ => [std::ptr::null_mut(); 2],
                };
                let output = pixels.as_mut_ptr().cast();
                // The same checked single-precision buffers back both calls.
                assert!(unsafe {
                    if full { arachne_project_fill_tile_v2(&input, output, t, b) }
                    else { project::<false>(&input, output, t, b) }
                });
                settings.remap(&mut pixels, &mut basis);
                let axes = pixels.map(|p| std::array::from_fn::<_, 3, _>(|axis| projected_row(&p, axis)));
                (axes, match basis { Some(Basis::Single(v)) => Some(v), _ => None })
            };
            assert_eq!(render(false), render(true));
        }
    }
}
