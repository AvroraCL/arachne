//! Coordinate transforms between the drawing grid and the browser canvas.

use crate::document_dimensions::GRID;
use std::f64::consts::PI;

#[inline]
fn from_client(
    [x, y]: [f64; 2],
    [center_x, center_y]: [f64; 2],
    [width, height, u0, v0, cos, sin, sign]: [f64; 7],
) -> [f64; 2] {
    let (x, y) = (x - center_x, y - center_y);
    [
        u0 + (cos * x + sin * y) * sign / width,
        v0 + (-sin * x + cos * y) / height,
    ]
}

#[no_mangle]
pub extern "C" fn image_canvas_rotation(degrees: f64, output: &mut [f64; 2]) {
    let angle = degrees * PI / 180.;
    let (sin, cos) = angle.sin_cos();
    *output = [cos, sin];
}

#[no_mangle]
pub extern "C" fn map_image_canvas_point(
    output: &mut [f64; 2],
    mode: u8,
    x: f64,
    y: f64,
    width: f64,
    height: f64,
    u0: f64,
    v0: f64,
    cos: f64,
    sin: f64,
    sign: f64,
    center_x: f64,
    center_y: f64,
    left: f64,
    top: f64,
) {
    if mode == 1 {
        *output = from_client(
            [x, y],
            [center_x, center_y],
            [width, height, u0, v0, cos, sin, sign],
        );
        return;
    }
    let (x, y) = ((x - u0) * width * sign, (y - v0) * height);
    let (x, y) = (cos * x - sin * y, sin * x + cos * y);
    *output = if mode == 2 {
        [center_x + x - left, center_y + y - top]
    } else {
        [x, y]
    };
}

/// Convert the visible client rectangle to one pair of limits per editing axis.
#[no_mangle]
pub extern "C" fn image_canvas_visible_pixels(
    output: &mut [[f64; 2]; 2],
    width: f64,
    height: f64,
    u0: f64,
    v0: f64,
    cos: f64,
    sin: f64,
    sign: f64,
    center_x: f64,
    center_y: f64,
    left: f64,
    top: f64,
    right: f64,
    bottom: f64,
) {
    let axes = [width, height, u0, v0, cos, sin, sign];
    let center = [center_x, center_y];
    let corners = [[left, top], [right, top], [right, bottom], [left, bottom]]
        .map(|point| from_client(point, center, axes));
    for (axis, range) in output.iter_mut().enumerate() {
        let values = corners.map(|corner| corner[axis]);
        if values.iter().any(|value| value.is_nan()) {
            *range = [f64::NAN; 2];
            continue;
        }
        let low = values.into_iter().fold(f64::INFINITY, f64::min) * GRID;
        let high = values.into_iter().fold(f64::NEG_INFINITY, f64::max) * GRID;
        // An off-canvas viewport retains its empty, reversed intersection.
        *range = [low.max(0.), high.min(GRID)];
    }
}

#[no_mangle]
pub extern "C" fn image_canvas_direction(degrees: f64, cos: f64, sin: f64, sign: f64) -> f64 {
    let (y, x) = (degrees * PI / 180.).sin_cos();
    let x = x * sign;
    (sin * x + cos * y).atan2(cos * x - sin * y) * 180. / PI
}

/// The renderer rotates the tip in grid space before the image is stretched.
/// Recover the ellipse axes on screen from the scaled tip's covariance matrix.
#[no_mangle]
pub extern "C" fn image_brush_outline(
    output: &mut [f64; 3], aspect: f64, roundness: f64, degrees: f64,
) {
    if aspect == 1.0 || degrees == 0.0 || roundness == 1.0 {
        let angle = if roundness == 1.0 && aspect != 1.0 { 0.0 } else { degrees };
        *output = [1.0, roundness * aspect, angle];
        return;
    }
    let (s, c) = degrees.to_radians().sin_cos();
    let r2 = roundness * roundness;
    let xx = c * c + r2 * s * s;
    let yy = aspect * aspect * (s * s + r2 * c * c);
    let xy = aspect * (1.0 - r2) * s * c;
    let major = ((xx + yy + (xx - yy).hypot(2.0 * xy)) * 0.5).sqrt();
    let angle = 0.5 * (2.0 * xy).atan2(xx - yy).to_degrees();
    *output = [major, aspect * roundness / major, angle];
}

#[no_mangle]
pub extern "C" fn image_canvas_matrix(values: &mut [f64; 6], scale: f64) {
    let [x, y, u, v, a, b] = *values;
    *values = [
        (u - x) / scale,
        (v - y) / scale,
        (a - x) / scale,
        (b - y) / scale,
        x,
        y,
    ];
}

#[no_mangle]
pub extern "C" fn fit_canvas(
    width: f64,
    height: f64,
    viewport_width: f64,
    viewport_height: f64,
    padding: f64,
    maximum: f64,
) -> f64 {
    if padding == 0. && (viewport_width == 0. || viewport_height == 0.) {
        return 1.;
    }
    let available = [viewport_width, viewport_height].map(|value| (value - padding).max(1.));
    (available[0] / width)
        .min(available[1] / height)
        .min(maximum)
}

