//! Accumulate sampled triplanar fields in atlas coordinates.

use std::ffi::c_void;
use std::mem::MaybeUninit;
use std::slice::{from_raw_parts, from_raw_parts_mut};

type Vector = [f32; 3];
type Output<T> = MaybeUninit<T>;

fn dot(a: Vector, b: Vector) -> f32 {
    (a[0] * b[0] + a[1] * b[1]) + a[2] * b[2]
}

fn unit(a: Vector) -> Vector {
    let length = dot(a, a).sqrt().max(1e-20);
    a.map(|component| component / length)
}

type Triangle = [Vector; 3];
type FaceUv<T> = [[T; 2]; 3];

fn difference(a: Vector, b: Vector) -> Vector {
    std::array::from_fn(|c| a[c] - b[c])
}

fn cross([x, y, z]: Vector, [a, b, c]: Vector) -> Vector {
    [y * c - z * b, z * a - x * c, x * b - y * a]
}

#[repr(C)]
pub struct FillFaces {
    triangles: *const Triangle,
    normals: *const Vector,
    shading: *const c_void,
    uv: *const c_void,
    valid: *const u8,
    faces: usize,
    cached_faces: usize,
    wide_shading: bool,
    wide_uv: bool,
    selected_uv: bool,
}

#[repr(C)]
pub struct FillFrames {
    shading: *mut Output<Triangle>,
    gradients: *mut Output<[Vector; 2]>,
    tangents: *mut c_void,
    handed: *mut Output<f32>,
}

fn gradients([a, b, c]: Triangle) -> ([Vector; 2], [Vector; 2], Vector) {
    let edges = [difference(b, a), difference(c, a)];
    let face = cross(edges[0], edges[1]);
    let area = dot(face, face);
    let length = if area < 1e-30 { 1e-30 } else { area };
    let dual = face.map(|x| x / length);
    ([cross(edges[1], dual), cross(dual, edges[0])], edges, face)
}

macro_rules! tangent_frames {
    ($name:ident, $ty:ty) => {
        fn $name(
            edges: [Vector; 2],
            face: Vector,
            normal: Vector,
            uv: FaceUv<$ty>,
        ) -> ([$ty; 3], f32) {
            let [a, b, c] = uv;
            let [du, dv] = [b[0] - a[0], b[1] - a[1]];
            let [du2, dv2] = [c[0] - a[0], c[1] - a[1]];
            let det = du * dv2 - du2 * dv;
            let sign = if det == 0.0 {
                0.0
            } else if det.is_nan() {
                det
            } else {
                det.signum()
            };
            let [x, y, z] = std::array::from_fn::<_, 3, _>(|i| {
                (<$ty>::from(edges[0][i]) * dv2 - <$ty>::from(edges[1][i]) * dv) * sign
            });
            let length = ((x * x + y * y) + z * z).sqrt();
            let length = if length < 1e-20 { 1e-20 } else { length };
            let handedness = if <$ty>::from(dot(face, normal)) * det < 0.0 {
                -1.0
            } else {
                1.0
            };
            ([x / length, y / length, z / length], handedness)
        }
    };
}

tangent_frames!(tangent_frame32, f32);
tangent_frames!(tangent_frame64, f64);

