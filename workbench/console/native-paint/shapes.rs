//! Placement, coverage and premultiplied color for editable vector layers.

use crate::composite::{composite, NORMAL};
use crate::feather_mask::DrawingMask;
use crate::mask::DOCUMENT_TILE_PIXELS;
use crate::uv_selection::uv_pixel_bounds;

#[repr(C)]
pub struct Shape {
    raster: usize,
    tile: usize,
    left: usize,
    bottom: usize,
    cos: f64,
    sin: f64,
    cx: f64,
    cy: f64,
    scale_x: f64,
    scale_y: f64,
    half_width: f64,
    half_height: f64,
    radius: f64,
    antialias: f64,
    stroke_width: f64,
    fill: [f32; 3],
    stroke: [f32; 3],
    filled: bool,
    rectangle: bool,
}

#[repr(C)]
pub struct ShapeStyle {
    pub(crate) dimensions: [f64; 2],
    pub(crate) radius: f64,
    pub(crate) stroke_width: f64,
    pub(crate) fill: [f32; 3],
    pub(crate) stroke: [f32; 3],
    pub(crate) filled: bool,
    pub(crate) rectangle: bool,
}

/// Prepare an editable shape from its authored dimensions, transform and
/// paints. Pixel antialiasing is computed in the nominal document raster.
#[no_mangle]
pub extern "C" fn arachne_prepare_shape_v1(
    grid: &[usize; 4],
    layer: &[f64; 6],
    style: &ShapeStyle,
    shape: &mut Shape,
    bounds: &mut [usize; 4],
) {
    (*shape, *bounds) = Shape::prepare(*grid, *layer, style);
}

impl Shape {
    pub(crate) fn prepare(
        grid: [usize; 4],
        layer: [f64; 6],
        style: &ShapeStyle,
    ) -> (Self, [usize; 4]) {
        let [tile, raster, left, bottom] = grid;
        let [width, height] = style.dimensions;
        let [cx, cy, extent, angle, stretch_x, stretch_y] = layer;
        let half_width = width / 2.0;
        let half_height = height / 2.0;
        let scale = extent / width.max(height);
        let (sin, cos) = angle.to_radians().sin_cos();
        let a = half_width * scale * stretch_x.abs();
        let b = half_height * scale * stretch_y.abs();
        let pad = 1.0 / raster as f64;
        let horizontal = cos.abs() * a + sin.abs() * b + pad;
        let vertical = sin.abs() * a + cos.abs() * b + pad;
        let antialias =
            (1.0 / (raster as f64 * scale * stretch_x.abs().min(stretch_y.abs()))).max(0.001);
        let bounds = uv_pixel_bounds(
            grid,
            [
                cx - horizontal,
                cy - vertical,
                cx + horizontal,
                cy + vertical,
            ],
        );
        let shape = Shape {
            raster,
            tile,
            left,
            bottom,
            cos,
            sin,
            cx,
            cy,
            scale_x: scale * stretch_x,
            scale_y: scale * stretch_y,
            half_width,
            half_height,
            radius: style.radius.min(half_width).min(half_height),
            antialias,
            stroke_width: style.stroke_width,
            fill: style.fill,
            stroke: style.stroke,
            filled: style.filled,
            rectangle: style.rectangle,
        };
        (shape, bounds)
    }
}

