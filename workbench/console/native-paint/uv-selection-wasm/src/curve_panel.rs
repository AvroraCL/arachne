//! Geometry and SVG data for the editable image curve panel.

use super::curve_geometry::curve_handles;
use super::drawing_adjustment::MAX_CURVE_POINTS;
use serde::Serialize;
use std::fmt::Write;
use std::mem::size_of;

#[derive(Serialize)]
pub(super) struct Graph {
    path: String,
    limits: Option<[f64; 2]>,
}

fn limits(points: &[[f64; 2]], index: usize) -> [f64; 2] {
    let previous = if index == 0 {
        0.0
    } else {
        points[index - 1][0] + 1.0
    };
    let next = points.get(index + 1).map_or(255.0, |point| point[0] - 1.0);
    [previous, next]
}

pub(super) fn graph(points: &[[f64; 2]], selected: usize) -> Option<Graph> {
    if !(2..=MAX_CURVE_POINTS).contains(&points.len()) {
        return None;
    }
    let mut handles = [[0.0; 4]; MAX_CURVE_POINTS - 1];
    curve_handles(points, &mut handles);
    let [first_x, first_y] = points[0];
    let mut path = format!("M{first_x} {}", 255.0 - first_y);
    for ([x, y], [a, b, c, d]) in points[1..].iter().zip(handles) {
        let _ = write!(path, " C{a} {b} {c} {d} {x} {}", 255.0 - y);
    }
    Some(Graph {
        path,
        limits: points.get(selected).map(|_| limits(points, selected)),
    })
}

// Point coordinates stay in byte space. At its nonnegative bounds Rust and
// the editor both round half values up before applying neighboring limits.
fn byte(value: f64, low: f64, high: f64) -> f64 {
    let bounded = value.round().max(low).min(high);
    if bounded == 0.0 {
        0.0
    } else {
        bounded
    }
}

/// # Safety
/// `points` contains `count` ordered curve controls. `result` is disjoint.
#[no_mangle]
pub unsafe extern "C" fn edit_image_curve(
    points: *const [f64; 2],
    count: usize,
    operation: u32,
    index: usize,
    x: f64,
    y: f64,
    result: &mut [f64; 3],
) -> u32 {
    if !(2..=MAX_CURVE_POINTS).contains(&count) {
        return 0;
    }
    let points = unsafe { std::slice::from_raw_parts(points, count) };
    match operation {
        0 if index < count => {
            let previous = points[index];
            let bounded = if index == 0 || index + 1 == count {
                previous[0]
            } else {
                let [min, max] = limits(points, index);
                byte(x, min, max)
            };
            let output = byte(y, 0.0, 255.0);
            if [bounded, output] == previous {
                return 0;
            }
            *result = [index as f64, bounded, output];
            1
        }
        1 if (0.0..=255.0).contains(&x) && (0.0..=255.0).contains(&y) => {
            let x = byte(x, 0.0, 255.0);
            let at = points.partition_point(|point| point[0] < x);
            if points.get(at).is_some_and(|point| point[0] == x) {
                *result = [at as f64, x, points[at][1]];
                2
            } else if count < MAX_CURVE_POINTS {
                *result = [at as f64, x, byte(y, 0.0, 255.0)];
                3
            } else {
                0
            }
        }
        2 if index > 0 && index < count - 1 => {
            let [x, y] = points[index];
            *result = [index as f64, x, y];
            4
        }
        _ => 0,
    }
}

pub(super) fn histogram(bytes: &[u8]) -> Option<[String; 4]> {
    const BINS: usize = 256;
    const CHANNEL_BYTES: usize = BINS * size_of::<f64>();
    let channels = <&[u8; 4 * CHANNEL_BYTES]>::try_from(bytes).ok()?;
    let mut paths = std::array::from_fn(|_| String::with_capacity(3000));
    for (channel, path) in channels.chunks_exact(CHANNEL_BYTES).zip(&mut paths) {
        path.push_str("M0 255");
        for (x, &bin) in channel.as_chunks::<8>().0.iter().enumerate() {
            let height = f64::from_le_bytes(bin);
            if !(0.0..=255.0).contains(&height) {
                return None;
            }
            // Match toFixed(1) for exact quarter ties. The other finite ties
            // in this range (x.75) already round up with Rust formatting.
            if height.fract() == 0.25 {
                let _ = write!(path, " L{x} {}.3", height.trunc());
            } else {
                let _ = write!(path, " L{x} {height:.1}");
            }
        }
        path.push_str(" L255 255Z");
    }
    Some(paths)
}
