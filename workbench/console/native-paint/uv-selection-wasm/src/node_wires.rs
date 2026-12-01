//! Cubic geometry retained for a node editor gesture.

use std::slice::{from_raw_parts, from_raw_parts_mut};

type Point = [f64; 2];
type Cubic = [Point; 4];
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

#[no_mangle]
pub extern "C" fn node_wire_bend(from_x: f64, to_x: f64) -> f64 {
    ((to_x - from_x).abs() * 0.45).clamp(36., 180.)
}

fn midpoint(a: Point, b: Point) -> Point {
    [(a[0] + b[0]) * 0.5, (a[1] + b[1]) * 0.5]
}

fn subdivide([a, b, c, d]: Cubic, tolerance: f64, output: &mut Vec<Point>, depth: usize) {
    // Testing the finite chord also detects horizontal wires that double back.
    if depth == 16
        || (segment_distance(b, a, d) <= tolerance && segment_distance(c, a, d) <= tolerance)
    {
        output.push(d);
        return;
    }
    let ab = midpoint(a, b);
    let bc = midpoint(b, c);
    let cd = midpoint(c, d);
    let left = midpoint(ab, bc);
    let right = midpoint(bc, cd);
    let center = midpoint(left, right);
    subdivide([a, ab, left, center], tolerance, output, depth + 1);
    subdivide([center, right, cd, d], tolerance, output, depth + 1);
}

struct Wire {
    bounds: Bounds,
    points: Vec<Point>,
}

impl Wire {
    fn new(cubic: Cubic, tolerance: f64) -> Self {
        let mut points = vec![cubic[0]];
        subdivide(cubic, tolerance, &mut points, 0);
        let mut bounds: Bounds = [
            f64::INFINITY,
            f64::INFINITY,
            f64::NEG_INFINITY,
            f64::NEG_INFINITY,
        ];
        for &[x, y] in &points {
            bounds[0] = bounds[0].min(x);
            bounds[1] = bounds[1].min(y);
            bounds[2] = bounds[2].max(x);
            bounds[3] = bounds[3].max(y);
        }
        Self { bounds, points }
    }
}

pub struct NodeWires(Vec<Wire>);

/// # Safety
/// The pointer addresses count initialized cubic control-point records.
#[no_mangle]
pub unsafe extern "C" fn open_node_wires(
    cubics: *const Cubic,
    count: usize,
    scale: f64,
) -> *mut NodeWires {
    // The hit radius is two screen pixels. Flatten curves to one eighth of a
    // pixel so hit tests stay close to the displayed stroke at every zoom.
    let tolerance = 0.125 / scale;
    let wires = unsafe { from_raw_parts(cubics, count) }
        .iter()
        .map(|&cubic| Wire::new(cubic, tolerance))
        .collect();
    Box::into_raw(Box::new(NodeWires(wires)))
}

/// # Safety
/// The pointer is a live handle returned by open_node_wires.
#[no_mangle]
pub unsafe extern "C" fn close_node_wires(wires: *mut NodeWires) {
    drop(unsafe { Box::from_raw(wires) });
}

/// # Safety
/// Results has one writable record per wire. Its first slot is initialized to
/// one for wires already hit during this cut, or zero for unhit wires.
#[no_mangle]
pub unsafe extern "C" fn trace_node_wires(
    wires: &NodeWires,
    results: *mut Hit,
    ax: f64,
    ay: f64,
    bx: f64,
    by: f64,
    tolerance: f64,
    locate: bool,
) -> usize {
    let output = unsafe { from_raw_parts_mut(results, wires.0.len()) };
    let stroke = [
        ax.min(bx) - tolerance,
        ay.min(by) - tolerance,
        ax.max(bx) + tolerance,
        ay.max(by) + tolerance,
    ];
    let mut hits = 0;
    for (index, Wire { bounds, points }) in wires.0.iter().enumerate() {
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
/// Results has one writable record per wire.
#[no_mangle]
pub unsafe extern "C" fn nearest_node_wires(
    wires: &NodeWires,
    results: *mut Hit,
    x: f64,
    y: f64,
    left: f64,
    top: f64,
    right: f64,
    bottom: f64,
) -> usize {
    let output = unsafe { from_raw_parts_mut(results, wires.0.len()) };
    let region = [left, top, right, bottom];
    let mut hits = 0;
    for (index, Wire { bounds, points }) in wires.0.iter().enumerate() {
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
