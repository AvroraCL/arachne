//! Spatial operations for the material and brush node editors.

use std::slice::{from_raw_parts, from_raw_parts_mut};

type Point = [f64; 2];
type BoxRecord = [f64; 4];

fn bounds([x, y, reroute, height]: BoxRecord) -> BoxRecord {
    let width = if reroute != 0. { 20. } else { 224. };
    [x, y, x + width, y + height]
}

/// # Safety
/// The input is count initialized node records. The output has three writable doubles.
#[no_mangle]
pub unsafe extern "C" fn fit_node_view(
    nodes: *const BoxRecord,
    count: usize,
    output: &mut [f64; 3],
    width: f64,
    height: f64,
    reveal_only: bool,
) -> bool {
    let boxes = unsafe { from_raw_parts(nodes, count) };
    let Some((&first, rest)) = boxes.split_first() else {
        return false;
    };
    let [left, top, right, bottom] = rest.iter().fold(bounds(first), |acc, &record| {
        let [l, t, r, b] = bounds(record);
        [acc[0].min(l), acc[1].min(t), acc[2].max(r), acc[3].max(b)]
    });
    if reveal_only {
        let [scale, x, y] = *output;
        if left * scale + x < 16. || right * scale + x > width - 16. {
            output[1] = 16. - left * scale;
        }
        if top * scale + y < 16. || bottom * scale + y > height - 16. {
            output[2] = 16. - top * scale;
        }
    } else {
        let w = right - left;
        let h = bottom - top;
        let scale = ((width - 80.) / w).min((height - 64.) / h).clamp(0.01, 1.);
        *output = [
            scale,
            (width - w * scale) * 0.5 - left * scale,
            (height - h * scale) * 0.5 - top * scale,
        ];
    }
    true
}

/// # Safety
/// The input is count initialized node records. The separate output has four
/// geometry fields followed by room for count indices.
#[no_mangle]
pub unsafe extern "C" fn marquee_node_view(
    nodes: *const BoxRecord,
    count: usize,
    output: *mut f64,
    start_x: f64,
    start_y: f64,
    x: f64,
    y: f64,
) -> usize {
    let nodes = unsafe { from_raw_parts(nodes, count) };
    let output = unsafe { from_raw_parts_mut(output, count + 4) };
    let [left, top, right, bottom] = [
        start_x.min(x),
        start_y.min(y),
        start_x.max(x),
        start_y.max(y),
    ];
    output[..4].copy_from_slice(&[left, top, right - left, bottom - top]);
    let mut hits = 0;
    for (index, &node) in nodes.iter().enumerate() {
        let [l, t, r, b] = bounds(node);
        if l < right && r > left && t < bottom && b > top {
            output[4 + hits] = index as f64;
            hits += 1;
        }
    }
    hits
}

fn round_node(value: f64) -> f64 {
    let floor = value.floor();
    floor + if value - floor >= 0.5 { 1. } else { 0. }
}

/// # Safety
/// The buffer has count initialized, writable x/y pairs.
#[no_mangle]
pub unsafe extern "C" fn drag_nodes(
    positions: *mut Point,
    count: usize,
    start_x: f64,
    start_y: f64,
    x: f64,
    y: f64,
    snap: bool,
) {
    let (mut dx, mut dy) = (x - start_x, y - start_y);
    if snap {
        dx = round_node(dx / 20.) * 20.;
        dy = round_node(dy / 20.) * 20.;
    }
    for point in unsafe { from_raw_parts_mut(positions, count) } {
        *point = [round_node(point[0] + dx), round_node(point[1] + dy)];
    }
}

#[no_mangle]
pub extern "C" fn node_view_point(
    output: &mut Point,
    x: f64,
    y: f64,
    pan_x: f64,
    pan_y: f64,
    scale: f64,
) {
    *output = [(x - pan_x) / scale, (y - pan_y) / scale];
}

/// # Safety
/// The input is count initialized [left, top, width, height] records.
#[no_mangle]
pub unsafe extern "C" fn nearest_node_port(
    ports: *const BoxRecord,
    count: usize,
    x: f64,
    y: f64,
) -> i32 {
    let mut nearest = -1;
    let mut best = 16. * 16.;
    for (index, &[left, top, width, height]) in
        unsafe { from_raw_parts(ports, count) }.iter().enumerate()
    {
        if width == 0. || height == 0. {
            continue;
        }
        let dx = x - left - width * 0.5;
        let dy = y - top - height * 0.5;
        let distance = dx * dx + dy * dy;
        if distance < best {
            nearest = index as i32;
            best = distance;
        }
    }
    nearest
}