impl Shape {
    pub(crate) fn pixels(
        &self,
        [first, last, left, right]: [usize; 4],
    ) -> impl Iterator<Item = (usize, [f32; 4])> + Clone + '_ {
        (first..last).flat_map(move |row| {
            let v = self.v(row);
            (left..right).filter_map(move |col| {
                let pixel = self.pixel(self.u(col), v);
                (pixel[3] > 0.0).then_some((row * self.tile + col, pixel))
            })
        })
    }
    fn u(&self, col: usize) -> f64 {
        ((col + self.left) as f64 + 0.5) / self.raster as f64 - self.cx
    }

    fn v(&self, row: usize) -> f64 {
        1.0 - ((row + self.bottom) as f64 + 0.5) / self.raster as f64 - self.cy
    }

    fn directional_width(&self, x: f64, y: f64) -> f64 {
        if self.scale_x.abs() == self.scale_y.abs() {
            return self.antialias;
        }
        // Project a raster pixel onto the local edge normal. A rotation
        // preserves its length and a reflection only reverses its sign.
        let raster = self.raster as f64;
        let ax = 1.0 / (raster * self.scale_x.abs());
        let ay = 1.0 / (raster * self.scale_y.abs());
        if x == 0.0 {
            return ay;
        }
        if y == 0.0 {
            return ax;
        }
        (((x * ax).powi(2) + (y * ay).powi(2)) / (x * x + y * y)).sqrt()
    }

    fn distance(&self, x: f64, y: f64) -> (f64, f64) {
        if self.rectangle {
            let x = x.abs() - self.half_width + self.radius;
            let y = y.abs() - self.half_height + self.radius;
            if x > 0.0 && y > 0.0 {
                (x.hypot(y) - self.radius, self.directional_width(x, y))
            } else if x > y {
                (x - self.radius, self.directional_width(1.0, 0.0))
            } else {
                (y - self.radius, self.directional_width(0.0, 1.0))
            }
        } else {
            let x = x / self.half_width;
            let y = y / self.half_height;
            let (gx, gy) = (x / self.half_width, y / self.half_height);
            let d = (x * x + y * y - 1.0) / (2.0 * gx.hypot(gy)).max(1e-8);
            (d, self.directional_width(gx, gy))
        }
    }

    fn pixel(&self, u: f64, v: f64) -> [f32; 4] {
        let x = (self.cos * u + self.sin * v) / self.scale_x;
        let y = (-self.sin * u + self.cos * v) / self.scale_y;
        self.local_pixel(x, y)
    }

    pub(crate) fn local_pixel(&self, x: f64, y: f64) -> [f32; 4] {
        let (outer, inner) = if self.rectangle && self.radius == 0.0
            && (self.cos.abs() == 1.0 || self.sin.abs() == 1.0)
        {
            // Opposite edges can fit in the same pixel after a squash.
            // Integrate both axes, including the inset stroke, exactly.
            let span = |at: f64, half: f64, scale: f64| {
                let pixels = scale.abs() * self.raster as f64;
                (0.5 + (half - at.abs()) * pixels)
                    .min(2.0 * half * pixels).clamp(0.0, 1.0)
            };
            let coverage = |inset| {
                (span(x, self.half_width - inset, self.scale_x)
                    * span(y, self.half_height - inset, self.scale_y)) as f32
            };
            let outer = coverage(0.);
            (outer, if self.stroke_width == 0. { outer } else { coverage(self.stroke_width) })
        } else {
            let (distance, width) = self.distance(x, y);
            let edge = |inset: f64| (0.5 - (distance + inset) / width).clamp(0.0, 1.0) as f32;
            (edge(0.), edge(self.stroke_width))
        };
        let outline = outer - inner;
        let fill = if self.filled { inner } else { 0.0 };
        [
            self.fill[0] * fill + self.stroke[0] * outline,
            self.fill[1] * fill + self.stroke[1] * outline,
            self.fill[2] * fill + self.stroke[2] * outline,
            outline + fill,
        ]
    }
}

/// # Safety
/// The shape and output buffers are valid and aligned. Outputs are
/// independent and have tile height * tile width elements.
#[no_mangle]
pub unsafe extern "C" fn arachne_raster_shape_v1(
    shape: *const Shape,
    row_start: usize,
    row_end: usize,
    col_start: usize,
    col_end: usize,
    ids: *mut isize,
    pixels: *mut [f32; 4],
) -> usize {
    use std::slice::from_raw_parts_mut;
    let len = (row_end - row_start) * (col_end - col_start);
    let (shape, ids, pixels) = unsafe {
        (
            &*shape,
            from_raw_parts_mut(ids, len),
            from_raw_parts_mut(pixels, len),
        )
    };

    let mut occupied = 0;
    for (id, pixel) in shape.pixels([row_start, row_end, col_start, col_end]) {
        ids[occupied] = id as isize;
        pixels[occupied] = pixel;
        occupied += 1;
    }
    occupied
}

fn blend_rectangle_edge(
    target: &mut [[f32; 4]],
    first_col: usize,
    v: f64,
    shape: &Shape,
    opacity: f32,
    coverage: Option<&[f32]>,
) {
    for (offset, back) in target.iter_mut().enumerate() {
        let ink = shape.pixel(shape.u(first_col + offset), v);
        if ink[3] > 0.0 {
            let weight = coverage.map_or(opacity, |weights| opacity * weights[offset]);
            composite::<NORMAL>(back, &ink, weight, false);
        }
    }
}

