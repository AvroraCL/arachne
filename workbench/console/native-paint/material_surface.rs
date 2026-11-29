//! Generate and transform material UVs and assemble the terminal PBR surface.

use crate::material_ramp::GraphSamples;
use std::ffi::c_void;
use std::mem::MaybeUninit;
use std::slice::{from_raw_parts, from_raw_parts_mut};

#[repr(C)]
pub struct TopProjection {
    center: [f64; 3],
    right: [f64; 3],
    up: [f64; 3],
    span: f64,
    grazing: f64,
    view: i64,
    width: usize,
    height: usize,
    flip_u: bool,
    flip_v: bool,
}

#[repr(C)]
pub struct TopAtlasSources {
    xyz: GraphSamples,
    scores: GraphSamples,
    owners: *const c_void,
    allowed: *const u8,
    choices: *const i64,
    receiver: *const u8,
    protected: *const u8,
    faces: usize,
    texels: usize,
    wide_owners: bool,
}

fn top_coordinates(position: [f64; 3], camera: &TopProjection) -> [f64; 2] {
    let local = std::array::from_fn(|axis| position[axis] - camera.center[axis]);
    let u = crate::mesh_vectors::dot(local, camera.right) / camera.span + 0.5;
    let v = crate::mesh_vectors::dot(local, camera.up) / camera.span + 0.5;
    [
        if camera.flip_u { 1.0 - u } else { u },
        if camera.flip_v { v } else { 1.0 - v },
    ]
}

fn project_top<const WIDE: bool>(
    source: &TopAtlasSources,
    camera: &TopProjection,
    owners: impl Iterator<Item = i64>,
    valid: &mut [u8],
    uv: &mut [[f32; 2]],
) -> bool {
    let pixels = camera.width * camera.height;
    let (receiver, protected, choice, allowed) = unsafe {
        (
            from_raw_parts(source.receiver, pixels),
            from_raw_parts(source.protected, pixels),
            from_raw_parts(source.choices, source.faces),
            from_raw_parts(source.allowed, source.texels),
        )
    };
    let cutoff = if source.scores.kind == 0 {
        f64::from(camera.grazing as f32)
    } else {
        camera.grazing
    };
    for (row, ((owner, &allowed), (valid, uv))) in owners
        .zip(allowed)
        .zip(valid.iter_mut().zip(uv))
        .enumerate()
    {
        if allowed == 0 {
            continue;
        }
        let owner = owner as usize;
        let Some(&view) = choice.get(owner) else {
            return false;
        };
        if view != camera.view || !(unsafe { source.scores.scalar_f64(owner) } >= cutoff) {
            continue;
        }

        let point = std::array::from_fn(|axis| unsafe {
            if WIDE {
                source.xyz.sample::<f64>(row, axis)
            } else {
                f64::from(source.xyz.sample::<f32>(row, axis))
            }
        });
        let [u, v] = top_coordinates(point, camera);
        if !(0.0..=1.0).contains(&u) || !(0.0..=1.0).contains(&v) {
            continue;
        }

        // The old top mask uses floor-based pixel addressing, including both
        // ends of the normalized interval.
        let x = (u * (camera.width - 1) as f64) as usize;
        let y = (v * (camera.height - 1) as f64) as usize;
        let i = y * camera.width + x;
        if receiver[i] > 127 && protected[i] <= 127 {
            *valid = 1;
            *uv = [u as f32, v as f32];
        }
    }
    true
}

/// Build the old fixed-top coverage and UV atlas in one traversal.
///
/// # Safety
/// Source atlas buffers have texels entries and face metadata has faces
/// entries. Scores are a strided f32/f64 view of one column. Positions are
/// strided f32/f64 triples. The masks span positive width times height.
/// Output flags and UVs contain texels initialized zero entries and are
/// disjoint from the source and one another.
#[no_mangle]
pub unsafe extern "C" fn arachne_project_legacy_top_v1(
    source: &TopAtlasSources,
    camera: &TopProjection,
    valid: *mut u8,
    uv: *mut [f32; 2],
) -> bool {
    let (valid, uv) = unsafe {
        (
            from_raw_parts_mut(valid, source.texels),
            from_raw_parts_mut(uv, source.texels),
        )
    };
    macro_rules! project {
        ($kind:ty) => {{
            let owners = unsafe { from_raw_parts(source.owners.cast::<$kind>(), source.texels) };
            let owners = owners.iter().copied().map(i64::from);
            if source.xyz.kind == 0 {
                project_top::<false>(source, camera, owners, valid, uv)
            } else {
                project_top::<true>(source, camera, owners, valid, uv)
            }
        }};
    }
    if source.wide_owners {
        project!(i64)
    } else {
        project!(i32)
    }
}

