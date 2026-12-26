//! Batched geometry for live selection gestures.

use std::ptr::slice_from_raw_parts_mut;
use std::slice::{from_raw_parts, from_raw_parts_mut};

type Point = [f64; 2];
const RESOLUTION: f64 = 4096.;

fn clamp(value: f64, low: f64, high: f64) -> f64 {
    value.max(low).min(high)
}

#[no_mangle]
pub extern "C" fn allocate_coordinates(length: usize) -> *mut f64 {
    Box::into_raw(vec![0.; length].into_boxed_slice()).cast()
}

/// # Safety
/// The pointer and length come from allocate_coordinates and are unborrowed.
#[no_mangle]
pub unsafe extern "C" fn release_coordinates(pointer: *mut f64, length: usize) {
    drop(unsafe { Box::from_raw(slice_from_raw_parts_mut(pointer, length)) });
}

/// # Safety
/// The buffer starts with four writable bounds coordinates followed by
/// count readable xy pairs.
#[no_mangle]
pub unsafe extern "C" fn selection_bounds(buffer: *mut f64, count: usize) {
    let values = unsafe { from_raw_parts_mut(buffer, 4 + 2 * count) };
    let (bounds, points) = values.split_at_mut(4);
    bounds.copy_from_slice(&[1., 1., 0., 0.]);
    for pair in points.chunks_exact(2) {
        let [x, y] = [pair[0], pair[1]];
        bounds[0] = bounds[0].min(x);
        bounds[1] = bounds[1].min(y);
        bounds[2] = bounds[2].max(x);
        bounds[3] = bounds[3].max(y);
    }
}

/// # Safety
/// Points has count writable xy pairs.
#[no_mangle]
pub unsafe extern "C" fn translate_selection(points: *mut Point, count: usize, dx: f64, dy: f64) {
    let points = unsafe { from_raw_parts_mut(points, count) };
    for [x, y] in points {
        *x = (*x + dx).clamp(0., 1.);
        *y = (*y + dy).clamp(0., 1.);
    }
}

pub(super) fn round_for_drag(value: f64) -> f64 {
    // JavaScript rounds ties toward positive infinity, including -0.5.
    let lower = value.floor();
    let rounded = if value - lower >= 0.5 {
        lower + 1.
    } else {
        lower
    };
    if rounded == 0. {
        0.0_f64.copysign(value)
    } else {
        rounded
    }
}

#[no_mangle]
pub extern "C" fn snap_canvas_angle(values: &mut [f64; 4], clip: bool) {
    let [x, y, u, v] = *values;
    let (dx, dy) = (x - u, y - v);
    let step = std::f64::consts::FRAC_PI_4;
    let angle = round_for_drag(dy.atan2(dx) / step) * step;
    let (sin, cos) = angle.sin_cos();
    let mut length = dx.hypot(dy);
    if clip {
        for (direction, origin) in [(cos, u), (sin, v)] {
            if direction.abs() >= 1e-9 {
                let edge = if direction > 0. { 1. - origin } else { origin };
                length = length.min(edge / direction.abs());
            }
        }
    }
    let result = [u + length * cos, v + length * sin];
    let result = if clip { result.map(|value| value.clamp(0., 1.)) } else { result };
    values[..2].copy_from_slice(&result);
}

pub(super) fn gradient_drag_point(values: &mut [f64; 4], snap: bool) {
    for value in &mut values[..2] {
        *value = value.clamp(0.0, 1.0);
    }
    if snap {
        snap_canvas_angle(values, true);
    }
}

#[no_mangle]
pub extern "C" fn shape_drag_bounds(values: &mut [f64; 4], centered: bool, square: bool) {
    let [x, y, u, v] = *values;
    let start = [x, y];
    let distances = [u - x, v - y];
    let limits = std::array::from_fn::<_, 2, _>(|i| {
        let origin = start[i];
        if centered {
            origin.min(1. - origin)
        } else if distances[i] < 0. {
            origin
        } else {
            1. - origin
        }
    });
    let span = if square {
        [distances[0].abs().max(distances[1].abs()).min(limits[0]).min(limits[1]); 2]
    } else {
        [distances[0].abs().min(limits[0]), distances[1].abs().min(limits[1])]
    };
    for i in 0..2 {
        let negative = distances[i] < 0.;
        values[2 * i] = start[i] - if centered || negative { span[i] } else { 0. };
        values[2 * i + 1] = start[i] + if centered || !negative { span[i] } else { 0. };
    }
}

#[no_mangle]
pub extern "C" fn shape_drag_placement(values: &mut [f64; 5]) {
    let [left, right, top, bottom, _] = *values;
    let width = round_for_drag((right - left) * RESOLUTION);
    let height = round_for_drag((bottom - top) * RESOLUTION);
    *values = [width, height, (left + right) / 2., (top + bottom) / 2., width.max(height) / RESOLUTION];
}

