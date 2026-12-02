//! Local mesh bounds used by modeling, picking and material preview.

use super::model_gesture::{normalize, project_columns};
use super::model_selection::depth_for_parts;
use crate::{
    mesh_vectors::{cross, difference, dot, Point},
    model_matrix::Matrix,
};
use std::slice::{from_raw_parts, from_raw_parts_mut};

type Bounds = [Point; 2];

fn empty() -> Bounds {
    [[f64::INFINITY; 3], [f64::NEG_INFINITY; 3]]
}

pub(super) fn expand([low, high]: &mut Bounds, point: Point) {
    for (axis, value) in point.into_iter().enumerate() {
        if value.is_nan() {
            low[axis] = f64::NAN;
            high[axis] = f64::NAN;
        } else if !low[axis].is_nan() {
            low[axis] = low[axis].min(value);
            high[axis] = high[axis].max(value);
        }
    }
}

fn bounds_of(points: &[Point]) -> Bounds {
    let mut bounds = empty();
    for &point in points {
        expand(&mut bounds, point);
    }
    bounds
}

fn add(a: Point, b: Point) -> Point {
    std::array::from_fn(|axis| a[axis] + b[axis])
}

fn morph_bounds(bounds: &mut Bounds, morph: &[Point], relative: bool) {
    let [low, high] = bounds_of(morph);
    let low = if relative { add(bounds[0], low) } else { low };
    expand(bounds, low);
    let high = if relative { add(bounds[1], high) } else { high };
    expand(bounds, high);
}

fn center([low, high]: Bounds) -> Point {
    if (0..3).any(|axis| high[axis] < low[axis]) {
        [0.0; 3]
    } else {
        add(low, high).map(|value| value * 0.5)
    }
}

#[repr(C)]
pub struct WorldPart {
    local: Bounds,
    matrix: Matrix,
}

fn is_empty([low, high]: Bounds) -> bool {
    (0..3).any(|axis| high[axis] < low[axis])
}

fn project_part(part: &WorldPart) -> Bounds {
    let mut bounds = empty();
    if is_empty(part.local) {
        return bounds;
    }
    let [low, high] = part.local;
    for x in [low[0], high[0]] {
        for y in [low[1], high[1]] {
            for z in [low[2], high[2]] {
                expand(&mut bounds, project_columns([x, y, z], &part.matrix));
            }
        }
    }
    bounds
}

pub struct CachedWorldBounds {
    parts: Vec<Bounds>,
    total: Bounds,
}

#[no_mangle]
pub extern "C" fn open_cached_world_bounds(count: usize) -> Box<CachedWorldBounds> {
    Box::new(CachedWorldBounds { parts: vec![empty(); count], total: empty() })
}

#[no_mangle]
pub extern "C" fn close_cached_world_bounds(_state: Box<CachedWorldBounds>) {}

/// # Safety
/// Rows and parts have count initialized entries and are disjoint from state
/// and output. Row indices correspond to the viewport's indexed meshes.
#[no_mangle]
pub unsafe extern "C" fn update_cached_world_bounds(
    state: &mut CachedWorldBounds,
    rows: *const u32,
    parts: *const WorldPart,
    count: usize,
    output: &mut Bounds,
) {
    let (rows, parts) = unsafe { (from_raw_parts(rows, count), from_raw_parts(parts, count)) };
    for (&row, part) in rows.iter().zip(parts) {
        state.parts[row as usize] = project_part(part);
    }
    state.total = empty();
    for &part in &state.parts {
        if !is_empty(part) {
            expand(&mut state.total, part[0]);
            expand(&mut state.total, part[1]);
        }
    }
    *output = state.total;
}

#[no_mangle]
pub extern "C" fn cached_world_depth(
    state: &CachedWorldBounds,
    pose: &[Point; 2],
    output: &mut [f64; 2],
    orthographic: bool,
    corner_cosine: f64,
) -> bool {
    let [eye, forward] = *pose;
    let parts = state.parts.iter().copied().filter(|part| !is_empty(*part));
    let Some(range) = depth_for_parts(state.total, eye, forward, parts, orthographic, corner_cosine) else {
        return false;
    };
    *output = range;
    true
}

#[no_mangle]
pub extern "C" fn fit_model_bounds(
    output: &mut [f64; 7],
    bounds: &Bounds,
    direction: &Point,
    up: &Point,
    width: f64,
    height: f64,
    fov: f64,
) -> bool {
    if is_empty(*bounds) {
        return false;
    }
    let direction = normalize(*direction);
    let right = normalize(cross(*up, direction));
    let up = normalize(cross(direction, right));
    let center = center(*bounds);
    let aspect = (width / height.max(1.0)).max(0.01);
    let tangent = (fov / 2.0).to_radians().tan();
    let [min, max] = *bounds;
    let (mut distance, mut half) = (0.0f64, 0.0f64);
    for x in [min[0], max[0]] {
        for y in [min[1], max[1]] {
            for z in [min[2], max[2]] {
                let corner = difference([x, y, z], center);
                let extent = (dot(corner, right).abs() / aspect).max(dot(corner, up).abs()) * 1.12;
                distance = distance.max(dot(corner, direction) + extent / tangent);
                half = half.max(extent);
            }
        }
    }
    let distance = distance.max(0.001);
    let position = add(center, direction.map(|value| value * distance));
    output[..3].copy_from_slice(&center);
    output[3..6].copy_from_slice(&position);
    output[6] = half.max(0.001);
    true
}