/// Build cropped shading normals, barycentric gradients and optional tangent frames.
///
/// # Safety
/// Triangles, face normals and output frames are parallel arrays of faces rows.
/// Cache flags and shading contain cached_faces rows. Input UVs, when provided,
/// contain faces rows if already selected and cached_faces otherwise. The
/// wide flags describe the element precision of shading and UVs. Tangent
/// output uses the UV precision. All output buffers are disjoint from inputs.
#[no_mangle]
pub unsafe extern "C" fn arachne_prepare_fill_faces_v1(
    source: &FillFaces,
    output: &FillFrames,
) -> bool {
    let valid = unsafe { from_raw_parts(source.valid, source.cached_faces) };
    if valid.iter().filter(|&&used| used != 0).count() != source.faces {
        return false;
    }
    let selected = valid
        .iter()
        .enumerate()
        .filter_map(|(i, &used)| (used != 0).then_some(i));
    let triangles = unsafe { from_raw_parts(source.triangles, source.faces) };
    let shading = unsafe { from_raw_parts_mut(output.shading, source.faces) };
    let output_gradients = unsafe { from_raw_parts_mut(output.gradients, source.faces) };
    let normals =
        (!source.uv.is_null()).then(|| unsafe { from_raw_parts(source.normals, source.faces) });
    let input_shading =
        unsafe { Samples::borrow(source.shading, source.cached_faces * 9, source.wide_shading) };
    let uv_pointer = |cached, face| if source.selected_uv { face } else { cached };
    for (face, cached) in selected.enumerate() {
        shading[face].write(std::array::from_fn(|corner| {
            std::array::from_fn(|c| input_shading.at(cached * 9 + corner * 3 + c) as f32)
        }));
        let (grad, edges, normal) = gradients(triangles[face]);
        output_gradients[face].write(grad);
        if let Some(normals) = normals {
            let uv = uv_pointer(cached, face);
            // A legacy double-precision UV cache still produces double tangents,
            // even though the registered face positions are single precision.
            let handed = if source.wide_uv {
                let uv = unsafe { *source.uv.cast::<FaceUv<f64>>().add(uv) };
                let (value, handed) = tangent_frame64(edges, normal, normals[face], uv);
                unsafe { (*output.tangents.cast::<Output<[f64; 3]>>().add(face)).write(value) };
                handed
            } else {
                let uv = unsafe { *source.uv.cast::<FaceUv<f32>>().add(uv) };
                let (value, handed) = tangent_frame32(edges, normal, normals[face], uv);
                unsafe { (*output.tangents.cast::<Output<Vector>>().add(face)).write(value) };
                handed
            };
            unsafe { (*output.handed.add(face)).write(handed) };
        }
    }
    true
}

fn legacy_face_uv(
    glb: &[u8],
    nodes: &[i32],
    polygons: &[i32],
) -> Result<Vec<FaceUv<f32>>, &'static str> {
    use crate::registered_glb::RegisteredGlb;
    use std::collections::HashMap;

    let model = RegisteredGlb::parse_geometry(glb)?;
    let mut by_node = HashMap::<i32, Vec<usize>>::new();
    for (i, &node) in nodes.iter().enumerate() {
        by_node.entry(node).or_default().push(i);
    }
    for rows in by_node.values_mut() {
        rows.sort_unstable_by_key(|&row| polygons[row]);
    }
    let mut offsets = HashMap::<usize, i32>::new();
    let mut output = vec![[[0.0; 2]; 3]; nodes.len()];
    let mut resolved = 0;
    for part in &model.plan.primitives {
        let Some(rows) = by_node.get(&(part.node as i32)) else {
            continue;
        };
        let mesh = model.primitive(part)?;
        let start = offsets.entry(part.node).or_default();
        let end = *start + mesh.triangle_count() as i32;
        let selected = &rows[rows.partition_point(|&i| polygons[i] < *start)
            ..rows.partition_point(|&i| polygons[i] < end)];
        if !selected.is_empty() {
            let uv = mesh.uv.ok_or("旧表面缓存的登记三角面缺少原 UV")?;
            for &row in selected {
                let first = (polygons[row] - *start) as usize * 3;
                output[row] = std::array::from_fn(|corner| {
                    let index = mesh.indices.as_ref().map_or(first + corner, |indices| {
                        indices.vertex_index(first + corner).unwrap()
                    });
                    let [u, v] = uv.vector::<2>(index);
                    [u as f32, (1.0 - v) as f32]
                });
            }
            resolved += selected.len();
        }
        *start = end;
    }
    if resolved != nodes.len() {
        return Err("旧表面缓存与模型的原 UV 三角面不一致");
    }
    Ok(output)
}

/// Recover original per-corner UVs for a native GLB cache created before UVs
/// were stored with the shading normals. Polygon offsets are per instance.
///
/// # Safety
/// Path points to a NUL-terminated UTF-8 string. Nodes, polygons and UV output
/// contain count records each. The writable buffers are disjoint from inputs.
/// The caller zero-initializes the error buffer.
#[no_mangle]
pub unsafe extern "C" fn arachne_legacy_fill_face_uv_v1(
    path: *const std::ffi::c_char,
    nodes: *const i32,
    polygons: *const i32,
    count: usize,
    uv: *mut Output<FaceUv<f32>>,
    error: *mut u8,
    capacity: usize,
) -> bool {
    let (path, nodes, polygons) = unsafe {
        (
            std::ffi::CStr::from_ptr(path),
            from_raw_parts(nodes, count),
            from_raw_parts(polygons, count),
        )
    };
    let result = path
        .to_str()
        .map_err(|err| err.to_string())
        .and_then(|path| std::fs::read(path).map_err(|err| err.to_string()))
        .and_then(|bytes| legacy_face_uv(&bytes, nodes, polygons).map_err(str::to_owned));
    match result {
        Ok(values) => {
            for (out, value) in unsafe { from_raw_parts_mut(uv, count) }
                .iter_mut()
                .zip(values)
            {
                out.write(value);
            }
            true
        }
        Err(message) => {
            let length = message.len().min(capacity.saturating_sub(1));
            unsafe { from_raw_parts_mut(error, length) }
                .copy_from_slice(&message.as_bytes()[..length]);
            false
        }
    }
}

