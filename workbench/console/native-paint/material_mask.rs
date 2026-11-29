//! Model-space generators for editable material masks.

use crate::material_ramp::GraphSamples;
use std::collections::HashMap;
use std::ffi::c_void;
use std::mem::MaybeUninit;
use std::slice::{from_raw_parts, from_raw_parts_mut};

fn smooth(value: f32) -> f32 {
    let value = value.clamp(0.0, 1.0);
    value * value * (3.0 - 2.0 * value)
}

fn gather_tile<I: Copy + Into<i64>, T: Copy>(
    ids: &[I], coverage: &[T], allowed: &[u8], eligible: &mut [MaybeUninit<u8>],
    selected: &mut [MaybeUninit<I>], values: &mut [MaybeUninit<T>],
) -> usize {
    let mut used = 0;
    for ((&id, &value), flag) in ids.iter().zip(coverage).zip(eligible) {
        let idx = id.into();
        // Match NumPy indexing, including negative indices into the atlas.
        let idx = if idx < 0 { idx + allowed.len() as i64 } else { idx };
        let Some(&valid) = allowed.get(idx as usize) else { return usize::MAX };
        flag.write(u8::from(valid != 0));
        if valid != 0 {
            selected[used].write(id);
            values[used].write(value);
            used += 1;
        }
    }
    used
}

/// Gather the coverage and atlas IDs that participate in a mask effect tile.
///
/// # Safety
/// Allowed holds atlas_count bytes. IDs and coverage each hold count elements
/// of the indicated precision. The three separate, aligned outputs have count
/// slots each. Only the first returned number of selected IDs and values is
/// initialized. An out-of-range atlas index returns usize::MAX.
#[no_mangle]
pub unsafe extern "C" fn arachne_gather_material_mask_tile_v1(
    ids: *const c_void, wide_ids: bool, coverage: *const c_void, wide_values: bool,
    count: usize, allowed: *const u8, atlas_count: usize, eligible: *mut MaybeUninit<u8>,
    selected: *mut c_void, values: *mut c_void,
) -> usize {
    let allowed = unsafe { from_raw_parts(allowed, atlas_count) };
    let eligible = unsafe { from_raw_parts_mut(eligible, count) };
    macro_rules! gather {
        ($id:ty, $value:ty) => {{
            let (ids, coverage, selected, values) = unsafe {
                (from_raw_parts(ids.cast::<$id>(), count), from_raw_parts(coverage.cast::<$value>(), count),
                 from_raw_parts_mut(selected.cast::<MaybeUninit<$id>>(), count),
                 from_raw_parts_mut(values.cast::<MaybeUninit<$value>>(), count))
            };
            gather_tile(ids, coverage, allowed, eligible, selected, values)
        }};
    }
    match (wide_ids, wide_values) {
        (false, false) => gather!(i32, f32),
        (false, true) => gather!(i32, f64),
        (true, false) => gather!(i64, f32),
        (true, true) => gather!(i64, f64),
    }
}

/// Scatter a compact tile back into coverage and clear unpaintable texels for
/// generated masks. Ordinary masks retain coverage outside the geometry.
///
/// # Safety
/// Coverage, eligibility and values are disjoint and aligned. Coverage and
/// eligibility have count entries. Values has one entry per enabled flag.
#[no_mangle]
pub unsafe extern "C" fn arachne_restore_material_mask_tile_v1(
    coverage: *mut c_void, wide: bool, count: usize, eligible: *const u8,
    values: &GraphSamples, clear: bool,
) {
    let eligible = unsafe { from_raw_parts(eligible, count) };
    macro_rules! restore {
        ($kind:ty, $value:expr) => {{
            let coverage = unsafe { from_raw_parts_mut(coverage.cast::<$kind>(), count) };
            let mut row = 0;
            for (value, &flag) in coverage.iter_mut().zip(eligible) {
                if flag != 0 {
                    *value = $value(row);
                    row += 1;
                } else if clear {
                    *value = 0.0;
                }
            }
        }};
    }
    if wide {
        restore!(f64, |row| unsafe { values.scalar_f64(row) });
    } else if values.kind == 0 {
        restore!(f32, |row| unsafe { values.sample::<f32>(row, 0) });
    } else {
        restore!(f32, |row| unsafe { values.sample::<f64>(row, 0) as f32 });
    }
}

