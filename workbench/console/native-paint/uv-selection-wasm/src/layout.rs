//! Canvas bounds, arranged layer offsets and snapping in the drawing workspace.

use super::{placement::Affine, Point};
use std::f64::consts::PI;
use std::slice::{from_raw_parts, from_raw_parts_mut};

pub(super) type Bounds = [f64; 4];

pub(super) fn bounds_union(a: Bounds, b: Bounds) -> Bounds {
    [
        a[0].min(b[0]),
        a[1].min(b[1]),
        a[2].max(b[2]),
        a[3].max(b[3]),
    ]
}

pub(super) fn point_bounds([x, y]: Point) -> Bounds {
    [x, y, x, y]
}

fn corners([left, top, right, bottom]: Bounds) -> [Point; 4] {
    [[left, top], [right, top], [right, bottom], [left, bottom]]
}

fn center(bounds: Bounds, axis: usize) -> f64 {
    (bounds[axis] + bounds[axis + 2]) / 2.0
}

struct Transform {
    pivot: Point,
    origin: Point,
    scale: f64,
    trig: Point,
}

impl Transform {
    fn new(pivot: Point, offset: Point, scale: f64, degrees: f64) -> Self {
        let angle = degrees * PI / 180.0;
        let origin = [pivot[0] + offset[0], pivot[1] + offset[1]];
        Self {
            pivot,
            origin,
            scale,
            trig: [angle.cos(), angle.sin()],
        }
    }

    fn apply(&self, [x, y]: Point) -> Point {
        let dx = x - self.pivot[0];
        let dy = y - self.pivot[1];
        let [c, s] = self.trig;
        [
            self.origin[0] + self.scale * (dx * c - dy * s),
            self.origin[1] + self.scale * (dx * s + dy * c),
        ]
    }
}

/// # Safety
/// The buffer holds four writable coordinates followed by count bounds.
/// Count is positive. With pairs, each input entry is one point instead.
#[no_mangle]
pub unsafe extern "C" fn union_image_layout_bounds(data: *mut f64, count: usize, pairs: bool) {
    let entries = unsafe { data.add(4) };
    let bounds = if pairs {
        unsafe { from_raw_parts(entries.cast::<Point>(), count) }
            .iter()
            .copied()
            .map(point_bounds)
            .reduce(bounds_union)
    } else {
        unsafe { from_raw_parts(entries.cast::<Bounds>(), count) }
            .iter()
            .copied()
            .reduce(bounds_union)
    };
    unsafe { *data.cast::<Bounds>() = bounds.unwrap() };
}

#[no_mangle]
pub extern "C" fn center_image_layout_bounds(bounds: &mut Bounds) {
    bounds[0] = center(*bounds, 0);
    bounds[1] = center(*bounds, 1);
}

/// # Safety
/// Data has count writable xy pairs.
#[no_mangle]
pub unsafe extern "C" fn transform_image_layout_points(
    data: *mut Point,
    count: usize,
    px: f64,
    py: f64,
    dx: f64,
    dy: f64,
    scale: f64,
    angle: f64,
) {
    let transform = Transform::new([px, py], [dx, dy], scale, angle);
    for point in unsafe { from_raw_parts_mut(data, count) } {
        *point = transform.apply(*point);
    }
}

/// # Safety
/// Data has count writable positions, each with xy, scale and angle.
#[no_mangle]
pub unsafe extern "C" fn transform_image_layout_layers(
    data: *mut [f64; 4],
    count: usize,
    px: f64,
    py: f64,
    dx: f64,
    dy: f64,
    scale: f64,
    angle: f64,
) {
    let transform = Transform::new([px, py], [dx, dy], scale, angle);
    for [x, y, size, rotation] in unsafe { from_raw_parts_mut(data, count) } {
        [*x, *y] = transform.apply([*x, *y]);
        *size *= scale;
        *rotation = (((*rotation + angle + 180.0) % 360.0 + 360.0) % 360.0) - 180.0;
    }
}

