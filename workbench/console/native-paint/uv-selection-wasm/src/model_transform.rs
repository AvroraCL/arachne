//! Modal transform state for a frozen viewport camera and pivot.

use crate::{
    mesh_vectors::{dot, Point},
    model_gesture::{
        model_world_axis, numeric_model_delta, rotate_model_about_axis, start_model_pointer,
        track_model_rotation, update_model_pointer, ModelPointer, ModelView,
    },
    model_matrix::Matrix,
};
use serde::Serialize;
use std::slice::from_raw_parts;

#[derive(Serialize)]
pub(super) struct Description {
    axis: Option<usize>,
    exclude: bool,
    local: bool,
    entry: Option<String>,
    values: Option<Point>,
    error: &'static str,
}

pub struct ModelTransform {
    view: ModelView,
    pointer: ModelPointer,
    orientations: [[f64; 4]; 2],
    tracking: [f64; 2],
    action: u32,
    local: bool,
    perspective: bool,
    axis: Option<usize>,
    exclude: bool,
    stage: u8,
    typed: [Option<String>; 3],
    component: usize,
    multiple: bool,
    shift: bool,
    ctrl: bool,
    increment: f64,
    snap_delta: Option<Point>,
    values: Option<Point>,
    error: &'static str,
}

impl ModelTransform {
    fn is_local(&self) -> bool {
        self.local ^ (self.stage == 2)
    }

    fn frame(&self) -> [f64; 4] {
        self.orientations[usize::from(self.is_local())]
    }

    fn enabled(&self, index: usize) -> bool {
        self.axis.is_none_or(|axis| (axis == index) != self.exclude)
    }

