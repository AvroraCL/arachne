//! Prepare and draw layer styles on linear premultiplied RGBA tiles.

use crate::byte_mask::shifted_blur;
use crate::filters::alpha_bounds_from_rows;
use crate::morphology::morph;
use serde::Deserialize;
use std::mem::MaybeUninit;
use std::ptr::null_mut;
use std::slice::{from_raw_parts, from_raw_parts_mut};

type Rgb = [f32; 3];

#[derive(Deserialize)]
struct StyleSpec {
    outline: Option<Outline>,
    shadow: Option<Shadow>,
    overlay: Option<Overlay>,
    gradient: Option<Gradient>,
}

#[derive(Deserialize)]
struct Outline {
    color: Rgb,
    width: f64,
    position: Position,
}

#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
enum Position {
    Inside,
    Center,
    Outside,
}

#[derive(Deserialize)]
struct Shadow {
    color: Rgb,
    opacity: f64,
    x: f64,
    y: f64,
    blur: f64,
}

#[derive(Deserialize)]
struct Overlay {
    color: Rgb,
}

#[derive(Deserialize)]
struct Gradient {
    start: Rgb,
    end: Rgb,
    angle: f64,
}

enum Fill {
    Source,
    Overlay(Rgb),
    Gradient {
        start: [f64; 3],
        delta: [f64; 3],
        x: Vec<f64>,
        y: Vec<f64>,
    },
}

pub struct StylePlan {
    size: usize,
    origin: [usize; 2],
    extent: [usize; 2],
    fill: Fill,
    mask: Vec<u8>,
    edges: [Vec<u8>; 2],
    edge_color: Rgb,
    shadow: Vec<u8>,
    shadow_color: Rgb,
    shadow_opacity: f64,
}

fn outline_mask<const EXPAND: bool>(source: &[u8], extent: [usize; 2], radius: f64) -> Vec<u8> {
    if radius == 0.0 {
        return Vec::new();
    }
    let [width, _] = extent;
    let row = |y| &source[y * width..(y + 1) * width];
    let whole = radius as usize;
    let mut result = vec![0; source.len()];
    morph::<EXPAND>(row, &mut result, extent, whole);
    let fraction = radius - whole as f64;
    if fraction > 0.0 {
        let mut next = vec![0; source.len()];
        morph::<EXPAND>(row, &mut next, extent, whole + 1);
        for (near, far) in result.iter_mut().zip(next) {
            *near = (f64::from(*near) * (1.0 - fraction) + f64::from(far) * fraction)
                .round_ties_even() as u8;
        }
    }
    result
}

impl StylePlan {
    fn prepare(image: &[[f32; 4]], size: usize, nominal_size: usize, styles: StyleSpec) -> Self {
        let StyleSpec {
            outline,
            shadow,
            overlay,
            gradient,
        } = styles;
        let rows = image.chunks_exact(size).map(|row| &row.as_flattened()[3..]);
        let [top, bottom, left, right] = alpha_bounds_from_rows(rows, size, size, 4);
        let mut plan = Self {
            size,
            origin: [0; 2],
            extent: [0; 2],
            fill: Fill::Source,
            mask: Vec::new(),
            edges: [Vec::new(), Vec::new()],
            edge_color: [0.0; 3],
            shadow: Vec::new(),
            shadow_color: [0.0; 3],
            shadow_opacity: 0.0,
        };
        if bottom == 0 {
            return plan;
        }
        let scale = nominal_size as f64 / 4096.0;
        let stroke = outline.as_ref().map_or(0.0, |edge| edge.width * scale);
        let margin = shadow.as_ref().map_or(0.0, |drop| {
            (drop.x.abs().max(drop.y.abs()) + 3.0 * drop.blur) * scale
        });
        let padding = (stroke + margin).ceil() as usize;
        let y0 = top.saturating_sub(padding);
        let y1 = (bottom + padding).min(size);
        let x0 = left.saturating_sub(padding);
        let x1 = (right + padding).min(size);
        let extent = [x1 - x0, y1 - y0];
        plan.origin = [x0, y0];
        plan.extent = extent;

        if outline.is_some() || shadow.is_some() {
            let mut mask = Vec::with_capacity(extent[0] * extent[1]);
            for row in image.chunks_exact(size).skip(y0).take(extent[1]) {
                mask.extend(
                    row[x0..x1]
                        .iter()
                        .map(|pixel| (pixel[3] * 255.0).round_ties_even() as u8),
                );
            }
            if let Some(edge) = outline {
                let (inner, outer) = match edge.position {
                    Position::Inside => (stroke, 0.0),
                    Position::Center => (stroke / 2.0, stroke / 2.0),
                    Position::Outside => (0.0, stroke),
                };
                plan.edges = [
                    outline_mask::<false>(&mask, extent, inner),
                    outline_mask::<true>(&mask, extent, outer),
                ];
                plan.edge_color = edge.color;
            }
            if let Some(drop) = shadow {
                let expanded = &plan.edges[1];
                let source = if expanded.is_empty() { &mask } else { expanded };
                plan.shadow.resize(source.len(), 0);
                let shift = [
                    (drop.x * scale).round_ties_even() as isize,
                    -(drop.y * scale).round_ties_even() as isize,
                ];
                shifted_blur(
                    source,
                    &mut plan.shadow,
                    extent,
                    shift,
                    (drop.blur * scale) as f32,
                );
                plan.shadow_color = drop.color;
                plan.shadow_opacity = drop.opacity / 25500.0;
            }
            if !plan.edges.iter().all(Vec::is_empty) {
                plan.mask = mask;
            }
        }
        plan.fill = if let Some(ramp) = gradient {
            let angle = ramp.angle.to_radians();
            let (dx, dy) = (angle.cos(), angle.sin());
            let span =
                (dx.abs() * (right - left) as f64 + dy.abs() * (bottom - top) as f64).max(1.0);
            // Document tiles use bottom-up storage while the gradient's Y increases upward.
            let cx = (left as f64 + right as f64 - 1.0) / 2.0;
            let cy = (1.0 - top as f64 - bottom as f64) / 2.0;
            Fill::Gradient {
                start: ramp.start.map(f64::from),
                delta: std::array::from_fn(|i| f64::from(ramp.end[i] - ramp.start[i])),
                x: (x0..x1).map(|x| (x as f64 - cx) * dx / span).collect(),
                y: (y0..y1).map(|y| (-(y as f64) - cy) * dy / span).collect(),
            }
        } else if let Some(tint) = overlay {
            Fill::Overlay(tint.color)
        } else {
            Fill::Source
        };
        plan
    }

