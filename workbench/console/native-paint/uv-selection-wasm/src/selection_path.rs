//! Pointer sampling for freehand and polygon selection tools.

use super::{
    draft::{selection_bounds, snap_canvas_angle},
    Point,
};
use std::slice::{from_raw_parts, from_raw_parts_mut};

const PATH_LIMIT: usize = 256;

fn distance([x, y]: Point, [u, v]: Point, width: f64, height: f64) -> f64 {
    ((x - u) * width).hypot((y - v) * height)
}

/// Append a freehand sample or add a temporary cursor segment to its outline.
/// The low 16 bits of the result hold the retained point count and the high
/// 16 bits hold the displayed point count.
///
/// # Safety
/// The buffer has four writable bounds coordinates, then completed points
/// and space for one more. The completed count is between 1 and PATH_LIMIT.
#[no_mangle]
pub unsafe extern "C" fn selection_lasso_step(
    buffer: *mut f64,
    count: usize,
    u: f64,
    v: f64,
    width: f64,
    height: f64,
    finished: bool,
) -> u32 {
    let points = unsafe { from_raw_parts_mut(buffer.add(4).cast::<Point>(), count + 1) };
    let cursor = [u, v].map(|value| value.clamp(0.0, 1.0));
    let gap = distance(points[count - 1], cursor, width, height);
    let mut retained = count;
    let mut shown = count;
    if gap > 0.0 && (finished || gap >= 3.0) {
        if count == PATH_LIMIT {
            // Keep the even samples and the last endpoint so the next line
            // segment still starts at the user's last recorded position.
            retained = PATH_LIMIT / 2;
            for i in 0..retained {
                points[i] = points[i * 2];
            }
            points[retained] = points[count - 1];
            retained += 1;
        }
        points[retained] = cursor;
        retained += 1;
        shown = retained;
    } else if !finished && gap > 0.0 {
        points[retained] = cursor;
        shown += 1;
    }
    unsafe { selection_bounds(buffer, shown) };
    (retained as u32) | ((shown as u32) << 16)
}

#[no_mangle]
pub extern "C" fn selection_polygon_cursor(
    points: &mut [Point; 3],
    width: f64,
    height: f64,
    may_close: bool,
    snap: bool,
) -> u32 {
    let [raw, first, last] = *points;
    if may_close && distance(raw, first, width, height) <= 8.0 {
        points[0] = first;
        return 1;
    }
    let [x, y] = raw.map(|value| value.clamp(0.0, 1.0));
    let mut cursor = [x, y, last[0], last[1]];
    if snap {
        snap_canvas_angle(&mut cursor, true);
    }
    points[0] = [cursor[0], cursor[1]];
    if distance(points[0], last, width, height) >= 1.0 {
        2
    } else {
        0
    }
}

/// # Safety
/// Points holds count readable xy pairs. Zero count denotes a rectangle.
#[no_mangle]
pub unsafe extern "C" fn selection_has_shape(
    bounds: &[f64; 4],
    points: *const Point,
    count: usize,
) -> bool {
    let [left, top, right, bottom] = *bounds;
    let pixel = 1.0 / super::document_dimensions::GRID;
    if right - left < pixel || bottom - top < pixel {
        return false;
    }
    if count == 0 {
        return true;
    }
    let points = unsafe { from_raw_parts(points, count) };
    let first = points[0];
    let Some(second) = points.iter().find(|&&point| point != first) else {
        return false;
    };
    points
        .iter()
        .any(|point| *point != first && point != second)
}