const REPLACE: u8 = 0;
const MULTIPLY: u8 = 1;
const ADD: u8 = 2;
const SUBTRACT: u8 = 3;
const MAXIMUM: u8 = 4;
const MINIMUM: u8 = 5;

macro_rules! mask_blend {
    ($name:ident, $kind:ty) => {
        fn $name<const MODE: u8>(a: $kind, b: $kind) -> Option<$kind> {
            if matches!(MODE, MAXIMUM | MINIMUM) && a == 0.0 && b == 0.0
                && a.is_sign_negative() != b.is_sign_negative()
            {
                // The NumPy scalar and SIMD paths can select different zero signs.
                return None;
            }
            Some(match MODE {
                REPLACE => b,
                MULTIPLY => a * b,
                ADD => {
                    let sum = a + b;
                    if sum > 1.0 { 1.0 } else { sum }
                }
                SUBTRACT => {
                    let difference = a - b;
                    if difference == 0.0 && difference.is_sign_negative() {
                        return None;
                    }
                    if difference < 0.0 { 0.0 } else { difference }
                }
                MAXIMUM => if a.is_nan() || a > b { a } else { b },
                MINIMUM => if a.is_nan() || a < b { a } else { b },
                _ => unreachable!(),
            })
        }
    };
}

mask_blend!(blend_f32, f32);
mask_blend!(blend_f64, f64);

unsafe fn compose_mask<const MODE: u8>(
    previous: &GraphSamples, value: Option<&GraphSamples>, count: usize,
    opacity: f64, preweighted: bool, output: *mut c_void,
) -> bool {
    let inverse = 1.0 - opacity;
    let amount = if preweighted { 1.0 } else { opacity };
    let previous_wide = previous.kind == 1;
    let value_wide = value.is_some_and(|value| value.kind == 1);
    if !previous_wide && !value_wide {
        let (inverse, amount) = (inverse as f32, amount as f32);
        let output = unsafe { from_raw_parts_mut(output.cast::<MaybeUninit<f32>>(), count) };
        for (row, result) in output.iter_mut().enumerate() {
            let a = unsafe { previous.sample::<f32>(row, 0) };
            let b = value.map_or_else(|| 1.0 - a, |value| unsafe { value.sample::<f32>(row, 0) });
            let Some(blended) = blend_f32::<MODE>(a, b) else { return false };
            result.write(a * inverse + blended * amount);
        }
    } else {
        let output = unsafe { from_raw_parts_mut(output.cast::<MaybeUninit<f64>>(), count) };
        for (row, result) in output.iter_mut().enumerate() {
            let a = unsafe { previous.scalar_f64(row) };
            let b = value.map_or_else(|| 1.0 - a, |value| unsafe { value.scalar_f64(row) });
            let Some(blended) = blend_f64::<MODE>(a, b) else { return false };
            // Preserve each NumPy product's precision before the final addition.
            let left = if previous_wide { a * inverse } else { f64::from(a as f32 * inverse as f32) };
            let right = if MODE == REPLACE && !value_wide && value.is_some() {
                f64::from(blended as f32 * amount as f32)
            } else {
                blended * amount
            };
            result.write(left + right);
        }
    }
    true
}

/// Combine one effect with the current tile. A null value denotes inversion.
///
/// # Safety
/// Inputs describe aligned f32/f64 scalars or strided arrays. Output has count
/// disjoint slots in the widest input precision. Mode is in [0, 5].
#[no_mangle]
pub unsafe extern "C" fn arachne_material_mask_blend_v1(
    previous: &GraphSamples, value: *const GraphSamples, count: usize,
    opacity: f64, preweighted: bool, mode: u8, output: *mut c_void,
) -> bool {
    let value = unsafe { value.as_ref() };
    macro_rules! compose {
        ($mode:ident) => { unsafe { compose_mask::<$mode>(previous, value, count, opacity, preweighted, output) } };
    }
    match mode {
        REPLACE => compose!(REPLACE),
        MULTIPLY => compose!(MULTIPLY),
        ADD => compose!(ADD),
        SUBTRACT => compose!(SUBTRACT),
        MAXIMUM => compose!(MAXIMUM),
        MINIMUM => compose!(MINIMUM),
        _ => unreachable!(),
    }
}