/// Gather the tile's points and interpolate its normal and original UV tangent.
/// # Safety
/// Source buffers contain the declared point and face counts. IDs index both
/// point buffers and their owners index the face buffers. Outputs cover count
/// vectors; tangent inputs and outputs can both be null. Buffers are disjoint.
#[no_mangle]
pub unsafe extern "C" fn arachne_fill_geometry_v1(
    positions: *const Vector, owners: *const i32, points: usize,
    triangles: *const [Vector; 3], gradients: *const [Vector; 2],
    shading: *const [Vector; 3], tangents: *const Vector, faces: usize,
    ids: *const isize, count: usize, center: *const Vector,
    local: *mut Output<Vector>, normals: *mut Output<Vector>, output_tangents: *mut Output<Vector>,
) {
    let (positions, owners, triangles, gradients, shading, ids, center, local, normals) = unsafe {
        (from_raw_parts(positions, points), from_raw_parts(owners, points),
         from_raw_parts(triangles, faces), from_raw_parts(gradients, faces),
         from_raw_parts(shading, faces), from_raw_parts(ids, count), *center,
         from_raw_parts_mut(local, count), from_raw_parts_mut(normals, count))
    };
    let mut tangents = (!tangents.is_null()).then(|| unsafe {
        (from_raw_parts(tangents, faces), from_raw_parts_mut(output_tangents, count))
    });
    for (i, &id) in ids.iter().enumerate() {
        let id = id as usize;
        let point = positions[id];
        let face = owners[id] as usize;
        let delta = std::array::from_fn(|c| point[c] - triangles[face][0][c]);
        let [db, dc] = gradients[face];
        let b = dot(db, delta);
        let c = dot(dc, delta);
        let a = (1.0 - b) - c;
        let [p, q, r] = shading[face];
        let n = unit(std::array::from_fn(|i| (p[i] * a + q[i] * b) + r[i] * c));
        local[i].write(std::array::from_fn(|c| point[c] - center[c]));
        normals[i].write(n);
        if let Some((faces, output)) = &mut tangents {
            let tangent = faces[face];
            let parallel = dot(tangent, n);
            output[i].write(unit(std::array::from_fn(|c| tangent[c] - n[c] * parallel)));
        }
    }
}

/// Prepare axis weights and the rotated bitangent for the tile.
/// # Safety
/// Normals and outputs cover count vectors. For normal maps, tangents and
/// bitangents cover count vectors, and owners for each ID index handedness.
/// For a hard projection confidence can be null. Buffers are disjoint.
#[no_mangle]
pub unsafe extern "C" fn arachne_fill_axis_weights_v1(
    normals: *const Vector, weights: *mut Output<Vector>, confidence: *mut Output<Vector>,
    count: usize, tangent: *const Vector, bitangent: *mut Output<Vector>,
    owners: *const i32, points: usize, ids: *const isize, handed: *const f32, faces: usize,
) {
    let (normals, weights) = unsafe { (from_raw_parts(normals, count), from_raw_parts_mut(weights, count)) };
    if confidence.is_null() {
        for (&n, output) in normals.iter().zip(weights) {
            let [x, y, z] = n.map(f32::abs);
            let axis = if x >= y && x >= z { 0 } else if y >= z { 1 } else { 2 };
            let mut weights = [0.0; 3];
            weights[axis] = 1.0;
            output.write(weights);
        }
    } else {
        let confidence = unsafe { from_raw_parts_mut(confidence, count) };
        for ((&n, output), confidence) in normals.iter().zip(weights).zip(confidence) {
            let [x, y, z] = n.map(f32::abs);
            let maximum = x.max(y).max(z).max(1e-12);
            let weights = [x, y, z].map(|component| component / maximum);
            confidence.write(weights.map(|w| {
                // Fade grazing projections between 1/3 and 2/3 of the best area.
                let distance = (3.0 * w - 1.0).clamp(0.0, 1.0);
                distance * distance * (3.0 - 2.0 * distance)
            }));
            output.write(weights);
        }
    }
    if !tangent.is_null() {
        let (tangents, bitangents, owners, ids, handed) = unsafe {
            (from_raw_parts(tangent, count), from_raw_parts_mut(bitangent, count),
             from_raw_parts(owners, points), from_raw_parts(ids, count), from_raw_parts(handed, faces))
        };
        for (i, output) in bitangents.iter_mut().enumerate() {
            let [x, y, z] = normals[i];
            let [a, b, c] = tangents[i];
            let sign = handed[owners[ids[i] as usize] as usize];
            output.write([(y * c - z * b) * sign, (z * a - x * c) * sign, (x * b - y * a) * sign]);
        }
    }
}