    fn components(&self) -> impl Iterator<Item = usize> + '_ {
        (0..3).filter(|&axis| self.enabled(axis))
    }

    fn world_axis(&self, axis: usize) -> Point {
        let mut direction = [0.0; 3];
        model_world_axis(&mut direction, &self.frame(), axis);
        direction
    }

    fn suffixes(&self) -> &'static [(&'static str, f64)] {
        match self.action {
            0 => &[("mm", 0.001), ("cm", 0.01), ("m", 1.)],
            1 => &[("deg", 1.), ("°", 1.), ("rad", 180. / std::f64::consts::PI)],
            _ => &[("%", 0.01)],
        }
    }

    fn number(&self, text: &str) -> Result<f64, &'static str> {
        let (number, factor) = self
            .suffixes()
            .iter()
            .find_map(|&(suffix, scale)| text.strip_suffix(suffix).map(|raw| (raw, scale)))
            .unwrap_or((text, 1.));
        number
            .parse::<f64>()
            .ok()
            .map(|value| value * factor)
            .filter(|v| v.is_finite())
            .ok_or("继续输入数值和单位，或 Esc 取消")
    }

    fn key(&mut self, key: &[u8], shift: bool) -> bool {
        match key {
            [key @ (b'x' | b'y' | b'z')] => {
                let next = usize::from(key - b'x');
                let plane = shift && self.action != 1;
                if self.axis == Some(next) && self.exclude == plane {
                    self.stage = (self.stage + 1) % 3;
                    if self.stage == 0 {
                        self.axis = None;
                    }
                } else {
                    self.axis = Some(next);
                    self.exclude = plane;
                    self.stage = 1;
                }
                let count = self.components().count();
                self.component = self.component.min(count - 1);
            }
            // A bare number in a translation may still be followed by
            // "cm". Let that prefix reach the unit parser below.
            b"c" if self.axis.is_some()
                && !(self.action == 0
                    && self.typed[self.component]
                        .as_deref()
                        .is_some_and(|s| s.parse::<f64>().is_ok())) =>
            {
                self.axis = None;
                self.exclude = false;
                self.stage = 0;
            }
            b"tab" if self.action != 1 => {
                let count = self.components().count();
                if count < 2 {
                    return false;
                }
                self.component = (self.component + if shift { count - 1 } else { 1 }) % count;
                self.multiple = true;
                self.typed[self.component].get_or_insert_with(String::new);
            }
            b"backspace" => {
                if let Some(value) = &mut self.typed[self.component] {
                    value.pop();
                    if value.is_empty() {
                        self.typed[self.component] = None;
                    }
                }
            }
            b"delete" => {
                self.typed = [None, None, None];
                self.multiple = false;
                self.component = 0;
            }
            b"-" | b"+" => {
                let value = self.typed[self.component].get_or_insert_with(String::new);
                if value.starts_with('-') {
                    value.remove(0);
                } else if key == b"-" {
                    value.insert(0, '-');
                }
            }
            [key @ (b'0'..=b'9' | b'.' | b',')] => {
                let next = if *key == b',' { '.' } else { char::from(*key) };
                let value = self.typed[self.component].get_or_insert_with(String::new);
                if value.len() < 16
                    && (next != '.' || !value.contains('.'))
                    && !value.ends_with(|c: char| c.is_alphabetic() || matches!(c, '%' | '°'))
                {
                    value.push(next);
                }
            }
            _ => {
                let Ok(input) = std::str::from_utf8(key) else {
                    return false;
                };
                if input.chars().count() != 1 {
                    return false;
                }
                let Some(text) = self.typed[self.component].as_deref() else {
                    return false;
                };
                let split = text
                    .find(|c: char| c.is_alphabetic() || matches!(c, '%' | '°'))
                    .unwrap_or(text.len());
                let unit = format!("{}{}", &text[split..], input);
                if text[..split].parse::<f64>().is_err()
                    || !self.suffixes().iter().any(|(s, _)| s.starts_with(&unit))
                {
                    return false;
                }
                self.typed[self.component].as_mut().unwrap().push_str(input);
            }
        }
        true
    }

    fn result(&mut self, output: &mut Matrix) -> Result<(), &'static str> {
        let frame = self.frame();
        let neutral = if self.action == 2 { 1.0 } else { 0.0 };
        let mut values = [neutral; 3];
        let count = self.components().count();
        let entries = &self.typed[..count];
        if entries.iter().any(Option::is_some) {
            let mut numbers = entries.iter().map(|entry| match entry.as_deref() {
                None | Some("") => Ok(neutral),
                Some(text) => self.number(text),
            });
            let mut typed = [neutral; 3];
            for value in &mut typed[..count] {
                *value = numbers.next().unwrap()?;
            }
            let number = typed[self.component];
            if self.action == 1 {
                if number.abs() > 36_000.0 {
                    return Err("旋转角度超出范围");
                }
                values[0] = number;
            } else if self.multiple {
                for (index, value) in self.components().zip(typed) {
                    values[index] = value;
                }
            } else if self.action == 2 {
                for index in self.components() {
                    values[index] = number;
                }
            } else {
                values[self.components().next().unwrap()] = number;
            }
        } else if let Some(delta) = self.snap_delta {
            // Translate from a picked base to a surface target in the same
            // frozen frame as typed movement. Respect plane and axis locks.
            for axis in self.components() {
                values[axis] = dot(self.world_axis(axis), delta);
            }
        } else {
            self.pointer.orientation = frame;
            update_model_pointer(
                &self.view,
                &self.pointer,
                &mut values,
                self.action,
                self.axis.map_or(-1, |axis| axis as i32),
                self.exclude,
                self.shift,
                self.ctrl,
                self.increment,
                self.perspective,
            );
        }
        self.values = Some(values);
        if self.action == 1 {
            let axis = self
                .axis
                .map_or(self.pointer.normal, |axis| self.world_axis(axis));
            rotate_model_about_axis(output, &self.view.center, &axis, values[0]);
        } else if !numeric_model_delta(output, &values, &self.view.center, &frame, self.action) {
            return Err("变换数值超出范围，缩放倍数的绝对值至少为 0.01");
        }
        Ok(())
    }

    pub(super) fn describe(&self) -> Description {
        let entries = &self.typed[..self.components().count()];
        let entry = entries.iter().any(Option::is_some).then(|| {
            if self.multiple {
                entries
                    .iter()
                    .enumerate()
                    .map(|(index, value)| {
                        let text = value.as_deref().unwrap_or("·");
                        if index == self.component {
                            format!("[{text}]")
                        } else {
                            text.to_owned()
                        }
                    })
                    .collect::<Vec<_>>()
                    .join(", ")
            } else {
                self.typed[self.component].clone().unwrap_or_default()
            }
        });
        Description {
            axis: self.axis,
            exclude: self.exclude,
            local: self.is_local(),
            entry,
            values: self.values,
            error: self.error,
        }
    }
}

