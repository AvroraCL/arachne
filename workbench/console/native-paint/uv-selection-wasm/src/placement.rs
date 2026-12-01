//! Placement and authored canvas transforms for editable image layers.

use super::{
    layout::{bounds_union, point_bounds, Bounds},
    Point,
};
use serde::Deserialize;
use std::f64::consts::PI;
use std::slice::from_raw_parts_mut;

pub(super) const IDENTITY_IMAGE_SPACE: [f64; 6] = [1.0, 0.0, 0.0, 1.0, 0.0, 0.0];

#[derive(Deserialize)]
pub(super) struct Placement {
    pub(super) width: f64,
    pub(super) height: f64,
    pub(super) x: f64,
    pub(super) y: f64,
    pub(super) scale: f64,
    pub(super) stretch: Point,
    pub(super) rotation: f64,
}

impl Placement {
    pub(super) fn bounds(&self) -> Bounds {
        let mut placement = [[0.0; 6]; 2];
        prepare_image_placement(
            &mut placement,
            self.width,
            self.height,
            self.scale,
            self.stretch[0],
            self.stretch[1],
            self.rotation,
            self.x,
            self.y,
        );
        [[0.0, 0.0], [1.0, 0.0], [1.0, 1.0], [0.0, 1.0]]
            .into_iter()
            .map(|point| point_bounds(placed_image_point(placement[0], point)))
            .reduce(bounds_union)
            .unwrap()
    }
}

#[derive(Clone, Copy)]
pub(super) struct Affine(pub(super) [f64; 6]);

impl Affine {
    pub(super) fn apply(self, [u, v]: Point) -> Point {
        let [a, b, d, e, x, y] = self.0;
        [a * u + d * v + x, b * u + e * v + y]
    }

    pub(super) fn undo(self, [u, v]: Point) -> Point {
        let [a, b, d, e, x, y] = self.0;
        let det = a * e - b * d;
        [
            (e * (u - x) - d * (v - y)) / det,
            (-b * (u - x) + a * (v - y)) / det,
        ]
    }
}

/// Build the image placement and the matrix saved with a linked mask edit.
#[no_mangle]
pub extern "C" fn prepare_image_placement(
    output: &mut [[f64; 6]; 2],
    width: f64,
    height: f64,
    scale: f64,
    stretch_x: f64,
    stretch_y: f64,
    rotation: f64,
    x: f64,
    y: f64,
) {
    let ratio = scale / width.max(height);
    let width = width * ratio * stretch_x;
    let height = height * ratio * stretch_y;
    let angle = rotation * PI / 180.0;
    let (c, s) = (angle.cos(), angle.sin());
    *output = [
        [width, height, c, s, x, y],
        [
            width * c,
            width * s,
            -height * s,
            height * c,
            x - (width * c - height * s) / 2.0,
            y - (width * s + height * c) / 2.0,
        ],
    ];
}

/// # Safety
/// The buffer holds a prepared placement followed by count writable pairs.
#[no_mangle]
pub unsafe extern "C" fn place_image_points(data: *mut f64, count: usize, inverse: bool) {
    let placement = unsafe { *data.cast::<[f64; 6]>() };
    let points = unsafe { from_raw_parts_mut(data.add(6).cast::<Point>(), count) };
    for point in points {
        *point = if inverse {
            unplace_image_point(placement, *point)
        } else {
            placed_image_point(placement, *point)
        };
    }
}

pub(super) fn unplace_image_point([width, height, c, s, x, y]: [f64; 6], [u, v]: Point) -> Point {
    let (dx, dy) = (u - x, v - y);
    [
        0.5 + (dx * c + dy * s) / width,
        0.5 + (-dx * s + dy * c) / height,
    ]
}

pub(super) fn placed_image_point([width, height, c, s, x, y]: [f64; 6], [u, v]: Point) -> Point {
    let (u, v) = ((u - 0.5) * width, (v - 0.5) * height);
    [x + u * c - v * s, y + u * s + v * c]
}

/// Apply a layer edit to an existing affine mapping for linked masks and gradients.
pub(super) fn transform_image_space(
    space: &mut [f64; 6],
    x: f64,
    y: f64,
    dx: f64,
    dy: f64,
    sx: f64,
    sy: f64,
    rotation: f64,
) {
    let angle = rotation * PI / 180.0;
    let (c, s) = (angle.cos(), angle.sin());
    let [a, b, d, e] = [sx * c, sx * s, -sy * s, sy * c];
    let tx = x + dx - a * x - d * y;
    let ty = y + dy - b * x - e * y;
    let [ax, ay, bx, by, ox, oy] = *space;
    *space = [
        a * ax + d * ay,
        b * ax + e * ay,
        a * bx + d * by,
        b * bx + e * by,
        a * ox + d * oy + tx,
        b * ox + e * oy + ty,
    ];
}

/// # Safety
/// The first twelve values contain the two affine mappings, followed by
/// count writable pairs in the first mapping's coordinates.
#[no_mangle]
pub unsafe extern "C" fn map_image_space_points(data: *mut f64, count: usize) {
    let [from, to] = unsafe { *data.cast::<[[f64; 6]; 2]>() }.map(Affine);
    let points = unsafe { from_raw_parts_mut(data.add(12).cast::<Point>(), count) };
    for point in points {
        *point = to.apply(from.undo(*point));
    }
}