fn clamp_zoom(zoom: f64, minimum: f64, maximum: f64) -> f64 {
    minimum.max(zoom.min(maximum))
}

/// Pan is expressed in the same coordinates as the anchor, relative to the same origin.
#[no_mangle]
pub extern "C" fn zoom_canvas_pose(
    pose: &mut [f64; 3],
    target: f64,
    minimum: f64,
    maximum: f64,
    x: f64,
    y: f64,
) {
    if target.is_nan() {
        return;
    }
    let [scale, pan_x, pan_y] = *pose;
    let zoom = clamp_zoom(target, minimum, maximum);
    let ratio = zoom / scale;
    *pose = [zoom, x + (pan_x - x) * ratio, y + (pan_y - y) * ratio];
}

#[no_mangle]
pub extern "C" fn canvas_wheel_factor(
    delta: f64,
    mode: u8,
    viewport_height: f64,
    sensitivity: f64,
    exponent_limit: f64,
) -> f64 {
    let unit = match mode {
        1 => 16.,
        2 => viewport_height,
        _ => 1.,
    };
    (-delta * unit * sensitivity)
        .clamp(-exponent_limit, exponent_limit)
        .exp()
}

#[no_mangle]
pub extern "C" fn canvas_drag_pan(
    output: &mut [f64; 2],
    origin_x: f64,
    origin_y: f64,
    delta_x: f64,
    delta_y: f64,
) {
    *output = [origin_x + delta_x, origin_y + delta_y];
}

fn uv_extent(width: f64, height: f64) -> f64 {
    width.min(height).max(0.)
}

#[no_mangle]
pub extern "C" fn uv_canvas_zoom_percent(scale: f64, width: f64, height: f64) -> f64 {
    uv_extent(width, height) * scale / GRID * 100.
}

#[no_mangle]
pub extern "C" fn uv_canvas_scale(percent: f64, width: f64, height: f64) -> f64 {
    let extent = uv_extent(width, height);
    if extent == 0. || !percent.is_finite() {
        return f64::NAN;
    }
    percent.clamp(1., 1600.) / 100. * GRID / extent
}

#[no_mangle]
pub extern "C" fn uv_canvas_resize_scale(
    scale: f64,
    width: f64,
    height: f64,
    next_width: f64,
    next_height: f64,
) -> f64 {
    let before = uv_extent(width, height);
    let after = uv_extent(next_width, next_height);
    if before == 0. || after == 0. {
        scale
    } else {
        scale * before / after
    }
}

/// Fit an image-space rectangle to the drawing area, then center it under the view orientation.
#[no_mangle]
pub extern "C" fn fit_oriented_canvas_region(
    output: &mut [f64; 3],
    width: f64,
    height: f64,
    viewport_width: f64,
    viewport_height: f64,
    x: f64,
    y: f64,
    angle: f64,
    mirrored: bool,
    minimum: f64,
    maximum: f64,
) {
    let (sin, cos) = (angle * PI / 180.).sin_cos();
    let zoom = clamp_zoom(
        fit_canvas(
            width * cos.abs() + height * sin.abs(),
            width * sin.abs() + height * cos.abs(),
            viewport_width,
            viewport_height,
            48.,
            f64::INFINITY,
        ),
        minimum,
        maximum,
    );
    let x = x * if mirrored { -zoom } else { zoom };
    let y = y * zoom;
    *output = [zoom, -x * cos + y * sin, -x * sin - y * cos];
}

/// Calculate image placement and the clipped vertical comparison handle.
#[no_mangle]
pub extern "C" fn render_canvas_pose(
    output: &mut [f64; 9],
    width: f64,
    height: f64,
    viewport_width: f64,
    viewport_height: f64,
    zoom: f64,
    pan_x: f64,
    pan_y: f64,
    wipe: f64,
) {
    let scale = if zoom.is_nan() {
        fit_canvas(width, height, viewport_width, viewport_height, 0., 1.)
    } else {
        zoom
    };
    let displayed_width = width * scale;
    let displayed_height = height * scale;
    let x_limit = (displayed_width / 2. + viewport_width / 2. - 22.).max(0.);
    let y_limit = (displayed_height / 2. + viewport_height / 2. - 22.).max(0.);
    let x = pan_x.clamp(-x_limit, x_limit);
    let y = pan_y.clamp(-y_limit, y_limit);
    let handle_x = viewport_width / 2. + x + (wipe - 0.5) * displayed_width;
    let center_y = viewport_height / 2. + y;
    let top = (center_y - displayed_height / 2.).max(0.);
    let bottom = (center_y + displayed_height / 2.).min(viewport_height);
    *output = [
        scale,
        x,
        y,
        displayed_width,
        displayed_height,
        handle_x,
        top,
        (bottom - top).max(0.),
        if handle_x >= 0. && handle_x <= viewport_width && bottom > top {
            1.
        } else {
            0.
        },
    ];
}