fn texel_uv(index: i64, width: i64, height: i64, centers: bool) -> [f64; 2] {
    let column = index.rem_euclid(width) as f64;
    let row = index.div_euclid(width) as f64;
    if centers {
        [(column + 0.5) / width as f64, (row + 0.5) / height as f64]
    } else {
        [column / (width - 1) as f64, row / (height - 1) as f64]
    }
}

/// # Safety
/// The input and output are disjoint, aligned and valid for count elements.
/// Dimensions are positive.
#[no_mangle]
pub unsafe extern "C" fn arachne_material_texel_uvs_v1(
    indices: *const i64,
    count: usize,
    width: i64,
    height: i64,
    output: *mut MaybeUninit<[f64; 2]>,
) {
    let (indices, output) = unsafe { (from_raw_parts(indices, count), from_raw_parts_mut(output, count)) };
    for (&index, pixel) in indices.iter().zip(output) {
        pixel.write(texel_uv(index, width, height, true));
    }
}

/// Write planar layer UVs, with V measured from the top of the texture.
///
/// # Safety
/// IDs has count i32 or i64 elements according to wide. U and V are disjoint
/// aligned output slices of count elements. Edge coordinates require both
/// dimensions to be larger than one.
#[no_mangle]
pub unsafe extern "C" fn arachne_material_atlas_uvs_v1(
    ids: *const c_void, count: usize, wide: bool, width: i64, height: i64, centers: bool,
    u: *mut MaybeUninit<f64>, v: *mut MaybeUninit<f64>,
) {
    let (u, v) = unsafe { (from_raw_parts_mut(u, count), from_raw_parts_mut(v, count)) };
    macro_rules! coordinates {
        ($kind:ty) => {{
            let ids = unsafe { from_raw_parts(ids.cast::<$kind>(), count) };
            for ((&id, u), v) in ids.iter().zip(u).zip(v) {
                let [x, y] = texel_uv(i64::from(id), width, height, centers);
                u.write(x);
                v.write(1.0 - y);
            }
        }};
    }
    if wide { coordinates!(i64) } else { coordinates!(i32) }
}

#[repr(C)]
pub struct LayerUv {
    origin: [f64; 2],
    scale: [f64; 2],
    offset: [f64; 2],
    cos: f64,
    sin: f64,
}

macro_rules! rotated_pair {
    ($x:expr, $y:expr, $cos:expr, $sin:expr) => {
        [$x * $cos + $y * $sin, -$x * $sin + $y * $cos]
    }
}

/// Transform layer UVs for either a bounded decal or a repeating texture.
///
/// # Safety
/// Axes are descriptors for count aligned f32 or f64 samples (same precision),
/// and u/v each have count writable disjoint outputs of that precision.
#[no_mangle]
pub unsafe extern "C" fn arachne_material_layer_uv_v1(
    axes: &[GraphSamples; 2], count: usize, transform: &LayerUv, decal: bool,
    u: *mut c_void, v: *mut c_void,
) {
    macro_rules! map {
        ($kind:ty, $decal:expr) => {{
            let [x0, y0] = transform.origin.map(|x| x as $kind);
            let [sx, sy] = transform.scale.map(|x| x as $kind);
            let [ox, oy] = transform.offset.map(|x| x as $kind);
            let (cos, sin) = (transform.cos as $kind, transform.sin as $kind);
            let (u, v) = unsafe {
                (from_raw_parts_mut(u.cast::<MaybeUninit<$kind>>(), count),
                 from_raw_parts_mut(v.cast::<MaybeUninit<$kind>>(), count))
            };
            for (row, (u, v)) in u.iter_mut().zip(v).enumerate() {
                let x = unsafe { axes[0].sample::<$kind>(row, 0) } - x0;
                let y = unsafe { axes[1].sample::<$kind>(row, 0) } - y0;
                let [x, y] = rotated_pair!(x, y, cos, sin);
                if $decal {
                    u.write(x / sx + 0.5);
                    v.write(y / sy + 0.5);
                } else {
                    u.write(x * sx + 0.5 + ox);
                    v.write(y * sy + 0.5 + oy);
                }
            }
        }};
    }
    match (axes[0].kind, decal) {
        (0, true) => map!(f32, true),
        (0, false) => map!(f32, false),
        (_, true) => map!(f64, true),
        (_, false) => map!(f64, false),
    }
}

