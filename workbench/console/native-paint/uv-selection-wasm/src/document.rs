//! Canvas edits authored by the workbench and the browser dimensions they produce.

use super::document_dimensions::{default_frame, GRID};

fn integer(value: f64) -> bool {
    value.is_finite() && value.fract() == 0.0
}

#[no_mangle]
pub extern "C" fn valid_document_dimensions(width: f64, height: f64) -> bool {
    [width, height]
        .into_iter()
        .all(|n| integer(n) && (1.0..=8192.0).contains(&n))
}

#[no_mangle]
pub extern "C" fn initial_document_frame(output: &mut [f64; 4], width: f64, height: f64) {
    *output = default_frame(width, height);
}

#[no_mangle]
pub extern "C" fn valid_document_frame(frame: &[f64; 4]) -> bool {
    let [x, y, w, h] = *frame;
    frame.iter().all(|n| n.is_finite())
        && w > 0.0
        && h > 0.0
        && x >= 0.0
        && y >= 0.0
        && x + w <= GRID + 1e-7
        && y + h <= GRID + 1e-7
}

#[no_mangle]
pub extern "C" fn document_frame_clip(frame: &mut [f64; 4]) {
    let [x, y, w, h] = *frame;
    *frame = [x / GRID, y / GRID, (x + w) / GRID, (y + h) / GRID];
}

/// Apply a canvas edit. Status codes identify the field or bounds check that failed.
#[no_mangle]
pub extern "C" fn resize_document_frame(
    frame: &mut [f64; 4],
    mode: u32,
    old_w: f64,
    old_h: f64,
    width: f64,
    height: f64,
    anchor: f64,
    left: f64,
    top: f64,
) -> u32 {
    if !valid_document_dimensions(width, height) {
        return 1;
    }
    if mode == 0 {
        return 0;
    }
    let (dx, dy) = if mode == 1 {
        if !integer(left)
            || !integer(top)
            || left < 0.0
            || top < 0.0
            || left + width > old_w
            || top + height > old_h
        {
            return 2;
        }
        (left, top)
    } else {
        if !integer(anchor) || !(0.0..=8.0).contains(&anchor) {
            return 3;
        }
        (
            ((old_w - width) * (anchor % 3.0) / 2.0).floor(),
            ((old_h - height) * (anchor / 3.0).floor() / 2.0).floor(),
        )
    };
    let [x, y, w, h] = *frame;
    let (sx, sy) = (w / old_w, h / old_h);
    let next = [x + dx * sx, y + dy * sy, width * sx, height * sy];
    if !valid_document_frame(&next) {
        return 4;
    }
    *frame = next;
    0
}

fn rounded_dimensions(width: f64, height: f64, scale: f64) -> [f64; 2] {
    [
        (width * scale).round().max(1.0),
        (height * scale).round().max(1.0),
    ]
}

#[no_mangle]
pub extern "C" fn document_preview_dimensions(
    output: &mut [f64; 2],
    width: f64,
    height: f64,
    frame_width: f64,
    frame_height: f64,
    resolution: f64,
) {
    *output = if resolution == GRID && width.max(height)<=GRID {
        [width, height]
    } else {
        let scale =
            (resolution / GRID * frame_width.max(frame_height) / width.max(height)).min(1.0);
        rounded_dimensions(width, height, scale)
    };
}

#[no_mangle]
pub extern "C" fn fit_document_box(
    output: &mut [f64; 2],
    width: f64,
    height: f64,
    limit_w: f64,
    limit_h: f64,
) {
    *output = rounded_dimensions(
        width,
        height,
        (limit_w / width).min(limit_h / height).min(1.0),
    );
}

#[no_mangle]
pub extern "C" fn document_thumbnail_dimensions(
    output: &mut [f64; 2],
    width: f64,
    height: f64,
    limit: f64,
) {
    *output = rounded_dimensions(width, height, (limit / width.max(height)).min(1.0));
}

#[no_mangle]
pub extern "C" fn proportional_document_dimension(value: f64, other: f64, original: f64) -> f64 {
    (value * other / original).round().max(1.0)
}

#[no_mangle]
pub extern "C" fn document_aspect(output: &mut [f64; 2], width: u32, height: u32) {
    let (mut a, mut b) = (width, height);
    while b != 0 {
        (a, b) = (b, a % b);
    }
    *output = [f64::from(width / a), f64::from(height / a)];
}

#[no_mangle]
pub extern "C" fn document_crop_pointer(
    output: &mut [f64; 2],
    width: f64,
    height: f64,
    u: f64,
    v: f64,
) {
    *output = [
        (width * u.clamp(0.0, 1.0)).round(),
        (height * v.clamp(0.0, 1.0)).round(),
    ];
}

/// Turn the dragged corners into the same integer crop submitted by the dialog.
#[no_mangle]
pub extern "C" fn drag_document_crop(
    bounds: &mut [f64; 4],
    width: f64,
    height: f64,
    x: f64,
    y: f64,
    edges: u32,
) {
    let [mut l, mut t, mut r, mut b] = *bounds;
    if edges == 0 {
        r = x;
        b = y;
    } else {
        if edges & 1 != 0 {
            l = x.min(r - 1.0);
        }
        if edges & 2 != 0 {
            r = x.max(l + 1.0);
        }
        if edges & 4 != 0 {
            t = y.min(b - 1.0);
        }
        if edges & 8 != 0 {
            b = y.max(t + 1.0);
        }
    }
    *bounds = [
        (width - 1.0).min(l.min(r)),
        (height - 1.0).min(t.min(b)),
        (r - l).abs().max(1.0),
        (b - t).abs().max(1.0),
    ];
}
