//! Coordinate transforms between the drawing grid and the browser canvas.

use std::f64::consts::PI;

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
        let (x, y) = (x - center_x, y - center_y);
        *output = [
            u0 + (cos * x + sin * y) * sign / width,
            v0 + (-sin * x + cos * y) / height,
        ];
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

#[no_mangle]
pub extern "C" fn image_canvas_direction(degrees: f64, cos: f64, sin: f64, sign: f64) -> f64 {
    let (y, x) = (degrees * PI / 180.).sin_cos();
    let x = x * sign;
    (sin * x + cos * y).atan2(cos * x - sin * y) * 180. / PI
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
