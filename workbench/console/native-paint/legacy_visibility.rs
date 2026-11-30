//! Schedule legacy projection rays in their original face, view and sample order.

use crate::mesh_vectors::{blender_dot, blender_unit};
use std::slice::{from_raw_parts, from_raw_parts_mut};

type Point = [f32; 3];
type Triangle = [Point; 3];
type RayQuery = extern "C" fn(usize, *const Point, *const Point, &mut RayHit) -> i8;

#[derive(Default)]
#[repr(C)]
pub struct RayHit {
    object: usize,
    polygon: i32,
}

#[derive(Clone, Copy)]
#[repr(C)]
pub struct LegacyView {
    direction: Point,
    right: Point,
    up: Point,
    span: f64,
}

#[repr(C)]
pub struct LegacyVisibilityBuffers {
    positions: *const Triangle,
    normals: *const Point,
    excluded: *const u8,
    object_ids: *const i32,
    polygon_ids: *const i32,
    centers: *mut Point,
    scores: *mut f32,
    candidates: *mut u8,
    partial: *mut u8,
}

fn project(
    positions: &[Triangle],
    normals: &[Point],
    excluded: &[u8],
    views: &[LegacyView],
    center: Point,
    cutoff: f64,
    epsilon: f32,
    centers: &mut [Point],
    scores: &mut [f32],
    candidates: &mut [u8],
    partial: &mut [u8],
    mut query: impl FnMut(usize, usize, Point) -> Option<bool>,
) -> Option<()> {
    for (face, (&points, target)) in positions.iter().zip(centers).enumerate() {
        // NumPy starts the reduction at +0.0, including all-negative-zero faces.
        *target = std::array::from_fn(|axis| {
            (0.0 + points[0][axis] + points[1][axis] + points[2][axis]) / 3.0
        });
        if excluded[face] != 0 {
            continue;
        }
        let delta = std::array::from_fn(|axis| target[axis] - center[axis]);
        for (view_index, view) in views.iter().enumerate() {
            let score = blender_dot(normals[face], view.direction);
            if score <= 1e-6 || score < cutoff {
                continue;
            }
            if view.span == 0.0 {
                return None;
            }
            let u = blender_dot(delta, view.right) / view.span + 0.5;
            let v = blender_dot(delta, view.up) / view.span + 0.5;
            if !(0.0..=1.0).contains(&u) || !(0.0..=1.0).contains(&v) {
                continue;
            }
            let start = |point: Point| {
                std::array::from_fn(|axis| point[axis] + view.direction[axis] * epsilon)
            };
            if !query(face, view_index, start(*target))? {
                continue;
            }
            let index = face * views.len() + view_index;
            scores[index] = score as f32;
            candidates[index] = 1;
            for k in 0..3 {
                let point = std::array::from_fn(|axis| {
                    0.8 * points[k][axis]
                        + 0.1 * points[(k + 1) % 3][axis]
                        + 0.1 * points[(k + 2) % 3][axis]
                });
                if !query(face, view_index, start(point))? {
                    partial[index] = 1;
                    break;
                }
            }
        }
    }
    Some(())
}

/// Calculate face/view candidates and ask Blender only for evaluated ray hits.
///
/// # Safety
/// Face arrays and centers have count aligned entries. Object handles have
/// object_count entries. The zero-initialized scores, candidates and partial
/// arrays have count * view_count entries. Outputs are disjoint.
/// The callback may borrow the origin, direction, and hit only during the call.
/// It returns 0 for no hit, 1 with the hit data, or -1 on error.
#[no_mangle]
pub unsafe extern "C" fn arachne_legacy_projection_rays_v2(
    buffers: &LegacyVisibilityBuffers,
    count: usize,
    objects: *const usize,
    object_count: usize,
    views: *const LegacyView,
    view_count: usize,
    center: &Point,
    cutoff: f64,
    epsilon: f32,
    query: RayQuery,
) -> bool {
    let Some(length) = count.checked_mul(view_count) else {
        return false;
    };
    unsafe {
        let objects = from_raw_parts(objects, object_count);
        let object_ids = from_raw_parts(buffers.object_ids, count);
        let polygon_ids = from_raw_parts(buffers.polygon_ids, count);
        let views: Vec<_> = from_raw_parts(views, view_count)
            .iter()
            .map(|view| LegacyView {
                direction: blender_unit(view.direction),
                ..*view
            })
            .collect();
        project(
            from_raw_parts(buffers.positions, count),
            from_raw_parts(buffers.normals, count),
            from_raw_parts(buffers.excluded, count),
            &views,
            *center,
            cutoff,
            epsilon,
            from_raw_parts_mut(buffers.centers, count),
            from_raw_parts_mut(buffers.scores, length),
            from_raw_parts_mut(buffers.candidates, length),
            from_raw_parts_mut(buffers.partial, length),
            |face, view, origin| {
                let expected = *objects.get(object_ids[face] as usize)?;
                let mut hit = RayHit::default();
                match query(view, &origin, &views[view].direction, &mut hit) {
                    0 => Some(true),
                    1 => Some(hit.object == expected && hit.polygon == polygon_ids[face]),
                    _ => None,
                }
            },
        )
        .is_some()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn stops_rays_at_hidden_centers_and_first_hidden_corner() {
        let points = [[0., 0., -0.0], [3., 0., -0.0], [0., 3., -0.0]];
        let views = [LegacyView {
            direction: [0., 0., 1.],
            right: [1., 0., 0.],
            up: [0., 1., 0.],
            span: 4.,
        }];
        let mut starts = Vec::new();
        let (mut centers, mut scores, mut candidates, mut partial) =
            ([[0.; 3]; 3], [0.; 3], [0; 3], [0; 3]);
        project(
            &[points; 3],
            &[[0., 0., 1.]; 3],
            &[0, 0, 1],
            &views,
            [0.; 3],
            0.2,
            0.01,
            &mut centers,
            &mut scores,
            &mut candidates,
            &mut partial,
            |face, view, origin| {
                assert_eq!(view, 0);
                starts.push((face, origin));
                Some(starts.len() == 1)
            },
        )
        .unwrap();
        assert_eq!(centers, [[1., 1., 0.]; 3]);
        assert_eq!(centers[0][2].to_bits(), 0);
        assert_eq!(scores, [1., 0., 0.]);
        assert_eq!(candidates, [1, 0, 0]);
        assert_eq!(partial, [1, 0, 0]);
        assert_eq!(
            starts,
            [
                (0, [1., 1., 0.01]),
                (0, [0.3, 0.3, 0.01]),
                (1, [1., 1., 0.01])
            ]
        );
    }
}
