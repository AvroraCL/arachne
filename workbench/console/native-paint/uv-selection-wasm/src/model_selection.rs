//! Viewport depth intervals and the geometric part of mesh element picking.

use super::model_gesture::project_columns;
use crate::{
    mesh_vectors::{difference, dot, Point},
    model_matrix::Matrix,
};
use std::slice::from_raw_parts;

#[repr(C)]
pub struct DepthRange {
    bounds: [Point; 2],
    eye: Point,
    forward: Point,
}

fn length([x, y, z]: Point) -> f64 {
    x.hypot(y).hypot(z)
}

/// # Safety
/// Part bounds holds two initialized xyz points per box. It is disjoint from
/// the two writable output values.
#[no_mangle]
pub unsafe extern "C" fn model_depth_range(
    view: &DepthRange,
    output: &mut [f64; 2],
    part_bounds: *const [Point; 2],
    part_count: usize,
    orthographic: bool,
    corner_cosine: f64,
) -> bool {
    let [min, max] = view.bounds;
    if (0..3).any(|axis| min[axis] > max[axis])
        || [min, max, view.eye, view.forward]
            .iter()
            .flatten()
            .any(|v| !v.is_finite())
    {
        return false;
    }
    let magnitude = length(view.forward);
    if magnitude < f64::EPSILON {
        return false;
    }
    let direction = view.forward.map(|value| value / magnitude);
    let (mut nearest, mut farthest) = (f64::INFINITY, f64::NEG_INFINITY);
    for x in [min[0], max[0]] {
        for y in [min[1], max[1]] {
            for z in [min[2], max[2]] {
                let depth = dot(difference([x, y, z], view.eye), direction);
                nearest = nearest.min(depth);
                farthest = farthest.max(depth);
            }
        }
    }
    let scale = length(difference(max, min)).max(1e-12);
    let margin = (scale * 0.01).max((farthest - nearest) * 0.05);
    let floor = if orthographic { 0.0 } else { scale * 1e-5 };
    let mut near = floor.max(nearest - margin);
    if !orthographic && corner_cosine > 0.0 && part_count != 0 && farthest > 0.0 {
        // A containing box underestimates the distance to nearby geometry.
        // The diagonal FOV bounds each visible ray's forward component.
        let parts = unsafe { from_raw_parts(part_bounds, part_count) };
        let mut closest = f64::INFINITY;
        for &[min, max] in parts {
            let delta: Point =
                std::array::from_fn(|i| 0.0f64.max(min[i] - view.eye[i]).max(view.eye[i] - max[i]));
            closest = closest.min(dot(delta, delta));
            if closest == 0.0 {
                break;
            }
        }
        near = near.max(0.25 * corner_cosine * closest.sqrt());
    }
    *output = [near, (near + scale * 0.001).max(farthest + margin)];
    true
}

type Screen = [f64; 2];
fn subtract([x, y]: Screen, [u, v]: Screen) -> Screen {
    [x - u, y - v]
}

fn scalar([x, y]: Screen, [u, v]: Screen) -> f64 {
    x * u + y * v
}

fn segment_distance(cursor: Screen, a: Screen, b: Screen) -> f64 {
    let [dx, dy] = subtract(b, a);
    let length = scalar([dx, dy], [dx, dy]);
    let fraction = if length == 0.0 {
        0.0
    } else {
        (scalar(subtract(cursor, a), [dx, dy]) / length).clamp(0.0, 1.0)
    };
    let offset = subtract([a[0] + dx * fraction, a[1] + dy * fraction], cursor);
    scalar(offset, offset).sqrt()
}

/// Select the nearest projected vertex or edge of the already hit polygon.
/// Equal distances retain mesh order, including repeated welded edge ends.
///
/// # Safety
/// The buffer contains initialized XYZ positions, one per vertex candidate
/// or two per edge candidate.
#[no_mangle]
pub unsafe extern "C" fn nearest_model_element(
    points: *const Point,
    count: usize,
    world: &Matrix,
    view: &Matrix,
    projection: &Matrix,
    width: f64,
    height: f64,
    x: f64,
    y: f64,
    edge: bool,
) -> i32 {
    let stride = if edge { 2 } else { 1 };
    let points = unsafe { from_raw_parts(points, count * stride) };
    let project = |point| {
        let world_point = project_columns(point, world);
        let [x, y, _] = project_columns(project_columns(world_point, view), projection);
        [(x + 1.0) * width / 2.0, (1.0 - y) * height / 2.0]
    };
    let cursor = [x, y];
    let mut nearest = f64::INFINITY;
    let mut hit = -1;
    for (index, positions) in points.chunks_exact(stride).enumerate() {
        let a = project(positions[0]);
        let distance = if edge {
            segment_distance(cursor, a, project(positions[1]))
        } else {
            let offset = subtract(a, cursor);
            scalar(offset, offset).sqrt()
        };
        if distance <= 16.0 && distance < nearest {
            nearest = distance;
            hit = index as i32;
        }
    }
    hit
}