/// Project and merge already-measured local part boxes in scene order.
/// Return the number of nonempty world-space parts for the depth planner.
///
/// # Safety
/// Input has count initialized entries. The optional output has room for
/// count bounds. The three regions are aligned and disjoint.
#[no_mangle]
pub unsafe extern "C" fn world_model_bounds(
    total: &mut Bounds,
    parts: *const WorldPart,
    count: usize,
    world_parts: *mut Bounds,
) -> usize {
    let parts = unsafe { from_raw_parts(parts, count) };
    let mut world_parts = if world_parts.is_null() {
        None
    } else {
        Some(unsafe { from_raw_parts_mut(world_parts, count) })
    };
    *total = empty();
    let mut visible_parts = 0;
    for part in parts {
        let bounds = project_part(part);
        if is_empty(bounds) {
            continue;
        }
        expand(total, bounds[0]);
        expand(total, bounds[1]);
        if let Some(output) = &mut world_parts {
            output[visible_parts] = bounds;
        }
        visible_parts += 1;
    }
    visible_parts
}

/// Extend the focus box with a batch of selected vertices in world space.
///
/// # Safety
/// Positions has count initialized points. The matrix and bounds are
/// aligned and disjoint from the source positions.
#[no_mangle]
pub unsafe extern "C" fn grow_model_focus_bounds(
    bounds: &mut Bounds,
    world: &Matrix,
    positions: *const Point,
    count: usize,
) {
    for &point in unsafe { from_raw_parts(positions, count) } {
        expand(bounds, project_columns(point, world));
    }
}

fn bound_radius(previous: f64, center: Point, points: impl IntoIterator<Item = Point>) -> f64 {
    points.into_iter().fold(previous, |radius, point| {
        let delta = difference(center, point);
        let value = dot(delta, delta);
        if value.is_nan() || radius.is_nan() {
            f64::NAN
        } else {
            radius.max(value)
        }
    })
}

/// Update either the box or the squared radius for a bounded position batch.
///
/// # Safety
/// Positions has count initialized points disjoint from output.
#[no_mangle]
pub unsafe extern "C" fn accumulate_model_bounds(
    output: &mut [f64; 10],
    positions: *const Point,
    count: usize,
    radius: bool,
    last: bool,
) {
    let positions = unsafe { from_raw_parts(positions, count) };
    if radius {
        let value = bound_radius(
            output[9],
            output[6..9].try_into().unwrap(),
            positions.iter().copied(),
        );
        output[9] = if last { value.sqrt() } else { value };
    } else {
        let mut bounds = [
            output[..3].try_into().unwrap(),
            output[3..6].try_into().unwrap(),
        ];
        for &point in positions {
            expand(&mut bounds, point);
        }
        output[..3].copy_from_slice(&bounds[0]);
        output[3..6].copy_from_slice(&bounds[1]);
        if last {
            output[6..9].copy_from_slice(&center(bounds));
            output[9] = 0.0;
        }
    }
}

/// Compute a tight local box and a sphere centered on that box. The morph
/// layout is identical for imported and edited meshes.
///
/// # Safety
/// The base pointer has count positions. Morphs concatenates the indicated
/// number of positions for each morph. Output is disjoint from both buffers.
#[no_mangle]
pub unsafe extern "C" fn calculate_model_bounds(
    output: &mut [f64; 10],
    positions: *const Point,
    count: usize,
    morphs: *const Point,
    morph_sizes: *const u32,
    morph_count: usize,
    relative: bool,
    sphere: bool,
) {
    let positions = unsafe { from_raw_parts(positions, count) };
    let sizes = unsafe { from_raw_parts(morph_sizes, morph_count) };
    let morphs = unsafe { from_raw_parts(morphs, sizes.iter().map(|&count| count as usize).sum()) };
    let mut bounds = bounds_of(positions);
    let mut offset = 0;
    for &count in sizes {
        let end = offset + count as usize;
        morph_bounds(&mut bounds, &morphs[offset..end], relative);
        offset = end;
    }
    output[..3].copy_from_slice(&bounds[0]);
    output[3..6].copy_from_slice(&bounds[1]);
    if !sphere {
        return;
    }
    let center = center(bounds);
    output[6..9].copy_from_slice(&center);
    let mut radius_squared = bound_radius(0.0, center, positions.iter().copied());
    offset = 0;
    for &count in sizes {
        let end = offset + count as usize;
        let points = morphs[offset..end].iter().enumerate().map(|(i, &point)| {
            if relative {
                add(point, positions.get(i).copied().unwrap_or([f64::NAN; 3]))
            } else {
                point
            }
        });
        radius_squared = bound_radius(radius_squared, center, points);
        offset = end;
    }
    output[9] = radius_squared.sqrt();
}