/// Remap a coverage tile through its black point, white point and gamma.
///
/// # Safety
/// Coverage describes count readable f32/f64 values. Output has count
/// aligned writable values of the same precision, disjoint from coverage.
#[no_mangle]
pub unsafe extern "C" fn arachne_material_mask_levels_v1(
    coverage: &GraphSamples, count: usize, black: f64, span: f64, power: f64, output: *mut c_void,
) {
    macro_rules! levels {
        ($kind:ty) => {{
            let output = unsafe { from_raw_parts_mut(output.cast::<MaybeUninit<$kind>>(), count) };
            let (black, span, power) = (black as $kind, span as $kind, power as $kind);
            for (row, result) in output.iter_mut().enumerate() {
                let sample = unsafe { coverage.sample::<$kind>(row, 0) };
                let linear = ((sample - black) / span).clamp(0.0, 1.0);
                // Match NumPy's scalar-exponent shortcuts before its general power path.
                let value = match power {
                    0.5 => linear.sqrt(),
                    1.0 => linear,
                    2.0 => linear * linear,
                    _ => linear.powf(power),
                };
                result.write(value);
            }
        }};
    }
    if coverage.kind == 0 { levels!(f32) } else { levels!(f64) }
}

unsafe fn read_owner(owners: *const c_void, wide: bool, index: usize) -> usize {
    let value = unsafe {
        if wide { *owners.cast::<i64>().add(index) }
        else { i64::from(*owners.cast::<i32>().add(index)) }
    };
    value as usize
}

/// Sample height or facing and evaluate the authored transition in one pass.
///
/// # Safety
/// Source describes source_count f32 triples. If present, owners describes
/// atlas_count i32/i64 entries. Otherwise atlas_count equals source_count.
/// IDs and disjoint output each have count entries, and axis is in [0, 2].
#[no_mangle]
pub unsafe extern "C" fn arachne_material_mask_geometry_v1(
    source: &GraphSamples, source_count: usize, owners: *const c_void, wide: bool, atlas_count: usize,
    ids: *const isize, count: usize, axis: u8, reverse: bool, low: f32, span: f32,
    center: f32, feather: f32, output: *mut MaybeUninit<f32>,
) -> bool {
    let (ids, output) = unsafe { (from_raw_parts(ids, count), from_raw_parts_mut(output, count)) };
    let facing = !owners.is_null();
    for (&id, result) in ids.iter().zip(output) {
        let id = id as usize;
        if id >= atlas_count {
            return false;
        }
        let row = if facing { unsafe { read_owner(owners, wide, id) } } else { id };
        if row >= source_count {
            return false;
        }
        let sample = unsafe { source.sample::<f32>(row, usize::from(axis)) };
        let value = if facing { (sample + 1.0) * 0.5 } else { (sample - low) / span };
        let value = if reverse { 1.0 - value } else { value };
        result.write(smooth((value - center) / feather + 0.5));
    }
    true
}

fn hash_cell(x: u32, y: u32, z: u32, seed: u32) -> f32 {
    let hash = x.wrapping_mul(374761393)
        ^ y.wrapping_mul(668265263)
        ^ z.wrapping_mul(2246822519)
        ^ seed;
    let hash = (hash ^ (hash >> 13)).wrapping_mul(1274126177);
    ((hash ^ (hash >> 16)) >> 8) as f32 / 16777215.0
}

fn noise(coordinates: [f32; 3], seed: u32) -> Option<f32> {
    let cells = coordinates.map(f32::floor);
    // NumPy's float-to-unsigned cast for negative and overflow values
    // depends on the platform and input layout.
    if !cells.iter().all(|cell| (0.0..4294967296.0).contains(cell)) {
        return None;
    }
    let [x, y, z] = cells.map(|cell| cell as u32);
    let factors = std::array::from_fn::<_, 3, _>(|axis| smooth(coordinates[axis] - cells[axis]));
    let weights = factors.map(|value| [1.0 - value, value]);
    let mut total = 0.0;
    // Match the authored summation order and rounding at each corner.
    for (dx, wx) in weights[0].into_iter().enumerate() {
        for (dy, wy) in weights[1].into_iter().enumerate() {
            for (dz, wz) in weights[2].into_iter().enumerate() {
                let value = hash_cell(x.wrapping_add(dx as u32), y.wrapping_add(dy as u32),
                                      z.wrapping_add(dz as u32), seed);
                total += wx * wy * wz * value;
            }
        }
    }
    Some(total)
}