/// # Safety
/// Both buffers contain count initialized vectors. They do not overlap.
#[no_mangle]
pub unsafe extern "C" fn arachne_normalize_fill_weights_v1(
    weights: *mut Vector, confidence: *const Vector, count: usize,
) {
    let (weights, confidence) = unsafe { (from_raw_parts_mut(weights, count), from_raw_parts(confidence, count)) };
    for (weight, &[x, y, z]) in weights.iter_mut().zip(confidence) {
        let w = [weight[0] * x, weight[1] * y, weight[2] * z];
        let sum = ((w[0] + w[1]) + w[2]).max(1e-12);
        *weight = w.map(|component| component / sum);
    }
}

/// Compact one axis in traversal order and produce normalized texture UVs.
/// # Safety
/// Each input and output has rows entries, and all outputs are disjoint.
/// axis is 0 through 2. Only the returned prefix of the outputs is written.
#[no_mangle]
pub unsafe extern "C" fn arachne_fill_axis_samples_v1(
    normals: *const Vector, coordinates: *const Vector, weights: *const Vector, rows: usize, axis: usize,
    ids: *mut Output<isize>, u: *mut Output<f64>, v: *mut Output<f64>,
    signs: *mut Output<f64>, strength: *mut Output<f32>,
) -> usize {
    let (normals, coordinates, weights, ids, u, v, signs, strength) = unsafe {
        (from_raw_parts(normals, rows), from_raw_parts(coordinates, rows), from_raw_parts(weights, rows),
         from_raw_parts_mut(ids, rows), from_raw_parts_mut(u, rows), from_raw_parts_mut(v, rows),
         from_raw_parts_mut(signs, rows), from_raw_parts_mut(strength, rows))
    };
    let (a, b) = ((axis + 1) % 3, (axis + 2) % 3);
    let mut out = 0;
    for i in 0..rows {
        let weight = weights[i][axis];
        if weight > 0.0 {
            let sign = if normals[i][axis] < 0.0 { -1.0 } else { 1.0 };
            ids[out].write(i as isize);
            u[out].write(0.5 + sign * f64::from(coordinates[i][a]));
            v[out].write(0.5 + f64::from(coordinates[i][b]));
            signs[out].write(sign);
            strength[out].write(weight);
            out += 1;
        }
    }
    out
}

#[derive(Clone, Copy)]
enum Samples<'a> {
    Single(&'a [f32]),
    Double(&'a [f64]),
}

impl<'a> Samples<'a> {
    unsafe fn borrow(input: *const c_void, count: usize, double: bool) -> Self {
        if double {
            Self::Double(unsafe { from_raw_parts(input.cast(), count) })
        } else {
            Self::Single(unsafe { from_raw_parts(input.cast(), count) })
        }
    }

    fn at(self, i: usize) -> f64 {
        match self {
            Self::Single(row) => f64::from(row[i]),
            Self::Double(row) => row[i],
        }
    }

    fn double(self) -> bool {
        matches!(self, Self::Double(_))
    }

    fn multiply(self, i: usize, component: f32) -> f64 {
        match self {
            Self::Single(row) => f64::from(row[i] * component),
            Self::Double(row) => row[i] * f64::from(component),
        }
    }
}

struct PlaneBasis<'a> {
    first: usize,
    second: usize,
    sign: &'a [f64],
    tangent: Samples<'a>,
    bitangent: Samples<'a>,
}

