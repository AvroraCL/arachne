//! Prepare and draw layer styles on linear premultiplied RGBA tiles.

use crate::byte_mask::shifted_blur;
use crate::composite::{composite, draw_style, ToneGates, ToneOptions};
use crate::drawing_scratch::Pixel;
use crate::filters::alpha_bounds_from_rows;
use crate::morphology::morph;
use crate::transfer::WorkingTransfer;
use serde::{de::Error, Deserialize, Deserializer};
use serde_json::Value;
use std::slice::{from_raw_parts, from_raw_parts_mut};

type Rgb = [f32; 3];

#[derive(Deserialize)]
pub(crate) struct StyleSpec {
    outline: Option<Outline>,
    shadow: Option<Shadow>,
    overlay: Option<Overlay>,
    gradient: Option<Gradient>,
}

impl StyleSpec {
    pub(crate) fn enabled(mut self, authored: &Value) -> Option<Self> {
        if authored["outline"]["enabled"] != true { self.outline = None; }
        if authored["shadow"]["enabled"] != true { self.shadow = None; }
        if authored["overlay"]["enabled"] != true { self.overlay = None; }
        if authored["gradient"]["enabled"] != true { self.gradient = None; }
        (self.outline.is_some() || self.shadow.is_some() || self.overlay.is_some() || self.gradient.is_some()).then_some(self)
    }

    pub(crate) fn window_padding(&self) -> Option<usize> {
        if self.gradient.is_some() { return None; }
        let outline = self.outline.as_ref().map_or(0.0, |effect| effect.width);
        let shadow = self.shadow.as_ref().map_or(0.0, |effect| effect.x.abs().max(effect.y.abs()) + 3.0 * effect.blur + 2.0);
        Some((outline + shadow).ceil() as usize)
    }
}

#[derive(Deserialize)]
struct Outline {
    #[serde(deserialize_with = "hex_color")]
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
    #[serde(deserialize_with = "hex_color")]
    color: Rgb,
    opacity: f64,
    x: f64,
    y: f64,
    blur: f64,
}

#[derive(Deserialize)]
struct Overlay {
    #[serde(deserialize_with = "hex_color")]
    color: Rgb,
}

#[derive(Deserialize)]
struct Gradient {
    #[serde(deserialize_with = "hex_color")]
    start: Rgb,
    #[serde(deserialize_with = "hex_color")]
    end: Rgb,
    angle: f64,
}

fn hex_color<'de, D: Deserializer<'de>>(input: D) -> Result<Rgb, D::Error> {
    let text = String::deserialize(input)?;
    let hex = text.strip_prefix('#')
        .filter(|hex| hex.len() == 6 && hex.is_ascii())
        .ok_or_else(|| D::Error::custom("invalid layer style color"))?;
    let mut result = [0.0; 3];
    for (index, out) in result.iter_mut().enumerate() {
        let byte = u8::from_str_radix(&hex[index * 2..index * 2 + 2], 16).map_err(D::Error::custom)?;
        *out = f32::from(byte) / 255.0;
    }
    Ok(result)
}

#[repr(C)]
pub struct StyleBlend {
    pub(crate) opacity: f32,
    pub(crate) mode: u8,
    pub(crate) clipped: bool,
    pub(crate) local: bool,
    pub(crate) sample: isize,
    pub(crate) tone: *const ToneOptions,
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

pub(crate) struct StylePlan {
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
    fn prepare(image: &[Pixel], size: usize, nominal_size: usize, styles: &StyleSpec, transfer: &WorkingTransfer) -> Self {
        let decode = |rgb| transfer.decode(rgb);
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
                plan.edge_color = decode(edge.color);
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
                plan.shadow_color = decode(drop.color);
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
            let start = decode(ramp.start);
            let end = decode(ramp.end);
            Fill::Gradient {
                start: start.map(f64::from),
                delta: std::array::from_fn(|i| f64::from(end[i] - start[i])),
                x: (x0..x1).map(|x| (x as f64 - cx) * dx / span).collect(),
                y: (y0..y1).map(|y| (-(y as f64) - cy) * dy / span).collect(),
            }
        } else if let Some(tint) = overlay {
            Fill::Overlay(decode(tint.color))
        } else {
            Fill::Source
        };
        plan
    }