    fn tile(
        &self,
        image: &[[f32; 4]],
        row0: usize,
        row1: usize,
        ids: &mut [MaybeUninit<isize>],
        output: &mut [MaybeUninit<[f32; 4]>],
    ) -> usize {
        let [left, top] = self.origin;
        let [width, _] = self.extent;
        let mut used = 0;
        for row in row0..row1 {
            let target = (top + row) * self.size + left;
            for col in 0..width {
                let region = row * width + col;
                let [red, green, blue, mut alpha] = image[target + col];
                let mut rgb = match &self.fill {
                    Fill::Source => [red, green, blue],
                    Fill::Overlay(tint) => tint.map(|channel| channel * alpha),
                    Fill::Gradient { start, delta, x, y } => {
                        let mix = (0.5 + y[row] + x[col]).clamp(0.0, 1.0);
                        std::array::from_fn(|i| {
                            ((start[i] + mix * delta[i]) * f64::from(alpha)) as f32
                        })
                    }
                };
                if !self.edges[0].is_empty() {
                    let delta = ((f32::from(self.mask[region]) - f32::from(self.edges[0][region]))
                        / 255.0)
                        .max(0.0)
                        .min(alpha);
                    let amount = if alpha > 0.0 { delta / alpha } else { 0.0 };
                    for (channel, color) in rgb.iter_mut().zip(self.edge_color) {
                        *channel += color * delta - *channel * amount;
                    }
                }
                if !self.edges[1].is_empty() {
                    let delta = ((f32::from(self.edges[1][region]) - f32::from(self.mask[region]))
                        / 255.0)
                        .min(1.0 - alpha);
                    for (channel, color) in rgb.iter_mut().zip(self.edge_color) {
                        *channel += delta * color;
                    }
                    alpha += delta;
                }
                if !self.shadow.is_empty() {
                    let delta = f64::from(self.shadow[region])
                        * self.shadow_opacity
                        * f64::from(1.0 - alpha);
                    for (channel, color) in rgb.iter_mut().zip(self.shadow_color) {
                        *channel = (f64::from(*channel) + delta * f64::from(color)) as f32;
                    }
                    alpha = (f64::from(alpha) + delta) as f32;
                }
                if alpha > 0.0 {
                    ids[used].write((target + col) as isize);
                    output[used].write([rgb[0], rgb[1], rgb[2], alpha]);
                    used += 1;
                }
            }
        }
        used
    }
}

/// # Safety
/// Image is a readable square float RGBA plane, with positive size. JSON is
/// readable and describes validated drawing styles in the working color space.
/// Extent is writable and independent of the inputs.
#[no_mangle]
pub unsafe extern "C" fn arachne_prepare_layer_style_v1(
    image: *const [f32; 4],
    size: usize,
    nominal_size: usize,
    options: *const u8,
    length: usize,
    extent: &mut [usize; 2],
) -> *mut StylePlan {
    let options = unsafe { from_raw_parts(options, length) };
    let Ok(spec) = serde_json::from_slice(options) else {
        return null_mut();
    };
    let image = unsafe { from_raw_parts(image, size * size) };
    let plan = StylePlan::prepare(image, size, nominal_size, spec);
    *extent = plan.extent;
    Box::into_raw(Box::new(plan))
}

/// # Safety
/// Plan is live. Image is the same unchanged source as during preparation.
/// Rows are relative to the plan crop. Output and ids are disjoint writable
/// arrays of (row1 - row0) * crop_width entries.
#[no_mangle]
pub unsafe extern "C" fn arachne_render_layer_style_v1(
    plan: &StylePlan,
    image: *const [f32; 4],
    row0: usize,
    row1: usize,
    ids: *mut MaybeUninit<isize>,
    output: *mut MaybeUninit<[f32; 4]>,
) -> usize {
    let count = (row1 - row0) * plan.extent[0];
    unsafe {
        plan.tile(
            from_raw_parts(image, plan.size * plan.size),
            row0,
            row1,
            from_raw_parts_mut(ids, count),
            from_raw_parts_mut(output, count),
        )
    }
}

/// # Safety
/// Plan was returned by arachne_prepare_layer_style_v1 and has not been freed.
#[no_mangle]
pub unsafe extern "C" fn arachne_free_layer_style_v1(plan: *mut StylePlan) {
    drop(unsafe { Box::from_raw(plan) });
}