/// Generate a batch of surface-noise mask samples.
///
/// # Safety
/// Points describe point_count aligned, initialized f32 triples. IDs and
/// output have count entries, low has three f32 values, and the output does
/// not alias the inputs. A false return leaves the output partially written.
#[no_mangle]
pub unsafe extern "C" fn arachne_surface_mask_noise_v1(
    points: &GraphSamples,
    point_count: usize,
    ids: *const isize,
    count: usize,
    low: &[f32; 3],
    scale: f32,
    threshold: f32,
    softness: f32,
    seed: u32,
    output: *mut MaybeUninit<f32>,
) -> bool {
    let (ids, output) = unsafe { (from_raw_parts(ids, count), from_raw_parts_mut(output, count)) };
    for (&index, destination) in ids.iter().zip(output) {
        if (index as usize) >= point_count {
            return false;
        }
        let coordinates = std::array::from_fn(|axis| {
            let point = unsafe { points.sample::<f32>(index as usize, axis) };
            (point - low[axis]) * scale
        });
        let Some(value) = noise(coordinates, seed) else {
            return false;
        };
        destination.write(smooth((value - threshold) / softness + 0.5));
    }
    true
}

fn dot(a: [f32; 3], b: [f32; 3]) -> f32 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

type Triangle = [[f32; 3]; 3];

#[derive(Clone, Copy)]
struct Edge {
    vertices: [usize; 2],
    face: usize,
    side: usize,
}

fn welded_edges(triangles: &[Triangle], objects: &[i64], low: &[f32; 3], tolerance: f32) -> Option<Vec<Edge>> {
    let mut vertices = HashMap::with_capacity(triangles.len() / 2);
    let mut edges = Vec::with_capacity(triangles.len() * 3);
    for (face, (triangle, &object)) in triangles.iter().zip(objects).enumerate() {
        let mut corners = [0; 3];
        for (point, corner) in triangle.iter().zip(&mut corners) {
            let rounded = std::array::from_fn::<_, 3, _>(|axis| {
                ((point[axis] - low[axis]) / tolerance).round_ties_even()
            });
            if !rounded.iter().all(|coord| (-2147483648.0..2147483648.0).contains(coord)) {
                return None;
            }
            let index = vertices.len();
            *corner = *vertices.entry((object, rounded.map(|coord| coord as i32))).or_insert(index);
        }
        for side in 0..3 {
            let (a, b) = (corners[side], corners[(side + 1) % 3]);
            if a != b {
                edges.push(Edge { vertices: [a.min(b), a.max(b)], face, side });
            }
        }
    }
    edges.sort_unstable_by_key(|edge| edge.vertices);
    Some(edges)
}

fn signed_crease(a: Edge, b: Edge, triangles: &[Triangle], normals: &[[f32; 3]], tolerance: f32) -> f32 {
    let na = normals[a.face];
    let nb = normals[b.face];
    let offset = |base: Edge, opposite: Edge| {
        std::array::from_fn(|axis| {
            triangles[opposite.face][(opposite.side + 2) % 3][axis] - triangles[base.face][base.side][axis]
        })
    };
    let offset_a = dot(offset(a, b), na);
    let offset_b = dot(offset(b, a), nb);
    let sign = if offset_a < -tolerance && offset_b < -tolerance {
        1.0
    } else if offset_a > tolerance && offset_b > tolerance {
        -1.0
    } else {
        return 0.0;
    };
    // Round pi in f32 before division, as np.degrees does on these normals.
    const DEGREES: f32 = 180.0 / std::f32::consts::PI;
    sign * (dot(na, nb).clamp(-1.0, 1.0).acos() * DEGREES)
}

/// Weld coincident corners within each object and record signed manifold creases.
///
/// # Safety
/// All four arrays are aligned and hold count entries. Low has three values
/// and tolerance is positive. Output is zero-initialized, writable and disjoint.
#[no_mangle]
pub unsafe extern "C" fn arachne_material_crease_angles_v1(
    triangles: *const Triangle, normals: *const [f32; 3], objects: *const i64, count: usize,
    low: &[f32; 3], tolerance: f32, output: *mut [f32; 3],
) -> bool {
    let (triangles, normals, objects, output) = unsafe {
        (from_raw_parts(triangles, count), from_raw_parts(normals, count), from_raw_parts(objects, count),
         from_raw_parts_mut(output, count))
    };
    let Some(edges) = welded_edges(triangles, objects, low, tolerance) else {
        return false;
    };
    for group in edges.chunk_by(|a, b| a.vertices == b.vertices) {
        if let &[a, b] = group {
            if a.face != b.face {
                let angle = signed_crease(a, b, triangles, normals, tolerance);
                output[a.face][a.side] = angle;
                output[b.face][b.side] = angle;
            }
        }
    }
    true
}

