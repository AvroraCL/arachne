//! Geometry shared by the UV selection overlay and its transform controls.

use super::{draft::round_for_drag, Point};
use std::{
    f64::consts::{PI, TAU},
    sync::OnceLock,
};

const RESOLUTION: f64 = 4096.0;
const ELLIPSE_COUNT: usize = 192;
static ELLIPSE: OnceLock<[Point; ELLIPSE_COUNT]> = OnceLock::new();

fn rotate([x, y]: Point, angle: f64) -> Point {
    let angle = angle * PI / 180.0;
    let (sin, cos) = angle.sin_cos();
    [x * cos - y * sin, x * sin + y * cos]
}

fn normalize(angle: f64) -> f64 {
    ((angle + 180.0) % 360.0 + 360.0) % 360.0 - 180.0
}

fn difference([x, y]: Point, [u, v]: Point) -> Point {
    [x - u, y - v]
}

#[repr(C)]
pub struct Draft {
    rect: [f64; 4],
    offset: Point,
    scale: Point,
    angle: f64,
    image_at: Point,
    image_angle: f64,
    stretch: Point,
}

impl Draft {
    fn center(&self) -> Point {
        let [left, top, right, bottom] = self.rect;
        [(left + right) / 2.0, (top + bottom) / 2.0]
    }

    fn offset_range(&self, axis: usize, image: bool) -> Point {
        if image {
            [-self.image_at[axis], 1.0 - self.image_at[axis]]
        } else {
            [-2.0, 2.0]
        }
    }

    fn scale_range(&self, axis: usize) -> Point {
        let magnitude = self.stretch[axis].abs();
        [0.05 / magnitude, 8.0 / magnitude]
    }

    fn relative_scale(&self, axis: usize, value: f64) -> f64 {
        let [min, max] = self.scale_range(axis);
        value.clamp(min, max).copysign(self.scale[axis])
    }
}

#[no_mangle]
pub extern "C" fn drag_selection_draft(
    draft: &mut Draft,
    kind: u32,
    image: bool,
    constrained: bool,
    x: f64,
    y: f64,
    u: f64,
    v: f64,
) {
    if kind == 0 {
        let mut delta = difference([u, v], [x, y]);
        if constrained {
            let axis = usize::from(delta[0].abs() >= delta[1].abs());
            delta[axis] = 0.0;
        }
        for (axis, delta) in delta.into_iter().enumerate() {
            let [min, max] = draft.offset_range(axis, image);
            draft.offset[axis] = (draft.offset[axis] + delta).clamp(min, max);
        }
        return;
    }
    let [cx, cy] = draft.center();
    let pivot = [cx + draft.offset[0], cy + draft.offset[1]];
    let start = difference([x, y], pivot);
    let end = difference([u, v], pivot);
    if kind == 1 {
        let angle =
            normalize(draft.angle + (end[1].atan2(end[0]) - start[1].atan2(start[0])) * 180.0 / PI);
        draft.angle = if constrained {
            round_for_drag(angle / 15.0) * 15.0
        } else {
            angle
        };
    } else {
        let angle = -(draft.image_angle + draft.angle);
        let [a, b] = [rotate(start, angle), rotate(end, angle)];
        let mut scale = std::array::from_fn(|i| {
            let denominator = if a[i] == 0.0 { 0.00001 } else { a[i] };
            draft.relative_scale(i, draft.scale[i].abs() * b[i] / denominator)
        });
        if constrained {
            let ratio = (scale[0] / draft.scale[0]).min(scale[1] / draft.scale[1]);
            scale = std::array::from_fn(|i| draft.relative_scale(i, draft.scale[i].abs() * ratio));
        }
        draft.scale = scale;
    }
}

#[no_mangle]
pub extern "C" fn selection_draft_controls(draft: &Draft, output: &mut [[f64; 3]; 5], image: bool) {
    for axis in 0..2 {
        let [low, high] = draft.offset_range(axis, image);
        output[axis] = [draft.offset[axis], low, high].map(|value| value * RESOLUTION);
        let [low, high] = draft.scale_range(axis);
        output[axis + 2] = [draft.scale[axis].abs(), low, high].map(|value| value * 100.0);
    }
    output[4] = [draft.angle, -360.0, 360.0];
    for [value, low, high] in output {
        *value = value.clamp(*low, *high);
    }
}

#[no_mangle]
pub extern "C" fn selection_draft_point(draft: &Draft, output: &mut Point, x: f64, y: f64) {
    let [cx, cy] = draft.center();
    let [u, v] = rotate(
        [(x - cx) * draft.scale[0], (y - cy) * draft.scale[1]],
        draft.image_angle + draft.angle,
    );
    *output = [cx + u + draft.offset[0], cy + v + draft.offset[1]];
}

#[no_mangle]
pub extern "C" fn selection_rotation_handle(points: &mut [Point; 5], width: f64, height: f64) {
    let pivot = points[4];
    let mut fallback = points[0];
    for (i, [a, b]) in [[0, 1], [2, 3], [1, 2], [3, 0]].into_iter().enumerate() {
        let midpoint = [
            (points[a][0] + points[b][0]) / 2.0,
            (points[a][1] + points[b][1]) / 2.0,
        ];
        let [dx, dy] = difference(midpoint, pivot);
        let length = dx.hypot(dy);
        let length = if length == 0.0 { 1.0 } else { length };
        let handle = [
            midpoint[0] + dx * 23.0 / length,
            midpoint[1] + dy * 23.0 / length,
        ];
        if i == 0 {
            fallback = handle;
        }
        let [x, y] = handle;
        if x >= 8.0 && y >= 8.0 && x <= width - 8.0 && y <= height - 8.0 {
            points[4] = handle;
            return;
        }
    }
    points[4] = fallback;
}

#[no_mangle]
pub extern "C" fn selection_image_bounds(
    output: &mut [f64; 4],
    x: f64,
    y: f64,
    w: f64,
    h: f64,
    scale: f64,
    sx: f64,
    sy: f64,
) {
    let unit = scale / w.max(h);
    let half_w = w * unit * sx.abs() / 2.0;
    let half_h = h * unit * sy.abs() / 2.0;
    *output = [x - half_w, y - half_h, x + half_w, y + half_h];
}

#[no_mangle]
pub extern "C" fn selection_image_patch(draft: &Draft, output: &mut [f64; 5]) {
    let x = (draft.image_at[0] + draft.offset[0]).clamp(0.0, 1.0);
    let y = (draft.image_at[1] + draft.offset[1]).clamp(0.0, 1.0);
    let [sx, sy] = std::array::from_fn(|i| {
        let stretch = draft.stretch[i] * draft.scale[i];
        stretch.abs().clamp(0.05, 8.0).copysign(stretch)
    });
    *output = [x, y, normalize(draft.image_angle + draft.angle), sx, sy];
}

#[no_mangle]
pub extern "C" fn selection_ellipse(
    output: &mut [Point; ELLIPSE_COUNT],
    left: f64,
    top: f64,
    right: f64,
    bottom: f64,
) {
    let unit = ELLIPSE.get_or_init(|| {
        std::array::from_fn(|i| {
            let (sin, cos) = (TAU * i as f64 / ELLIPSE_COUNT as f64).sin_cos();
            [(1.0 + cos) / 2.0, (1.0 + sin) / 2.0]
        })
    });
    for (point, &[u, v]) in output.iter_mut().zip(unit) {
        *point = [
            (left + u * (right - left)).clamp(left, right),
            (top + v * (bottom - top)).clamp(top, bottom),
        ];
    }
}
