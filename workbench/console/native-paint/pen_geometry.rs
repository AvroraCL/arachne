//! Subdivide cubic pen segments for document selection coverage.

use core::mem::MaybeUninit;
use core::slice::{from_raw_parts, from_raw_parts_mut};

type Point = [f64; 2];
const TOLERANCE: f64 = 0.2 / 4096.0;
const MAX_DEPTH: u8 = 14;

fn midpoint([ax, ay]: Point, [bx, by]: Point) -> Point {
    [(ax + bx) * 0.5, (ay + by) * 0.5]
}

fn length(x: f64, y: f64) -> f64 {
    // Normalize before squaring, matching the original two-argument
    // Math.hypot for the finite coordinates validated by the editor.
    let (x, y) = (x.abs(), y.abs());
    let scale = x.max(y);
    if scale == 0.0 {
        return 0.0;
    }
    let ratio = x.min(y) / scale;
    (1.0 + ratio * ratio).sqrt() * scale
}

fn distance(a: Point, b: Point) -> f64 {
    length(a[0] - b[0], a[1] - b[1])
}

fn subdivide([a, b, c, d]: [Point; 4], depth: u8, emit: &mut impl FnMut(Point)) {
    if depth == MAX_DEPTH {
        emit(d);
        return;
    }
    let (dx, dy) = (d[0] - a[0], d[1] - a[1]);
    let chord = length(dx, dy);
    let excess = distance(a, b) + distance(b, c) + distance(c, d) - chord;
    let offset = |point: Point| (dx * (point[1] - a[1]) - dy * (point[0] - a[0])).abs();
    let error = if chord == 0.0 {
        excess
    } else {
        offset(b).max(offset(c)) / chord
    };
    if error.max(excess) <= TOLERANCE {
        emit(d);
        return;
    }
    let (ab, bc, cd) = (midpoint(a, b), midpoint(b, c), midpoint(c, d));
    let (abc, bcd) = (midpoint(ab, bc), midpoint(bc, cd));
    let shared = midpoint(abc, bcd);
    subdivide([a, ab, abc, shared], depth + 1, emit);
    subdivide([shared, bcd, cd, d], depth + 1, emit);
}

/// Return the point count and write the prefix that fits in the caller's
/// arena. Anchors contain a point, an incoming offset and an outgoing offset.
///
/// # Safety
/// Both buffers are aligned and disjoint. They contain count anchors and
/// capacity writable point slots, respectively. Coordinates are finite.
#[no_mangle]
pub unsafe extern "C" fn flatten_pen_path_v1(
    anchors: *const [Point; 3],
    count: usize,
    closed: bool,
    vertices: *mut MaybeUninit<Point>,
    capacity: usize,
) -> usize {
    let (anchors, vertices) = unsafe {
        (from_raw_parts(anchors, count), from_raw_parts_mut(vertices, capacity))
    };
    let mut used = 0;
    flatten(anchors, closed, |point| {
        if let Some(slot) = vertices.get_mut(used) {
            slot.write(point);
        }
        used += 1;
    });
    used
}

pub(crate) fn flatten(anchors: &[[Point; 3]], closed: bool, mut emit: impl FnMut(Point)) {
    let Some(&[first, _, _]) = anchors.first() else {
        return;
    };
    emit(first);
    let count = anchors.len();
    let segments = if closed { count } else { count - 1 };
    for (&[a, _, outgoing], &[d, incoming, _]) in
        anchors.iter().zip(anchors.iter().cycle().skip(1)).take(segments)
    {
        let b = [a[0] + outgoing[0], a[1] + outgoing[1]];
        let c = [d[0] + incoming[0], d[1] + incoming[1]];
        subdivide([a, b, c, d], 0, &mut emit);
    }
}