/// Composite a flat, axis-aligned rectangle into the linear RGBA surface.
///
/// # Safety
/// The shape describes an unwarped filled rectangle with square corners
/// and cos=1 and sin=0. The aligned, finite target contains tile²
/// pixels and does not overlap the shape. The row and column ranges are valid
/// within the tile.
#[no_mangle]
pub unsafe extern "C" fn arachne_composite_flat_rectangle_v1(
    shape: *const Shape,
    target: *mut [f32; 4],
    row_start: usize,
    row_end: usize,
    col_start: usize,
    col_end: usize,
    opacity: f32,
) {
    let (shape, target) = unsafe {
        let shape = &*shape;
        (
            shape,
            std::slice::from_raw_parts_mut(target, shape.tile * shape.tile),
        )
    };
    shape.composite_flat_rectangle(target, [row_start, row_end, col_start, col_end], opacity, None);
}

impl Shape {
    pub(crate) fn composite_flat_rectangle(
        &self,
        target: &mut [[f32; 4]],
        [row_start, row_end, col_start, col_end]: [usize; 4],
        opacity: f32,
        mask: Option<&DrawingMask>,
    ) -> bool {
        if !self.rectangle || !self.filled || self.radius != 0.0 || self.stroke_width < 0.0
            || self.cos != 1.0 || self.sin != 0.0
        {
            return false;
        }
        if row_start >= row_end || col_start >= col_end {
            return true;
        }
        // Only skip pixels strictly inside the fill. The antialiased edge
        // and the full inset stroke still use the regular coverage kernel.
        let full = -self.stroke_width - self.antialias;
        let full_x = |col| (self.u(col) / self.scale_x).abs() - self.half_width <= full;
        let mut columns = col_start..col_end;
        let interior = columns.find(|&col| full_x(col)).map(|left| {
            let right = columns.rfind(|&col| full_x(col)).unwrap_or(left);
            (left, right + 1)
        });
        let ink = [self.fill[0], self.fill[1], self.fill[2], 1.0];
        let width = col_end - col_start;
        let rows = (DOCUMENT_TILE_PIXELS / width).max(1);
        let mut weights = mask.map(|_| vec![0.0; rows.min(row_end - row_start) * width]);
        for first in (row_start..row_end).step_by(rows) {
            let end = (first + rows).min(row_end);
            if let (Some(mask), Some(weights)) = (mask, weights.as_mut()) {
                // All samples lie in the same raster as the live mask.
                unsafe {
                    mask.read(|i| ((first + i / width) * self.tile + col_start + i % width) as isize,
                        &mut weights[..(end - first) * width]);
                }
            }
            for row in first..end {
                let v = self.v(row);
                let (left, right) = interior
                    .filter(|_| (v / self.scale_y).abs() - self.half_height <= full)
                    .unwrap_or((col_end, col_end));
                let row_offset = row * self.tile;
                let coverage = |start, end| weights.as_ref().map(|weights| {
                    let offset = (row - first) * width;
                    &weights[offset + start - col_start..offset + end - col_start]
                });
                blend_rectangle_edge(&mut target[row_offset + col_start..row_offset + left],
                    col_start, v, self, opacity, coverage(col_start, left));
                let span = &mut target[row_offset + left..row_offset + right];
                if let Some(weights) = coverage(left, right) {
                    for (back, &weight) in span.iter_mut().zip(weights) {
                        composite::<NORMAL>(back, &ink, opacity * weight, false);
                    }
                } else if opacity == 1.0 {
                    span.fill(ink);
                } else {
                    for back in span {
                        composite::<NORMAL>(back, &ink, opacity, false);
                    }
                }
                blend_rectangle_edge(&mut target[row_offset + right..row_offset + col_end],
                    right, v, self, opacity, coverage(right, col_end));
            }
        }
        true
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::composite::{draw_source, TileBlend};
    use crate::feather_mask::{AuthoredMask, AuthoredMaskSource, DEFAULT_MASK_SPACE};
    use crate::mask_replay::MaskPixels;

    #[test]
    fn stretched_shapes_use_one_pixel_edges_in_each_direction() {
        let mut style = ShapeStyle {
            dimensions: [32., 32.], radius: 0., stroke_width: 0.,
            fill: [1., 0., 0.], stroke: [0., 1., 0.], filled: true, rectangle: true,
        };
        for (rectangle, radius) in [(true, 0.), (true, 6.), (false, 0.)] {
            style.rectangle = rectangle;
            style.radius = radius;
            for [sx, sy] in [[8., 0.125], [-0.125, 8.], [1., -1.]] {
                let (shape, _) = Shape::prepare(
                    [512, 4096, 0, 0], [0.5, 0.5, 32. / 4096., 35., sx, sy], &style,
                );
                for (offset, alpha) in [(-0.75, 1.), (0., 0.5), (0.75, 0.)] {
                    let x = 16. + offset / sx.abs();
                    let y = 16. + offset / sy.abs();
                    assert_eq!(shape.local_pixel(x, 0.)[3], alpha);
                    assert_eq!(shape.local_pixel(0., y)[3], alpha);
                }
            }
        }
    }

    #[test]
    fn collapsed_rectangle_covers_only_its_actual_fraction_of_a_pixel() {
        let style = ShapeStyle {
            dimensions: [1., 1.], radius: 0., stroke_width: 0.,
            fill: [1., 0., 0.], stroke: [0.; 3], filled: true, rectangle: true,
        };
        let (shape, _) = Shape::prepare(
            [512, 4096, 0, 0], [0.5, 0.5, 1. / 4096., 0., -8., 0.125], &style,
        );
        assert_eq!(shape.local_pixel(0., 0.)[3], 0.125);
        assert_eq!(shape.local_pixel(0.5, 0.)[3], 0.0625);
        assert_eq!(shape.local_pixel(0.6, 0.)[3], 0.);
    }

    #[test]
    fn masked_rectangle_spans_match_pixel_rasterization() {
        let side = 448;
        let grid = [side, 512, 29, 13];
        let sources = [AuthoredMaskSource {
            pixels: MaskPixels::rectangles(side, &[
                ([70, 270, 14, 319], 0.54, 0.92),
                ([182, 310, 248, 400], 0.82, 0.05),
            ]),
            grid,
            space: DEFAULT_MASK_SPACE,
            step: 0,
        }];
        let style = ShapeStyle {
            dimensions: [369.0, 323.0],
            radius: 0.0,
            stroke_width: 5.25,
            fill: [0.05, 0.3, 0.8],
            stroke: [0.8, 0.01, 0.55],
            filled: true,
            rectangle: true,
        };
        let (shape, bounds) = Shape::prepare(grid, [0.46, 0.52, 0.9, 0.0, -0.98, 1.12], &style);
        for feather in [0.0, 48.0] {
            let authored = AuthoredMask {
                grid, current: DEFAULT_MASK_SPACE, gradient: None, base: 0.18, density: 0.71,
                feather, transformed: false, warps: Vec::new(),
            };
            authored.read(&sources, |mask| {
                let mut expected = vec![[0.13, 0.26, 0.04, 0.65]; side * side];
                let mut actual = expected.clone();
                let options = TileBlend::drawing(0.82, NORMAL, false, None);
                draw_source(&mut expected, shape.pixels(bounds), &options, mask, false, None);
                assert!(shape.composite_flat_rectangle(&mut actual, bounds, 0.82, mask));
                assert_eq!(actual, expected);
            });
        }
    }

    #[test]
    fn rectangle_spans_match_pixel_rasterization() {
        let tile = 64;
        for grid in [[tile, tile, 0, 0], [tile, 128, 47, 23]] {
            for stroke_width in [0.0, 1.7, 20.0] {
                let style = ShapeStyle {
                    dimensions: [54.0, 31.0],
                    radius: 0.0,
                    stroke_width,
                    fill: [0.04, 0.3, 0.8],
                    stroke: [0.8, 0.01, 0.55],
                    filled: true,
                    rectangle: true,
                };
                for stretch in [1.0, -0.71] {
                    let (shape, bounds) = Shape::prepare(
                        grid,
                        [0.48, 0.54, 0.8, 0.0, stretch, 1.12],
                        &style,
                    );
                    for opacity in [0.57, 1.0] {
                        let mut expected = vec![[0.13, 0.26, 0.04, 0.65]; tile * tile];
                        let mut filled = expected.clone();
                        for (id, ink) in shape.pixels(bounds) {
                            composite::<NORMAL>(&mut expected[id], &ink, opacity, false);
                        }
                        assert!(shape.composite_flat_rectangle(&mut filled, bounds, opacity, None));
                        assert_eq!(filled, expected);
                    }
                }
            }
        }
    }
}
