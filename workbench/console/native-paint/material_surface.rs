//! Generate and transform material UVs and assemble the terminal PBR surface.

use crate::material_ramp::GraphSamples;
use std::ffi::c_void;
use std::mem::MaybeUninit;
use std::slice::{from_raw_parts, from_raw_parts_mut};

#[repr(C)]
#[derive(Clone, Copy)]
pub struct TopProjection {
    pub(crate) center: [f64; 3],
    pub(crate) right: [f64; 3],
    pub(crate) up: [f64; 3],
    pub(crate) span: f64,
    pub(crate) grazing: f64,
    pub(crate) view: i64,
    pub(crate) width: usize,
    pub(crate) height: usize,
    pub(crate) flip_u: bool,
    pub(crate) flip_v: bool,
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

pub(crate) fn project_top(
    camera: &TopProjection,
    owners: impl Iterator<Item = i64>,
    allowed: &[u8],
    choices: &[i64],
    score: impl Fn(usize) -> f64,
    point: impl Fn(usize) -> [f64; 3],
    [receiver, protected]: [&[u8]; 2],
    (valid, uv): (&mut [u8], &mut [[f32; 2]]),
) -> bool {
    for (row, ((owner, &allowed), (valid, uv))) in owners
        .zip(allowed)
        .zip(valid.iter_mut().zip(uv))
        .enumerate()
    {
        if allowed == 0 {
            continue;
        }
        let owner = owner as usize;
        let Some(&view) = choices.get(owner) else {
            return false;
        };
        if view != camera.view || !(score(owner) >= camera.grazing) {
            continue;
        }
        let [u, v] = top_coordinates(point(row), camera);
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
    let image_size = camera.width * camera.height;
    let (allowed, choices, receiver, protected) = unsafe {
        (from_raw_parts(source.allowed, source.texels), from_raw_parts(source.choices, source.faces),
         from_raw_parts(source.receiver, image_size), from_raw_parts(source.protected, image_size))
    };
    let mut camera = *camera;
    if source.scores.kind == 0 {
        camera.grazing = f64::from(camera.grazing as f32);
    }
    let point = |row| std::array::from_fn(|axis| unsafe {
        if source.xyz.kind == 0 {
            f64::from(source.xyz.sample::<f32>(row, axis))
        } else {
            source.xyz.sample::<f64>(row, axis)
        }
    });
    let score = |face| unsafe { source.scores.scalar_f64(face) };
    macro_rules! project {
        ($kind:ty) => {{
            let owners = unsafe { from_raw_parts(source.owners.cast::<$kind>(), source.texels) };
            project_top(&camera, owners.iter().copied().map(i64::from), allowed, choices,
                        score, point, [receiver, protected], (valid, uv))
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

#[repr(C)]
pub struct DecalMap {
    transform: LayerUv,
    width: usize,
    height: usize,
    bounds: [usize; 4],
    canvas: bool,
}

/// Prepare a planar decal at its saved size, rotation and mirroring.
///
/// # Safety
/// Origin and axes contain two finite f64 elements each. Dimensions and
/// scale are positive, and axes cannot be zero. Output is disjoint.
#[no_mangle]
pub unsafe extern "C" fn arachne_prepare_decal_map_v1(
    output: &mut MaybeUninit<DecalMap>,
    origin: &[f64; 2],
    axes: &[f64; 2],
    size: f64,
    degrees: f64,
    width: usize,
    height: usize,
    image_width: usize,
    image_height: usize,
    canvas: bool,
) {
    let amount = size / image_width.max(image_height) as f64;
    let scale = [
        (image_width as f64 * amount) * axes[0],
        (image_height as f64 * amount) * axes[1],
    ];
    let angle = degrees.to_radians();
    let (cos, sin) = (angle.cos(), angle.sin());
    let transform = LayerUv {
        origin: *origin,
        scale,
        offset: [0.0; 2],
        cos,
        sin,
    };
    let bounds = if canvas {
        let [x, y] = *origin;
        let y = 1.0 - y;
        let [w, h] = scale.map(|x| x.abs() * 0.5);
        let (c, s) = (cos.abs(), sin.abs());
        let (dx, dy) = (w * c + h * s, w * s + h * c);
        // Round outward before rejection by the transformed rectangle.
        let lower = |edge: f64, count: usize| (edge * count as f64 - 0.5).floor().max(0.0) as usize;
        let upper = |edge: f64, count: usize| {
            ((edge * count as f64 - 0.5).ceil() + 1.0).min(count as f64) as usize
        };
        [
            lower(x - dx, width),
            upper(x + dx, width),
            lower(y - dy, height),
            upper(y + dy, height),
        ]
    } else {
        [0, width, 0, height]
    };
    output.write(DecalMap {
        transform,
        width,
        height,
        bounds,
        canvas,
    });
}

fn compact_decal<T: Copy + PartialOrd + From<f32>>(
    ids: impl Iterator<Item = (usize, [T; 2])>,
    map: impl Fn([T; 2]) -> [T; 2],
    output_ids: &mut [MaybeUninit<isize>],
    u: &mut [MaybeUninit<T>],
    v: &mut [MaybeUninit<T>],
) -> usize {
    let interval = T::from(0.0)..=T::from(1.0);
    let mut used = 0;
    for (id, coords) in ids {
        let [x, y] = map(coords);
        if interval.contains(&x) && interval.contains(&y) {
            output_ids[used].write(id as isize);
            u[used].write(x);
            v[used].write(y);
            used += 1;
        }
    }
    used
}

/// Collect visible planar decal samples in atlas order, fusing the UV
/// transform with clipping and geometry coverage.
///
/// # Safety
/// Allowed covers width times height bytes. In fixed-top mode the original
/// projection buffers cover the same number of cells. Start and end are
/// ordered within the atlas. Disjoint outputs have end minus start rows,
/// using f64 coordinates for canvas decals and f32 for fixed-top decals.
#[no_mangle]
pub unsafe extern "C" fn arachne_collect_decal_samples_v1(
    plan: &DecalMap,
    allowed: *const u8,
    reference_valid: *const u8,
    reference_uv: *const [f32; 2],
    start: usize,
    end: usize,
    ids: *mut MaybeUninit<isize>,
    u: *mut c_void,
    v: *mut c_void,
) -> usize {
    if start == end {
        return 0;
    }
    let count = end - start;
    let allowed = unsafe { from_raw_parts(allowed.add(start), count) };
    let ids = unsafe { from_raw_parts_mut(ids, count) };
    let LayerUv {
        origin,
        scale,
        cos,
        sin,
        ..
    } = plan.transform;
    macro_rules! collect {
        ($kind:ty, $inputs:expr) => {{
            let [x0, y0] = origin.map(|x| x as $kind);
            let [sx, sy] = scale.map(|x| x as $kind);
            let (cos, sin) = (cos as $kind, sin as $kind);
            let (u, v) = unsafe {
                (
                    from_raw_parts_mut(u.cast::<MaybeUninit<$kind>>(), count),
                    from_raw_parts_mut(v.cast::<MaybeUninit<$kind>>(), count),
                )
            };
            compact_decal(
                $inputs,
                |[u, v]| {
                    let [x, y] = rotated_pair!(u - x0, v - y0, cos, sin);
                    [x / sx + 0.5, y / sy + 0.5]
                },
                ids,
                u,
                v,
            )
        }};
    }
    if plan.canvas {
        let [left, right, bottom, top] = plan.bounds;
        if left >= right {
            return 0;
        }
        let width = plan.width;
        let rows = (start / width).max(bottom)..((end - 1) / width + 1).min(top);
        let inputs = rows.flat_map(|row| {
            let first = row * width;
            let v = 1.0 - (row as f64 + 0.5) / plan.height as f64;
            ((first + left).max(start)..(first + right).min(end))
                .filter(|&id| allowed[id - start] != 0)
                .map(move |id| {
                    let u = ((id - first) as f64 + 0.5) / width as f64;
                    (id, [u, v])
                })
        });
        collect!(f64, inputs)
    } else {
        let (valid, uv) = unsafe {
            (
                from_raw_parts(reference_valid.add(start), count),
                from_raw_parts(reference_uv.add(start), count),
            )
        };
        let inputs = allowed.iter().zip(valid).zip(uv).enumerate().filter_map(
            |(i, ((&allowed, &valid), &uv))| {
                (allowed != 0 && valid != 0).then_some((start + i, uv))
            },
        );
        collect!(f32, inputs)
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