fn accumulate<const CHANNELS: usize>(
    values: &mut [[f32; CHANNELS]], ids: &[isize], weight: Samples, field: Samples,
    mut alpha: Option<(&mut [f32], Samples)>, basis: Option<PlaneBasis>,
) {
    let wide = weight.double() || alpha.as_ref().is_some_and(|(_, a)| a.double());
    for (i, &row) in ids.iter().enumerate() {
        let row = row as usize;
        let mut strength = weight.at(i);
        if let Some((coverage, alpha)) = &mut alpha {
            strength *= alpha.at(i);
            coverage[row] = if wide {
                (f64::from(coverage[row]) + strength) as f32
            } else {
                strength = f64::from(strength as f32);
                coverage[row] + strength as f32
            };
        }
        if let Some(plane) = &basis {
            let [x, y, z] = std::array::from_fn(|c| field.at(i * 3 + c) as f32 * 2.0 - 1.0);
            let x = f64::from(x) * plane.sign[i];
            let rotate = |axis: Samples| x * axis.at(row * 3 + plane.first)
                + axis.multiply(row * 3 + plane.second, y);
            for (acc, sample) in values[row].iter_mut().zip([
                rotate(plane.tangent), rotate(plane.bitangent), f64::from(z),
            ]) {
                *acc = (f64::from(*acc) + sample * strength) as f32;
            }
        } else {
            for (c, acc) in values[row].iter_mut().enumerate() {
                let sample = field.at(i * CHANNELS + c) as f32;
                *acc = if wide {
                    (f64::from(*acc) + f64::from(sample) * strength) as f32
                } else {
                    *acc + sample * strength as f32
                };
            }
        }
    }
}

/// Add the next contributing axis to a channel's values and coverage.
/// # Safety
/// Values have rows entries with 1 or 3 components. IDs index those rows.
/// Samples cover count entries, with 1 or 3 components for field and one
/// otherwise. Set precision bits in weight, field, alpha, tangent, bitangent
/// order to indicate f64 rather than f32. Coverage is optional and disjoint;
/// with coverage present, alpha is also present. Normal slopes require a
/// sign per ID and two 3-component basis vectors per row. Axis is 0 to 2.
#[no_mangle]
pub unsafe extern "C" fn arachne_accumulate_fill_plane_v1(
    values: *mut f32, rows: usize, channels: usize, ids: *const isize, count: usize,
    weight: *const c_void, field: *const c_void, alpha: *const c_void, coverage: *mut f32,
    sign: *const f64, tangent: *const c_void, bitangent: *const c_void, axis: usize, precision: u8,
) {
    let double = |field: u8| precision & (1_u8 << field) != 0;
    let (ids, weight, field, alpha, basis) = unsafe {
        (
            from_raw_parts(ids, count),
            Samples::borrow(weight, count, double(0)),
            Samples::borrow(field, count * channels, double(1)),
            (!coverage.is_null()).then(|| (from_raw_parts_mut(coverage, rows), Samples::borrow(alpha, count, double(2)))),
            (!sign.is_null()).then(|| PlaneBasis {
                first: (axis + 1) % 3,
                second: (axis + 2) % 3,
                sign: from_raw_parts(sign, count),
                tangent: Samples::borrow(tangent, rows * 3, double(3)),
                bitangent: Samples::borrow(bitangent, rows * 3, double(4)),
            }),
        )
    };
    if channels == 1 {
        let values = unsafe { from_raw_parts_mut(values.cast::<[f32; 1]>(), rows) };
        accumulate(values, ids, weight, field, alpha, None);
    } else {
        let values = unsafe { from_raw_parts_mut(values.cast::<[f32; 3]>(), rows) };
        accumulate(values, ids, weight, field, alpha, basis);
    }
}

/// Finalize sampled color or tangent normals in place.
/// # Safety
/// Values have rows entries with 1 or 3 components. Coverage, if present,
/// has rows entries. Both buffers are initialized and disjoint. Normal
/// finalization requires 3 components.
#[no_mangle]
pub unsafe extern "C" fn arachne_finish_fill_plane_v1(
    values: *mut f32, coverage: *const f32, rows: usize, channels: usize, normal: bool,
) {
    let values = unsafe { from_raw_parts_mut(values, rows * channels) };
    if !coverage.is_null() {
        let coverage = unsafe { from_raw_parts(coverage, rows) };
        for (pixel, &alpha) in values.chunks_exact_mut(channels).zip(coverage) {
            if alpha > 0.0 {
                pixel.iter_mut().for_each(|c| *c /= alpha);
            }
        }
    }
    if normal {
        for pixel in values.chunks_exact_mut(3) {
            let [x, y, z] = [pixel[0], pixel[1], pixel[2]];
            let length = (x * x + y * y + z * z).sqrt().max(1e-20);
            pixel.iter_mut().for_each(|c| *c = *c / length * 0.5 + 0.5);
        }
    }
}
