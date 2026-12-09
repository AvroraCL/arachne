//! Camera gestures, keyboard commands and the orientation widget.

use crate::mesh_vectors::{cross, difference, dot, Point};
use std::f64::consts::PI;
use std::slice::from_raw_parts;

fn length(point: Point) -> f64 {
    dot(point, point).sqrt()
}

fn scaled(point: Point, scale: f64) -> Point {
    point.map(|value| value * scale)
}

fn sum(a: Point, b: Point) -> Point {
    std::array::from_fn(|axis| a[axis] + b[axis])
}

fn normalized(point: Point) -> Point {
    let distance = length(point);
    scaled(
        point,
        if distance == 0.0 {
            1.0
        } else {
            distance.recip()
        },
    )
}

fn rotate(point: Point, axis: Point, angle: f64) -> Point {
    let half = angle * 0.5;
    let vector = scaled(axis, half.sin());
    let t = scaled(cross(vector, point), 2.0);
    sum(sum(point, scaled(t, half.cos())), cross(vector, t))
}

#[repr(C)]
pub struct Camera {
    eye: Point,
    target: Point,
    up: Point,
    fov: f64,
    height: f64,
    orthographic: f64,
}

impl Camera {
    fn tangent(&self) -> f64 {
        ((self.fov / 2.0) * (PI / 180.0)).tan()
    }

    fn span(&self, offset: Point) -> f64 {
        if self.orthographic != 0.0 {
            self.height
        } else {
            length(offset) * 2.0 * self.tangent()
        }
    }

    fn project(&mut self, orthographic: bool) {
        let offset = difference(self.eye, self.target);
        self.height = self.span(offset);
        self.orthographic = if orthographic { 1.0 } else { 0.0 };
        if !orthographic {
            self.eye = sum(
                self.target,
                scaled(normalized(offset), self.height / (2.0 * self.tangent())),
            );
        }
    }
}

#[no_mangle]
pub unsafe extern "C" fn parse_sidebar_value(input: *const u8, len: usize, field_unit: u32) -> f64 {
    let Ok(text) = std::str::from_utf8(unsafe { from_raw_parts(input, len) }) else {
        return f64::NAN;
    };
    let text = text.trim();
    let number = text.trim_end_matches(|c: char| c.is_ascii_alphabetic() || c == '°');
    let suffix = &text[number.len()..];
    let Ok(value) = number.trim_end().parse::<f64>() else {
        return f64::NAN;
    };
    // Unitless input is expressed in the unit shown on the field.
    match (field_unit, suffix) {
        (0..=3, "") | (1, "m") | (2, "mm") | (3, "°") => value,
        (1, "cm") => value / 100.0,
        (1, "mm") => value / 1000.0,
        (2, "cm") => value * 10.0,
        (2, "m") => value * 1000.0,
        _ => f64::NAN,
    }
}

#[no_mangle]
pub extern "C" fn translate_viewport_camera(pose: &mut [Point; 2], next_eye: &Point) {
    let shift = difference(*next_eye, pose[0]);
    pose[1] = sum(pose[1], shift);
    pose[0] = *next_eye;
}

#[no_mangle]
pub extern "C" fn project_viewport_camera(camera: &mut Camera, orthographic: bool) {
    camera.project(orthographic);
}

#[no_mangle]
pub extern "C" fn align_viewport_camera(
    camera: &mut Camera,
    orthographic: bool,
    direction: &Point,
    up: &Point,
) {
    camera.project(orthographic);
    let distance = length(difference(camera.eye, camera.target));
    camera.eye = sum(camera.target, scaled(normalized(*direction), distance));
    camera.up = *up;
}