#[no_mangle]
pub extern "C" fn transform_image_layout_bounds(
    bounds: &mut Bounds,
    px: f64,
    py: f64,
    dx: f64,
    dy: f64,
    scale: f64,
    angle: f64,
) {
    let transform = Transform::new([px, py], [dx, dy], scale, angle);
    *bounds = corners(*bounds)
        .map(|point| point_bounds(transform.apply(point)))
        .into_iter()
        .reduce(bounds_union)
        .unwrap();
}

#[no_mangle]
pub extern "C" fn map_image_layout_clip(values: &mut [f64; 10]) {
    let clip: Bounds = values[..4].try_into().unwrap();
    let matrix = Affine(values[4..].try_into().unwrap());
    let bounds = corners(clip)
        .map(|point| point_bounds(matrix.apply(point)))
        .into_iter()
        .reduce(bounds_union)
        .unwrap();
    values[..4].copy_from_slice(&bounds);
}

/// # Safety
/// The buffer holds count writable offsets followed by count readable
/// bounds, with finite coordinates. Count is positive, and at least two
/// for spacing. Axis is 0 or 1. Mode is start, center, end or space (0..=3).
#[no_mangle]
pub unsafe extern "C" fn arrange_image_layout(
    data: *mut f64,
    count: usize,
    axis: usize,
    mode: usize,
) {
    let (offsets, bounds) = unsafe {
        (
            from_raw_parts_mut(data, count),
            from_raw_parts(data.add(count).cast::<Bounds>(), count),
        )
    };
    if mode == 3 {
        let mut indices: Vec<_> = (0..count).collect();
        // Equal centers keep selection order, matching the workbench layer list.
        indices.sort_unstable_by(|&i, &j| {
            let (a, b) = (center(bounds[i], axis), center(bounds[j], axis));
            a.partial_cmp(&b).unwrap().then_with(|| i.cmp(&j))
        });
        let extent = |index: usize| bounds[index][axis + 2] - bounds[index][axis];
        let mut next = bounds[indices[0]][axis];
        let span = bounds[indices[count - 1]][axis + 2] - next;
        let total: f64 = indices.iter().map(|&i| extent(i)).sum();
        let gap = (span - total) / (count - 1) as f64;
        for index in indices {
            offsets[index] = next - bounds[index][axis];
            next += extent(index) + gap;
        }
    } else {
        let measure = |bounds: Bounds| match mode {
            0 => bounds[axis],
            1 => center(bounds, axis),
            _ => bounds[axis + 2],
        };
        let target = measure(bounds.iter().copied().reduce(bounds_union).unwrap());
        for (offset, &bounds) in offsets.iter_mut().zip(bounds) {
            *offset = target - measure(bounds);
        }
    }
}

/// # Safety
/// Data contains two writable entries, followed by the moving bounds,
/// limit, count guide coordinates, then nearby_count bounds for the given axis.
#[no_mangle]
pub unsafe extern "C" fn snap_image_layout_axis(
    data: *mut f64,
    count: usize,
    nearby_count: usize,
    axis: usize,
) {
    let bound = unsafe { *data.add(2).cast::<Bounds>() };
    let limit = unsafe { *data.add(6) };
    let guides = unsafe { from_raw_parts(data.add(7), count) };
    let nearby = unsafe { from_raw_parts(data.add(7 + count).cast::<Bounds>(), nearby_count) };
    let positions = [bound[axis], bound[axis + 2], center(bound, axis)];
    let mut best = limit;
    let mut snap = f64::NAN;
    for candidate in guides.iter().copied().chain([0.0, 0.5, 1.0]).chain(
        nearby
            .iter()
            .flat_map(|&bounds| [bounds[axis], bounds[axis + 2], center(bounds, axis)]),
    ) {
        for position in positions {
            let distance = candidate - position;
            // Keep the earliest guide on ties, and leave the limit exclusive.
            if distance.abs() < best.abs() {
                best = distance;
                snap = candidate;
            }
        }
    }
    unsafe {
        *data = snap;
        *data.add(1) = best;
    }
}