/// Rotate the XY components of an encoded tangent-space normal map.
///
/// # Safety
/// Input describes count aligned f32/f64 triples. Output has count separate
/// aligned triples of the same precision and does not overlap the input.
#[no_mangle]
pub unsafe extern "C" fn arachne_material_normal_uv_v1(
    input: &GraphSamples, count: usize, cos: f64, sin: f64, output: *mut c_void,
) {
    macro_rules! rotate {
        ($kind:ty) => {{
            let output = unsafe { from_raw_parts_mut(output.cast::<MaybeUninit<[$kind; 3]>>(), count) };
            let (cos, sin) = (cos as $kind, sin as $kind);
            for (row, destination) in output.iter_mut().enumerate() {
                let x = unsafe { input.sample::<$kind>(row, 0) } - 0.5;
                let y = unsafe { input.sample::<$kind>(row, 1) } - 0.5;
                let z = unsafe { input.sample::<$kind>(row, 2) };
                let [x, y] = rotated_pair!(x, y, cos, sin);
                destination.write([x + 0.5, y + 0.5, z]);
            }
        }};
    }
    if input.kind == 0 { rotate!(f32) } else { rotate!(f64) }
}

/// Apply the material mapping node's scale, rotation and offset to a UV tile.
///
/// # Safety
/// The input describes count aligned pairs in f32 or f64. The output has
/// count aligned pairs in f64 and does not overlap the input.
#[no_mangle]
pub unsafe extern "C" fn arachne_material_map_uvs_v1(
    input: &GraphSamples,
    count: usize,
    scale: f64,
    degrees: f64,
    offset_u: f64,
    offset_v: f64,
    output: *mut MaybeUninit<[f64; 2]>,
) {
    let (sin, cos) = (degrees * std::f64::consts::PI / 180.0).sin_cos();
    let output = unsafe { from_raw_parts_mut(output, count) };
    let transform = |u: f64, v: f64| {
        [u * cos + v * -sin + offset_u, u * sin + v * cos + offset_v]
    };
    if input.kind == 0 {
        // The Python node scaled f32 inputs before promoting for rotation.
        let scale = scale as f32;
        for (row, destination) in output.iter_mut().enumerate() {
            let u = unsafe { input.sample::<f32>(row, 0) } * scale;
            let v = unsafe { input.sample::<f32>(row, 1) } * scale;
            destination.write(transform(u.into(), v.into()));
        }
    } else {
        for (row, destination) in output.iter_mut().enumerate() {
            let u = unsafe { input.sample::<f64>(row, 0) } * scale;
            let v = unsafe { input.sample::<f64>(row, 1) } * scale;
            destination.write(transform(u, v));
        }
    }
}

#[repr(C)]
pub struct SurfaceInput {
    pub(crate) samples: GraphSamples,
    pub(crate) components: usize,
}

fn write_surface<F>(
    inputs: &[SurfaceInput],
    pixels: &mut [MaybeUninit<F>],
    width: usize,
    write: impl Fn(&GraphSamples, usize, usize) -> F,
) {
    let mut offset = 0;
    for input in inputs {
        for channel in 0..input.components {
            let column = offset + channel;
            for (row, pixel) in pixels.chunks_exact_mut(width).enumerate() {
                pixel[column].write(write(&input.samples, row, channel));
            }
        }
        offset += input.components;
    }
}

/// Pack the connected input channels and clamp the terminal surface in one pass.
///
/// # Safety
/// Each input describes a readable, aligned strided field of the specified
/// scalar type (f32, f64 or i64), including zero strides for broadcasts. Their
/// component counts sum to width. Output contains count * width values of
/// the specified precision, aligned and disjoint from all input fields.
#[no_mangle]
pub unsafe extern "C" fn arachne_material_surface_v1(
    inputs: *const SurfaceInput,
    input_count: usize,
    count: usize,
    width: usize,
    output: *mut c_void,
    wide: bool,
) {
    let inputs = unsafe { from_raw_parts(inputs, input_count) };
    macro_rules! pack {
        ($kind:ty) => {{
            let pixels = unsafe { from_raw_parts_mut(output.cast::<MaybeUninit<$kind>>(), count * width) };
            write_surface(inputs, pixels, width, |samples, row, channel| {
                let value = unsafe {
                    match samples.kind {
                        0 => samples.sample::<f32>(row, channel) as $kind,
                        1 => samples.sample::<f64>(row, channel) as $kind,
                        _ => samples.sample::<i64>(row, channel) as $kind,
                    }
                };
                if value.is_nan() { 0.0 } else { value.clamp(0.0, 1.0) }
            })
        }};
    }
    if wide { pack!(f64) } else { pack!(f32) }
}