#[no_mangle]
pub extern "C" fn move_viewport_camera(
    camera: &mut Camera,
    command: u32,
    x: f64,
    y: f64,
    height: f64,
) {
    let offset = difference(camera.eye, camera.target);
    let angle = PI / 12.0;
    let up = normalized(camera.up);
    let offset = match command {
        1 => {
            let forward = normalized(offset);
            let right = normalized(cross(up, forward));
            let screen_up = normalized(cross(forward, right));
            let span = camera.span(offset);
            let shift = sum(
                scaled(right, -x * span / height),
                scaled(screen_up, y * span / height),
            );
            camera.eye = sum(camera.eye, shift);
            camera.target = sum(camera.target, shift);
            return;
        }
        2 => {
            let factor = x.clamp(0.05, 20.0);
            camera.height = (camera.height * factor).max(1e-8);
            scaled(offset, factor)
        }
        3 => scaled(offset, -1.0),
        8 => {
            // Use the same turn per viewport height as the middle-button orbit.
            let radians = 2.0 * PI / height.max(1.0);
            let yawed = rotate(offset, up, -x * radians);
            let forward = normalized(yawed);
            let polar = dot(up, forward).clamp(-1.0, 1.0).acos();
            let pitch = (polar - y * radians).clamp(1e-6, PI - 1e-6) - polar;
            rotate(yawed, normalized(cross(up, forward)), pitch)
        }
        4 => rotate(offset, up, angle),
        5 => rotate(offset, up, -angle),
        _ => {
            let right = normalized(cross(up, normalized(offset)));
            let angle = if command == 6 { -angle } else { angle };
            camera.up = rotate(up, right, angle);
            rotate(offset, right, angle)
        }
    };
    camera.eye = sum(camera.target, offset);
}

#[no_mangle]
pub unsafe extern "C" fn viewport_navigation_command(
    key: *const u8,
    length: usize,
    ctrl: bool,
    blocked: bool,
) -> u32 {
    if blocked {
        return 0;
    }
    match (unsafe { from_raw_parts(key, length) }, ctrl) {
        (b"Space", true) => 1,
        (b"Numpad1", false) => 2,
        (b"Numpad1", true) => 3,
        (b"Numpad3", false) => 4,
        (b"Numpad3", true) => 5,
        (b"Numpad7", false) => 6,
        (b"Numpad7", true) => 7,
        (b"Numpad5", false) => 8,
        (b"NumpadDecimal" | b"KeyF", false) => 9,
        (b"Home", false) => 10,
        (b"NumpadDivide", false) => 11,
        (b"NumpadAdd", false) => 12,
        (b"NumpadSubtract", false) => 13,
        (b"Numpad4", false) => 14,
        (b"Numpad6", false) => 15,
        (b"Numpad8", false) => 16,
        (b"Numpad2", false) => 17,
        (b"Numpad9", false) => 18,
        (b"KeyH", false) => 19,
        _ => 0,
    }
}

fn depth_key(depth: f64) -> i64 {
    // Keep equal-depth SVG axes in their original order across camera frames.
    let units = depth * 1e6;
    let floor = units.floor();
    (floor + if units - floor >= 0.5 { 1.0 } else { 0.0 }) as i64
}

#[no_mangle]
pub extern "C" fn project_viewport_axes(
    matrix: &[f64; 16],
    axes: &[[f64; 2]; 6],
    output: &mut [[f64; 4]; 6],
) {
    let mut order = [0, 1, 2, 3, 4, 5];
    for (&[axis, direction], result) in axes.iter().zip(output.iter_mut()) {
        let index = axis as usize * 4;
        let [x, y, depth] = normalized(scaled(
            [matrix[index], matrix[index + 1], matrix[index + 2]],
            direction,
        ));
        let depth = if depth.abs() < 1e-8 { 0.0 } else { depth };
        *result = [
            ((36.0 + x * 24.0) * 1000.0).round() / 1000.0,
            ((36.0 - y * 24.0) * 1000.0).round() / 1000.0,
            depth,
            0.0,
        ];
    }
    order.sort_by_key(|&index| depth_key(output[index][2]));
    for (result, index) in output.iter_mut().zip(order) {
        result[3] = index as f64;
    }
}