fn edge_falloff(point: [f32; 3], triangle: &Triangle, side: usize, width: f32, softness: f32) -> f32 {
    let start = triangle[side];
    let end = triangle[(side + 1) % 3];
    let edge = std::array::from_fn(|axis| end[axis] - start[axis]);
    let delta = std::array::from_fn(|axis| point[axis] - start[axis]);
    let along = (dot(delta, edge) / dot(edge, edge).max(1e-30)).clamp(0.0, 1.0);
    let offset = std::array::from_fn(|axis| delta[axis] - along * edge[axis]);
    let distance = dot(offset, offset).sqrt();
    smooth((1.0 - distance / width) / softness)
}

fn edge_coverage(
    point: [f32; 3], triangle: &[[f32; 3]; 3], angles: &[f32; 3],
    direction: u8, minimum: f32, width: f32, softness: f32, weight_angle: bool,
) -> f32 {
    let mut coverage = 0.0_f32;
    for (side, &signed_angle) in angles.iter().enumerate() {
        let angle = match direction {
            0 => signed_angle,
            1 => -signed_angle,
            _ => signed_angle.abs(),
        };
        if !(angle >= minimum) {
            continue;
        }
        let mut value = edge_falloff(point, triangle, side, width, softness);
        if weight_angle {
            value *= (angle / 90.0).min(1.0);
        }
        if value.is_nan() {
            return value;
        }
        coverage = coverage.max(value);
    }
    coverage
}

/// Evaluate distance to eligible creases in a single pass over the tile.
///
/// # Safety
/// Points describe point_count aligned, initialized f32 triples, and owners
/// holds point_count i32 or i64 entries. Triangles and angles have face_count
/// entries each. IDs and output have count entries and output is disjoint.
#[no_mangle]
pub unsafe extern "C" fn arachne_material_edge_wear_v1(
    points: &GraphSamples, point_count: usize, owners: *const c_void, owners_wide: bool,
    triangles: *const [[f32; 3]; 3], angles: *const [f32; 3], face_count: usize,
    ids: *const isize, count: usize, direction: u8, minimum: f32, width: f32, softness: f32,
    weight_angle: bool, output: *mut MaybeUninit<f32>,
) -> bool {
    let (ids, triangles, angles, output) = unsafe {
        (from_raw_parts(ids, count), from_raw_parts(triangles, face_count),
         from_raw_parts(angles, face_count), from_raw_parts_mut(output, count))
    };
    for (&index, destination) in ids.iter().zip(output) {
        let index = index as usize;
        if index >= point_count {
            return false;
        }
        let owner = unsafe { read_owner(owners, owners_wide, index) };
        let (Some(triangle), Some(angles)) = (triangles.get(owner), angles.get(owner)) else {
            return false;
        };
        let point = std::array::from_fn(|axis| unsafe { points.sample::<f32>(index, axis) });
        destination.write(edge_coverage(point, triangle, angles, direction, minimum, width, softness, weight_angle));
    }
    true
}

fn curvature(point: [f32; 3], triangle: &Triangle, angles: &[f32; 3], width: f32) -> u8 {
    let mut coverage = [0.0_f32; 2];
    // Each eligible crease belongs to exactly one sign. Measure the distance
    // once and keep the largest contribution of each sign.
    for (side, &signed) in angles.iter().enumerate() {
        let angle = signed.abs();
        if angle >= 1.0 {
            let value = edge_falloff(point, triangle, side, width, 1.0) * (angle / 90.0).min(1.0);
            if value.is_nan() {
                return 0;
            }
            let channel = &mut coverage[usize::from(signed < 0.0)];
            *channel = channel.max(value);
        }
    }
    let [convex, concave] = coverage;
    (128.0 + 127.0 * convex - 128.0 * concave).round_ties_even() as u8
}

