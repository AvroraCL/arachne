//! Picking on the registered triangles used by strokes and region masks.

use std::ffi::c_void;
use std::slice::{from_raw_parts, from_raw_parts_mut};

type Point = [f32; 3];
type Triangle = [Point; 3];

fn difference(a: Point, b: Point) -> Point {
    [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
}

fn cross(a: Point, b: Point) -> Point {
    [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
}

fn dot(a: Point, b: Point) -> f32 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

fn distance_to_face([a, b, c]: Triangle, point: Point, tolerance: f32) -> Option<f32> {
    let x = difference(b, a);
    let y = difference(c, a);
    let normal = cross(x, y);
    let squared = dot(normal, normal);
    if !(squared > 1e-20) {
        return None;
    }
    let offset = difference(point, a);
    let u = dot(cross(offset, y), normal) / squared;
    let v = dot(cross(x, offset), normal) / squared;
    if !(u >= -0.01 && v >= -0.01 && u + v <= 1.01) {
        return None;
    }
    let distance = dot(offset, normal).abs() / squared.sqrt();
    (distance < tolerance).then_some(distance)
}

/// Pick the best candidate in incoming atlas face order.
///
/// # Safety
/// Triangles has triangle_count aligned triples of points. IDs has count
/// aligned signed integers of the indicated width, facing has count samples,
/// and point has three f32 coordinates. Returns -1 for an empty hit.
#[no_mangle]
pub unsafe extern "C" fn arachne_pick_paint_face_v1(
    triangles: *const Triangle, triangle_count: usize, ids: *const c_void, count: usize,
    wide: bool, facing: *const f32, point: &Point, tolerance: f32,
) -> i64 {
    let (triangles, facing) = unsafe { (from_raw_parts(triangles, triangle_count), from_raw_parts(facing, count)) };
    macro_rules! pick {
        ($id:ty) => {{
            let ids = unsafe { from_raw_parts(ids.cast::<$id>(), count) };
            let mut hit = -1;
            let mut best = f32::INFINITY;
            for (&id, &facing) in ids.iter().zip(facing) {
                if !(facing > 0.6) {
                    continue;
                }
                let Some(&face) = triangles.get(id as usize) else { continue };
                if let Some(distance) = distance_to_face(face, *point, tolerance) {
                    let score = distance + (1.0 - facing) * 0.0005;
                    // Equal scores keep the first triangle, as NumPy argmin does.
                    if score < best {
                        best = score;
                        hit = i64::from(id);
                    }
                }
            }
            hit
        }};
    }
    if wide { pick!(i64) } else { pick!(i32) }
}

fn root(parents: &mut [i32], mut face: usize) -> usize {
    while parents[face] as usize != face {
        let grandparent = parents[parents[face] as usize];
        parents[face] = grandparent;
        face = grandparent as usize;
    }
    face
}

/// Label connected faces in paint topology, optionally breaking at UV seams.
///
/// # Safety
/// Edges has count pairs. Seams is null or contains count flags, and parents
/// has face_count writable initialized slots. Face count fits in an i32.
#[no_mangle]
pub unsafe extern "C" fn arachne_paint_face_components_v1(
    edges: *const [i32; 2], seams: *const u8, count: usize,
    parents: *mut i32, face_count: usize,
) -> bool {
    let (edges, parents) = unsafe { (from_raw_parts(edges, count), from_raw_parts_mut(parents, face_count)) };
    let seams = (!seams.is_null()).then(|| unsafe { from_raw_parts(seams, count) });
    for (face, parent) in parents.iter_mut().enumerate() {
        *parent = face as i32;
    }
    for (edge, &[a, b]) in edges.iter().enumerate() {
        if seams.is_some_and(|seams| seams[edge] != 0) {
            continue;
        }
        if a as usize >= face_count || b as usize >= face_count {
            return false;
        }
        let left = root(parents, a as usize);
        let right = root(parents, b as usize);
        parents[left] = right as i32;
    }
    for face in 0..face_count {
        parents[face] = root(parents, face) as i32;
    }
    true
}

#[repr(C)]
pub struct Region {
    face: usize,
    groups: *const i64,
    objects: *const i64,
    faces: usize,
    permitted: *const u8,
    opacity: f32,
    ink: f32,
}

fn fill_region<O: Copy + Into<i64>, const GROUPED: bool, const OBJECT_BOUND: bool>(
    alpha: &mut [f32], value: &mut [f32], ids: &[i32], owners: &[O],
    groups: &[i64], objects: &[i64], permitted: Option<&[u8]>, region: &Region,
) {
    let group = if GROUPED { groups[region.face] } else { 0 };
    let object = if OBJECT_BOUND { objects[region.face] } else { 0 };
    let remaining = 1.0 - region.opacity;
    let ink = region.ink * region.opacity;
    for &id in ids {
        let index = id as usize;
        let owner = owners[index].into() as usize;
        let selected = if GROUPED {
            groups.get(owner) == Some(&group) && (!OBJECT_BOUND || objects[owner] == object)
        } else {
            owner == region.face
        };
        if selected && permitted.is_none_or(|flags| flags[index] != 0) {
            value[index] = value[index] * remaining + ink;
            alpha[index] = alpha[index] * remaining + region.opacity;
        }
    }
}

/// Replay a uniform region fill in the authored order without materializing
/// UV IDs or per-pixel opacity for the fill.
///
/// # Safety
/// Alpha and value each have atlas_count disjoint slots. Owners has that
/// many aligned signed integers. IDs has count valid nonnegative indices
/// into the atlas. The optional permitted mask has atlas_count bytes.
/// When groups is non-null, it and any non-null objects have faces entries
/// and include the chosen face.
#[no_mangle]
pub unsafe extern "C" fn arachne_apply_paint_region_v1(
    alpha: *mut f32, value: *mut f32, atlas_count: usize, ids: *const i32, count: usize,
    owners: *const c_void, wide: bool, region: &Region,
) {
    let (alpha, value, ids) = unsafe {
        (from_raw_parts_mut(alpha, atlas_count), from_raw_parts_mut(value, atlas_count),
         from_raw_parts(ids, count))
    };
    let permitted = (!region.permitted.is_null()).then(|| unsafe { from_raw_parts(region.permitted, atlas_count) });
    let groups = (!region.groups.is_null()).then(|| unsafe { from_raw_parts(region.groups, region.faces) });
    let objects = (!region.objects.is_null()).then(|| unsafe { from_raw_parts(region.objects, region.faces) });
    macro_rules! fill {
        ($owner:ty) => {{
            let owners = unsafe { from_raw_parts(owners.cast::<$owner>(), atlas_count) };
            match (groups, objects) {
                (Some(groups), Some(objects)) => fill_region::<$owner, true, true>(
                    alpha, value, ids, owners, groups, objects, permitted, region),
                (Some(groups), None) => fill_region::<$owner, true, false>(
                    alpha, value, ids, owners, groups, &[], permitted, region),
                (None, _) => fill_region::<$owner, false, false>(
                    alpha, value, ids, owners, &[], &[], permitted, region),
            }
        }};
    }
    if wide { fill!(i64) } else { fill!(i32) }
}