    fn pixel(&self, pixel: Pixel, row: usize, col: usize) -> Pixel {
        let width = self.extent[0];
        let region = row * width + col;
        let [red, green, blue, mut alpha] = pixel;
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
        [rgb[0], rgb[1], rgb[2], alpha]
    }
}

pub(crate) fn blend_style_mode<const MODE: u8>(
    plan: &StylePlan, target: &mut [Pixel], image: &[Pixel], options: &StyleBlend,
    mut gates: Option<ToneGates>,
) -> f32 {
    let [left, top] = plan.origin;
    let [width, height] = plan.extent;
    if options.sample < 0 && !options.clipped && gates.is_none() {
        for row in 0..height {
            let first = (top + row) * plan.size + left;
            let end = first + width;
            for (col, (back, &source)) in target[first..end].iter_mut().zip(&image[first..end]).enumerate() {
                let ink = plan.pixel(source, row, col);
                if ink[3] > 0.0 {
                    composite::<MODE>(back, &ink, options.opacity, false);
                }
            }
        }
        return -1.0;
    }
    let sample = options.sample as usize;
    let mut picked = -1.0;
    let mut draw_pixel = |row, col, id| {
        let back: &mut Pixel = &mut target[id];
        if options.clipped && !(back[3] > 0.0) {
            return;
        }
        let ink = plan.pixel(image[id], row, col);
        if ink[3] > 0.0 {
            let opacity = gates.as_mut().map_or(options.opacity, |gate| gate.opacity(back, &ink, options.opacity));
            if id == sample {
                picked = opacity * ink[3];
            }
            composite::<MODE>(back, &ink, opacity, options.clipped);
        }
    };
    if options.local {
        let row = (sample / plan.size).wrapping_sub(top);
        let col = (sample % plan.size).wrapping_sub(left);
        if row < height && col < width {
            draw_pixel(row, col, sample);
        }
    } else {
        for row in 0..height {
            let first = (top + row) * plan.size + left;
            for col in 0..width {
                draw_pixel(row, col, first + col);
            }
        }
    }
    picked
}

/// # Safety
/// The optional tone descriptor in options is live.
pub(crate) unsafe fn apply_styles(
    target: &mut [Pixel], source: &[Pixel], size: usize, nominal_size: usize,
    styles: &StyleSpec, transfer: &WorkingTransfer, options: &StyleBlend,
) -> f32 {
    let plan = StylePlan::prepare(source, size, nominal_size, styles, transfer);
    let gates = unsafe { options.tone.as_ref() }.map(|tone| ToneGates::new(tone, *transfer));
    draw_style(&plan, target, source, options, gates)
}

/// Render editable layer effects directly into a premultiplied target.
/// # Safety
/// Both planes cover size² pixels, are disjoint, and have a positive size.
/// The style payload and space are readable for their given lengths.
/// Blend mode is valid and the optional tone descriptor is live.
#[no_mangle]
pub unsafe extern "C" fn arachne_composite_layer_style_v2(
    target: *mut Pixel, source: *const Pixel, size: usize, nominal_size: usize,
    json: *const u8, length: usize, space: *const u8, space_length: usize,
    options: &StyleBlend, picked: &mut f32,
) -> bool {
    let data = unsafe { from_raw_parts(json, length) };
    let Ok(styles) = serde_json::from_slice(data) else {
        return false;
    };
    let Ok(space) = std::str::from_utf8(unsafe { from_raw_parts(space, space_length) }) else { return false };
    let (target, source) = unsafe {
        (from_raw_parts_mut(target, size * size), from_raw_parts(source, size * size))
    };
    let transfer = WorkingTransfer::new(space);
    *picked = unsafe { apply_styles(target, source, size, nominal_size, &styles, &transfer, options) };
    true
}