#[no_mangle]
pub extern "C" fn selection_drag_delta(bounds: &mut [f64; 4], dx: f64, dy: f64, snap_pixels: bool) {
    selection_frame_drag(bounds, dx, dy, snap_pixels, &[0., 0., 1., 1.]);
}

#[no_mangle]
pub extern "C" fn selection_frame_drag(
    bounds: &mut [f64; 4], dx: f64, dy: f64, snap_pixels: bool, frame: &[f64; 4],
) {
    // A sampled selection is clipped at pixel centers by the native rasterizer.
    // Restrict movement to those same rows, even on half-pixel 8K frames.
    let edges = if snap_pixels {
        frame.map(|edge| (edge * RESOLUTION - 0.5).ceil() / RESOLUTION)
    } else {
        *frame
    };
    for (axis, delta) in [dx, dy].into_iter().enumerate() {
        // A crop can leave a saved path partly outside the visible frame.
        // Allow bringing it back without moving it on a stationary click.
        let low = (edges[axis] - bounds[axis]).min(0.);
        let high = (edges[axis + 2] - bounds[axis + 2]).max(0.);
        let delta = clamp(delta, low, high);
        bounds[axis] = if snap_pixels {
            round_for_drag(delta * RESOLUTION) / RESOLUTION
        } else {
            delta
        };
    }
}

#[no_mangle]
pub extern "C" fn selection_marquee(
    values: &mut [f64; 6],
    x: f64,
    y: f64,
    centered: bool,
    square: bool,
) {
    selection_frame_marquee(values, x, y, centered, square, &[0., 0., 1., 1.], 1.);
}

#[no_mangle]
pub extern "C" fn selection_frame_marquee(
    values: &mut [f64; 6],
    x: f64,
    y: f64,
    centered: bool,
    square: bool,
    frame: &[f64; 4],
    aspect: f64,
) {
    let start = [values[0], values[1]];
    let mut end = [x - values[2], y - values[3]];
    let mut limits = [0.; 2];
    for i in 0..2 {
        let (lo, hi) = (frame[i], frame[i + 2]);
        limits[i] = (start[i] - lo).min(hi - start[i]).max(0.);
        end[i] = if centered {
            clamp(end[i], start[i] - limits[i], start[i] + limits[i])
        } else {
            clamp(end[i], lo, hi)
        };
    }
    if square {
        // Constrain in displayed document pixels, not in the backing grid.
        let scale = [1., if aspect.is_finite() && aspect > 0. { aspect } else { 1. }];
        let delta = [end[0] - start[0], end[1] - start[1]];
        let signs = delta.map(|n| if n < 0. { -1. } else { 1. });
        let mut side = delta[0].abs().max(delta[1].abs() * scale[1]);
        for i in 0..2 {
            let limit = if centered {
                limits[i]
            } else if signs[i] < 0. {
                start[i] - frame[i]
            } else {
                frame[i + 2] - start[i]
            };
            side = side.min(limit * scale[i]);
        }
        for i in 0..2 {
            end[i] = start[i] + signs[i] * side / scale[i];
        }
    }
    let first = if centered {
        [2. * start[0] - end[0], 2. * start[1] - end[1]]
    } else {
        start
    };
    *values = [
        end[0],
        end[1],
        first[0].min(end[0]),
        first[1].min(end[1]),
        first[0].max(end[0]),
        first[1].max(end[1]),
    ];
}

fn decimal(bytes: &[u8]) -> Option<(f64, &[u8])> {
    let mut end = 0;
    let mut value = 0.;
    for &byte in bytes {
        if !byte.is_ascii_digit() {
            break;
        }
        value = value * 10. + f64::from(byte - b'0');
        end += 1;
    }
    (end != 0).then(|| (value, &bytes[end..]))
}

/// # Safety
/// Path contains length readable bytes. The marching-ants format uses
/// independent horizontal and vertical runs, with 'M' starting each run.
#[no_mangle]
pub unsafe extern "C" fn hit_selection_outline(
    path: *const u8,
    length: usize,
    x: f64,
    y: f64,
) -> bool {
    let bytes = unsafe { from_raw_parts(path, length) };
    let mut inside = false;
    for run in bytes.split(|&byte| byte == b'M').skip(1) {
        let Some((col, rest)) = decimal(run) else {
            continue;
        };
        if col <= x {
            continue;
        }
        let Some(rest) = rest.strip_prefix(b" ") else {
            continue;
        };
        let Some((top, rest)) = decimal(rest) else {
            continue;
        };
        let Some(rest) = rest.strip_prefix(b"V") else {
            continue;
        };
        if let Some((bottom, _)) = decimal(rest) {
            inside ^= top <= y && y < bottom;
        }
    }
    inside
}