#[repr(C)]
pub struct MeshMapAtlas {
    width: usize,
    height: usize,
    ids: *const i32,
    count: usize,
    owners: *const i32,
    points: *const [f32; 3],
    color: *mut MaybeUninit<[u8; 4]>,
    curvature: *mut MaybeUninit<u8>,
}

/// Write the face IDs and signed curvature in PNG row order.
/// # Safety
/// IDs holds count entries. All other atlas arrays have width * height
/// entries. The outputs are writable and disjoint; all inputs are aligned
/// and initialized. Triangles, angles, and palette each have face_count
/// entries. The crease width is positive.
#[no_mangle]
pub unsafe extern "C" fn arachne_bake_mesh_atlases_v1(
    atlas: &MeshMapAtlas,
    triangles: *const Triangle,
    angles: *const [f32; 3],
    palette: *const [u8; 3],
    face_count: usize,
    crease_width: f32,
) -> bool {
    let len = atlas.width * atlas.height;
    let (ids, owners, points, triangles, angles, palette, colors, result) = unsafe {
        (
            from_raw_parts(atlas.ids, atlas.count),
            from_raw_parts(atlas.owners, len),
            from_raw_parts(atlas.points, len),
            from_raw_parts(triangles, face_count),
            from_raw_parts(angles, face_count),
            from_raw_parts(palette, face_count),
            from_raw_parts_mut(atlas.color, len),
            from_raw_parts_mut(atlas.curvature, len),
        )
    };
    colors.fill(MaybeUninit::new([0; 4]));
    result.fill(MaybeUninit::new(128));
    for &id in ids {
        let index = id as usize;
        let Some(&face) = owners.get(index) else { return false };
        let face = face as usize;
        let Some(triangle) = triangles.get(face) else { return false };
        let row = atlas.height - 1 - index / atlas.width;
        let offset = row * atlas.width + index % atlas.width;
        let [r, g, b] = palette[face];
        colors[offset].write([r, g, b, 255]);
        result[offset].write(curvature(points[index], triangle, &angles[face], crease_width));
    }
    true
}

/// Mark faces reached by writable UV texels for vertex-color ID baking.
/// # Safety
/// IDs and owners have their declared lengths. Seen is zeroed, writable
/// for face_count bytes, and disjoint from both initialized input buffers.
#[no_mangle]
pub unsafe extern "C" fn arachne_mesh_id_faces_v1(
    ids: *const i32,
    count: usize,
    owners: *const i32,
    pixels: usize,
    seen: *mut u8,
    face_count: usize,
) -> bool {
    let (ids, owners, seen) = unsafe {
        (
            from_raw_parts(ids, count),
            from_raw_parts(owners, pixels),
            from_raw_parts_mut(seen, face_count),
        )
    };
    for &id in ids {
        let Some(&face) = owners.get(id as usize) else { return false };
        let Some(slot) = seen.get_mut(face as usize) else { return false };
        *slot = 1;
    }
    true
}

#[cfg(test)]
mod mesh_atlas_tests {
    use super::*;

    #[test]
    fn signed_curvature_combines_convex_and_concave_sides() {
        let triangle = [[0., 0., 0.], [1., 0., 0.], [1., 1., 0.]];
        let corner = triangle[1];
        assert_eq!(curvature(corner, &triangle, &[90., -45., 0.], 0.01), 191);
        assert_eq!(curvature(corner, &triangle, &[45., 0., 0.], 0.01), 192);
        assert_eq!(curvature(corner, &triangle, &[0., -90., 0.], 0.01), 0);
        assert_eq!(curvature([0.75, 0.25, 0.], &triangle, &[90., -90., 0.], 0.01), 128);
    }

    #[test]
    fn mesh_id_faces_ignore_unwritable_texels_and_report_invalid_owners() {
        let owners = [3, -1, 2, 1, 2, 0];
        let ids = [0, 2, 4];
        let mut seen = [0; 4];
        assert!(unsafe {
            arachne_mesh_id_faces_v1(ids.as_ptr(), ids.len(), owners.as_ptr(), owners.len(),
                seen.as_mut_ptr(), seen.len())
        });
        assert_eq!(seen, [0, 0, 1, 1]);
        assert!(!unsafe {
            arachne_mesh_id_faces_v1([1].as_ptr(), 1, owners.as_ptr(), owners.len(),
                seen.as_mut_ptr(), seen.len())
        });
    }
}
