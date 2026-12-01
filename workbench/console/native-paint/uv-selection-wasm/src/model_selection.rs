//! Viewport depth intervals and the geometric part of mesh element picking.

use super::model_gesture::project_columns;
use crate::{
    mesh_vectors::{difference, dot, Point},
    model_matrix::Matrix,
};
use std::{
    collections::HashSet,
    slice::{from_raw_parts, from_raw_parts_mut},
};

/// Collect editable elements in marquee order, optionally limiting them to
/// hit rows or connected components. Authored faces use their polygon row.
/// # Safety
/// The input slices have the declared lengths and are disjoint from output.
/// Indices and first polygon vertices are valid for the component labels.
/// Hits is empty or has one entry per element. Output holds the worst-case
/// packed result for the mode and element count.
#[no_mangle]
pub unsafe extern "C" fn collect_model_edit_elements(
    mode: u32,
    count: usize,
    indices: *const u32,
    index_count: usize,
    hits: *const u8,
    hit_count: usize,
    links: *const u32,
    link_count: usize,
    groups: *const u32,
    group_count: usize,
    output: *mut u32,
) -> usize {
    let stride = match mode {
        0 | 3 => 1,
        1 | 2 => 2,
        4 => 4,
        _ => unreachable!("unknown model element mode"),
    };
    let (indices, hits, links, groups, output) = unsafe {
        (
            from_raw_parts(indices, index_count),
            from_raw_parts(hits, hit_count),
            from_raw_parts(links, link_count),
            from_raw_parts(groups, group_count),
            from_raw_parts_mut(output, count * stride),
        )
    };
    let groups: HashSet<_> = groups.iter().copied().collect();
    let vertex = |index: usize| {
        if indices.is_empty() {
            index as u32
        } else {
            indices[index]
        }
    };
    let mut written = 0;
    for row in 0..count {
        if !hits.is_empty() && hits[row] == 0 {
            continue;
        }
        let first = match mode {
            0 => row as u32,
            1 => indices[2 * row],
            2 => vertex(row),
            3 => indices[row],
            4 => vertex(3 * row),
            _ => unreachable!(),
        };
        if !links.is_empty() && !groups.contains(&links[first as usize]) {
            continue;
        }
        let record = &mut output[written..written + stride];
        match mode {
            0 => record[0] = first,
            1 => record.copy_from_slice(&indices[2 * row..2 * row + 2]),
            2 => record.copy_from_slice(&[first, vertex(row / 3 * 3 + (row + 1) % 3)]),
            3 => record[0] = row as u32,
            4 => record.copy_from_slice(&[
                row as u32,
                first,
                vertex(3 * row + 1),
                vertex(3 * row + 2),
            ]),
            _ => unreachable!(),
        }
        written += stride;
    }
    written
}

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
