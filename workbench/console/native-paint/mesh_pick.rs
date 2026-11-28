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