#[no_mangle]
pub extern "C" fn open_model_transform(
    view: &ModelView,
    orientations: &[[f64; 4]; 2],
    action: u32,
    local: bool,
    perspective: bool,
    x: f64,
    y: f64,
) -> *mut ModelTransform {
    let mut setup = [0.0; 8];
    start_model_pointer(view, &mut setup, x, y);
    let [x, y, u, v, nx, ny, nz, angle] = setup;
    let start = [x, y];
    let pointer = ModelPointer {
        start,
        current: start,
        screen_center: [u, v],
        normal: [nx, ny, nz],
        turned: 0.0,
        orientation: orientations[usize::from(local)],
    };
    Box::into_raw(Box::new(ModelTransform {
        view: *view,
        pointer,
        orientations: *orientations,
        tracking: [angle, 0.0],
        action,
        local,
        perspective,
        axis: None,
        exclude: false,
        stage: 0,
        typed: [None, None, None],
        component: 0,
        multiple: false,
        shift: false,
        ctrl: false,
        snap_delta: None,
        increment: if action == 1 { 5. } else { 0.1 },
        values: None,
        error: "",
    }))
}

#[no_mangle]
pub extern "C" fn move_model_transform(
    state: &mut ModelTransform,
    x: f64,
    y: f64,
    shift: bool,
    ctrl: bool,
) {
    state.pointer.current = [x, y];
    if state.action == 1 {
        let [u, v] = state.pointer.screen_center;
        track_model_rotation(&mut state.tracking, x - u, y - v);
        state.pointer.turned = state.tracking[1];
    }
    model_transform_modifiers(state, shift, ctrl);
}

#[no_mangle]
pub extern "C" fn model_transform_rebase(state: &mut ModelTransform) {
    if state.action == 0 {
        state.pointer.start = state.pointer.current;
        state.snap_delta = None;
    }
}

#[no_mangle]
pub extern "C" fn model_transform_snap_delta(
    state: &mut ModelTransform,
    dx: f64,
    dy: f64,
    dz: f64,
) {
    let delta = [dx, dy, dz];
    state.snap_delta = (state.action == 0 && delta.iter().all(|v| v.is_finite())).then_some(delta);
}

#[no_mangle]
pub extern "C" fn model_transform_increment(state: &mut ModelTransform, step: f64) {
    if step.is_finite() && (1e-6..=1e5).contains(&step) {
        state.increment = step;
    }
}

#[no_mangle]
pub extern "C" fn model_transform_modifiers(state: &mut ModelTransform, shift: bool, ctrl: bool) {
    state.shift = shift;
    state.ctrl = ctrl;
}

/// # Safety
/// The byte pointer has length initialized bytes and the state is live.
#[no_mangle]
pub unsafe extern "C" fn key_model_transform(
    state: &mut ModelTransform,
    bytes: *const u8,
    length: usize,
    shift: bool,
) -> bool {
    state.key(unsafe { from_raw_parts(bytes, length) }, shift)
}

#[no_mangle]
pub extern "C" fn model_transform_result(state: &mut ModelTransform, output: &mut Matrix) -> bool {
    let result = state.result(output);
    state.error = result.err().unwrap_or("");
    result.is_ok()
}

#[no_mangle]
pub extern "C" fn model_transform_guides(
    state: &ModelTransform,
    output: &mut [[f64; 4]; 3],
) -> usize {
    if state.axis.is_none() {
        return 0;
    }
    let mut count = 0;
    for axis in state.components() {
        let [x, y, z] = state.world_axis(axis);
        output[count] = [axis as f64, x, y, z];
        count += 1;
    }
    count
}

/// # Safety
/// State was returned by open_model_transform and has not been freed.
#[no_mangle]
pub unsafe extern "C" fn close_model_transform(state: *mut ModelTransform) {
    drop(unsafe { Box::from_raw(state) });
}
