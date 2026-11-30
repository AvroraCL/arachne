//! Geometry for the SVG samples retained for a node editor gesture.

use std::slice::from_raw_parts_mut;

type Point = [f64; 2];
type Bounds = [f64; 4];
type Hit = [f64; 4];
const PARALLEL: f64 = 1e-9;

fn difference([x, y]: Point, [u, v]: Point) -> Point {
    [x - u, y - v]
}

fn cross([x, y]: Point, [u, v]: Point) -> f64 {
    x * v - y * u
}

fn projection(point: Point, start: Point, direction: Point) -> f64 {
    let [x, y] = difference(point, start);
    let [dx, dy] = direction;
    let length = dx * dx + dy * dy;
    if length == 0.0 {
        0.0
    } else {
        ((x * dx + y * dy) / length).clamp(0.0, 1.0)
    }
}

fn segment_distance(point: Point, start: Point, end: Point) -> f64 {
    let v = difference(end, start);
    let t = projection(point, start, v);
    let [x, y] = difference(point, start);
    (x - t * v[0]).hypot(y - t * v[1])
}

fn closest(point: Point, wire: &[Point]) -> Option<(Point, f64)> {
    let mut best = None;
    for pair in wire.windows(2) {
        let (start, end) = (pair[0], pair[1]);
        let [dx, dy] = difference(end, start);
        let t = projection(point, start, [dx, dy]);
        let candidate = [start[0] + t * dx, start[1] + t * dy];
        let [x, y] = difference(point, candidate);
        let distance = x.hypot(y);
        if best.is_none_or(|(_, previous)| distance < previous) {
            best = Some((candidate, distance));
        }
    }
    best
}

fn cut_point(
    from: Point,
    to: Point,
    wire: &[Point],
    tolerance: f64,
    locate: bool,
) -> Option<Point> {
    let direction = difference(to, from);
    let mut hit = false;
    let mut crossing = None;
    for pair in wire.windows(2) {
        let (start, end) = (pair[0], pair[1]);
        let segment = difference(end, start);
        let divisor = cross(direction, segment);
        if divisor.abs() >= PARALLEL {
            let offset = difference(start, from);
            let t = cross(offset, segment) / divisor;
            let u = cross(offset, direction) / divisor;
            if (0.0..=1.0).contains(&t) && (0.0..=1.0).contains(&u) {
                crossing.get_or_insert([from[0] + t * direction[0], from[1] + t * direction[1]]);
                hit |= divisor.abs() > PARALLEL;
            }
        }
        if !hit {
            hit = segment_distance(from, start, end) <= tolerance
                || segment_distance(to, start, end) <= tolerance
                || segment_distance(start, from, to) <= tolerance
                || segment_distance(end, from, to) <= tolerance;
        }
        if hit && !locate {
            return Some([0.0; 2]);
        }
        if hit && crossing.is_some() {
            return crossing;
        }
    }
    if hit {
        closest(to, wire).map(|(p, _)| p)
    } else {
        None
    }
}

fn overlap(a: &[f64], b: Bounds) -> bool {
    a[0] <= b[2] && a[1] <= b[3] && a[2] >= b[0] && a[3] >= b[1]
}

// Each wire record contains a point count, four bounds slots, and its xy pairs.
fn take_wire<'a>(data: &mut &'a mut [f64]) -> (&'a mut [f64], &'a [Point]) {
    let remaining = std::mem::take(data);
    let count = remaining[0] as usize;
    let (record, rest) = remaining.split_at_mut(5 + 2 * count);
    *data = rest;
    let (header, points) = record.split_at_mut(5);
    (&mut header[1..], points.as_chunks::<2>().0)
}

/// # Safety
/// The buffer has length writable doubles, with four result slots per wire
/// followed by the wire records initialized by the editor.
#[no_mangle]
pub unsafe extern "C" fn prepare_node_wires(buffer: *mut f64, length: usize, count: usize) {
    let mut wires = &mut unsafe { from_raw_parts_mut(buffer, length) }[4 * count..];
    for _ in 0..count {
        let (bounds, points) = take_wire(&mut wires);
        bounds.copy_from_slice(&[
            f64::INFINITY,
            f64::INFINITY,
            f64::NEG_INFINITY,
            f64::NEG_INFINITY,
        ]);
        for &[x, y] in points {
            bounds[0] = bounds[0].min(x);
            bounds[1] = bounds[1].min(y);
            bounds[2] = bounds[2].max(x);
            bounds[3] = bounds[3].max(y);
        }
    }
}

/// # Safety
/// The buffer is initialized by prepare_node_wires. The first slot per wire is
/// set to one for wires already hit during this cut, or zero for unhit wires.
#[no_mangle]
pub unsafe extern "C" fn trace_node_wires(
    buffer: *mut f64,
    length: usize,
    count: usize,
    ax: f64,
    ay: f64,
    bx: f64,
    by: f64,
    tolerance: f64,
    locate: bool,
) -> usize {
    let (output, mut wires) = unsafe { from_raw_parts_mut(buffer, length) }.split_at_mut(4 * count);
    let output: &mut [Hit] = output.as_chunks_mut::<4>().0;
    let stroke = [
        ax.min(bx) - tolerance,
        ay.min(by) - tolerance,
        ax.max(bx) + tolerance,
        ay.max(by) + tolerance,
    ];
    let mut hits = 0;
    for index in 0..count {
        let (bounds, points) = take_wire(&mut wires);
        if output[index][0] != 0.0 || !overlap(bounds, stroke) {
            continue;
        }
        if let Some([x, y]) = cut_point([ax, ay], [bx, by], points, tolerance, locate) {
            output[hits] = [index as f64, x, y, 0.0];
            hits += 1;
        }
    }
    hits
}

/// # Safety
/// The buffer is initialized by prepare_node_wires with writable result slots.
#[no_mangle]
pub unsafe extern "C" fn nearest_node_wires(
    buffer: *mut f64,
    length: usize,
    count: usize,
    x: f64,
    y: f64,
    left: f64,
    top: f64,
    right: f64,
    bottom: f64,
) -> usize {
    let (output, mut wires) = unsafe { from_raw_parts_mut(buffer, length) }.split_at_mut(4 * count);
    let output = output.as_chunks_mut::<4>().0;
    let region = [left, top, right, bottom];
    let mut hits = 0;
    for index in 0..count {
        let (bounds, points) = take_wire(&mut wires);
        if !overlap(bounds, region) {
            continue;
        }
        if let Some(([u, v], distance)) = closest([x, y], points) {
            if u >= left && u <= right && v >= top && v <= bottom {
                output[hits] = [index as f64, u, v, distance];
                hits += 1;
            }
        }
    }
    // Stable ordering preserves the editor's first-wire tie rule.
    output[..hits].sort_by(|a, b| a[3].total_cmp(&b[3]));
    hits
}
