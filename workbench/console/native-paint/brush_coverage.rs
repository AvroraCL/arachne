//! Document-pixel brush coverage for the browser's local drawing patch.

use super::brush_scatter::brush_offset;
use core::slice::{from_raw_parts, from_raw_parts_mut};

fn luminance([r, g, b, _]: [u8; 4]) -> f64 {
    0.299 * f64::from(r) + 0.587 * f64::from(g) + 0.114 * f64::from(b)
}

fn round_half_up(value: f64) -> f64 {
    let whole = value.floor();
    whole + f64::from(value - whole >= 0.5)
}

/// Decode a brush image strip into the float samples used by the preview.
/// Returns whether the tip uses alpha, including transparency in earlier strips.
///
/// # Safety
/// The aligned arrays each hold count entries and do not overlap.
#[no_mangle]
pub unsafe extern "C" fn decode_brush_pixels(
    rgba: *const [u8; 4], output: *mut f32, count: usize, tip: bool, prior_alpha: bool,
) -> bool {
    let (rgba, output) = unsafe { (from_raw_parts(rgba, count), from_raw_parts_mut(output, count)) };
    if tip && (prior_alpha || rgba.iter().any(|pixel| pixel[3] != 255)) {
        for (value, pixel) in output.iter_mut().zip(rgba) {
            *value = (f64::from(pixel[3]) / 255.0) as f32;
        }
        return true;
    }
    if tip {
        for (value, &pixel) in output.iter_mut().zip(rgba) {
            *value = (1.0 - round_half_up(luminance(pixel)) / 255.0) as f32;
        }
    } else {
        for (value, &pixel) in output.iter_mut().zip(rgba) {
            let light = round_half_up(luminance(pixel)) / 255.0;
            *value = (1.0 - (1.0 - light) * (f64::from(pixel[3]) / 255.0)) as f32;
        }
    }
    false
}

/// Turn selected image pixels into the RGBA mask of a new brush tip.
/// Returns true if any visible pixels remain in this strip.
///
/// # Safety
/// RGBA has count readable and writable pixel entries.
#[no_mangle]
pub unsafe extern "C" fn selection_brush_mask(rgba: *mut [u8; 4], count: usize) -> bool {
    let rgba = unsafe { from_raw_parts_mut(rgba, count) };
    let mut visible = false;
    for pixel in rgba {
        let alpha = round_half_up(f64::from(pixel[3]) * (1.0 - luminance(*pixel) / 255.0)) as u8;
        *pixel = [0, 0, 0, alpha];
        visible |= alpha != 0;
    }
    visible
}

#[repr(C)]
pub struct Stroke {
    radius: f64,
    spacing: f64,
    flow: f64,
    softness: f64,
    cos: f64,
    sin: f64,
    roundness: f64,
    scatter: f64,
    grain: f64,
    seed: f64,
    pressure: f64,
}

struct Plane<'a> {
    data: &'a [f32],
    width: usize,
    height: usize,
    origin: [usize; 2],
}

impl Plane<'_> {
    fn sample_tip(&self, x: f64, y: f64) -> f64 {
        let side = self.width.max(self.height) as f64;
        let u = (x * side + self.width as f64 - 1.0) / 2.0;
        let v = (y * side + self.height as f64 - 1.0) / 2.0;
        let left = u.floor() as isize;
        let top = v.floor() as isize;
        let fx = u - left as f64;
        let fy = v - top as f64;
        let mut value = 0.0;
        for (row, wy) in [(top, 1.0 - fy), (top + 1, fy)] {
            for (col, wx) in [(left, 1.0 - fx), (left + 1, fx)] {
                if (row as usize) < self.height && (col as usize) < self.width {
                    value += f64::from(self.data[row as usize * self.width + col as usize]) * wx * wy;
                }
            }
        }
        value
    }

    fn grain(&self, x: usize, y: usize) -> f64 {
        if !self.data.is_empty() {
            let col = (x - self.origin[0]) % self.width;
            let row = (y - self.origin[1]) % self.height;
            return 1.0 - f64::from(self.data[row * self.width + col]);
        }
        let hash = ((x >> 2) as u32).wrapping_mul(2246822519)
            ^ (((4095 - y) >> 2) as u32).wrapping_mul(3266489917);
        let hash = (hash ^ (hash >> 15)).wrapping_mul(668265263);
        f64::from((hash ^ (hash >> 13)) & 255) / 255.0
    }
}

struct Patch<'a> {
    coverage: &'a mut [f32],
    x: usize,
    y: usize,
    width: usize,
    height: usize,
}

impl Patch<'_> {
    fn stamp(&mut self, stroke: &Stroke, tip: &Plane<'_>, texture: &Plane<'_>,
             [mut x, mut y, pressure]: [f64; 3], index: u32) {
        if pressure == 0.0 {
            return;
        }
        let radius = stroke.radius * if stroke.pressure != 0.0 { pressure.max(0.05) } else { 1.0 };
        if stroke.scatter != 0.0 {
            let [dx, dy] = brush_offset(stroke.seed as u32, index, stroke.scatter, radius);
            x += dx;
            y += dy;
        }
        let custom = !tip.data.is_empty();
        let reach = radius * if custom { std::f64::consts::SQRT_2 } else { 1.0 };
        let flow = stroke.flow * if stroke.pressure == 1.0 { 1.0 } else { pressure };
        let left = self.x.max((x - reach).floor() as usize);
        let top = self.y.max((y - reach).floor() as usize);
        let right = (self.x + self.width).min((x + reach).ceil() as usize);
        let bottom = (self.y + self.height).min((y + reach).ceil() as usize);
        for row in top..bottom {
            let dy = (row as f64 + 0.5 - y) / radius;
            for col in left..right {
                let dx = (col as f64 + 0.5 - x) / radius;
                let a = stroke.cos * dx + stroke.sin * dy;
                let b = (-stroke.sin * dx + stroke.cos * dy) / stroke.roundness;
                let mut alpha = if custom {
                    tip.sample_tip(a, b)
                } else {
                    ((1.0 - (a * a + b * b).sqrt()) / stroke.softness).clamp(0.0, 1.0)
                };
                if stroke.grain != 0.0 {
                    alpha *= 1.0 - stroke.grain * texture.grain(col, row);
                }
                let coverage = &mut self.coverage[(row - self.y) * self.width + col - self.x];
                let value = f64::from(*coverage);
                *coverage = (value + (1.0 - value) * alpha * flow) as f32;
            }
        }
    }
}

/// Rasterize one stroke directly into its coverage plane in the Wasm arena.
///
/// # Safety
/// Coverage has frame width * height floats. Points has count aligned
/// quadruples (document x, y, pressure, starts a new subpath). The two
/// asset pointers hold width * height floats and are disjoint from coverage.
/// The texture origin precedes every document pixel in the rasterized frame.
#[no_mangle]
pub unsafe extern "C" fn rasterize_brush_coverage_v2(
    frame: &[u32; 4], stroke: &Stroke, points: *const [f64; 4], count: usize,
    tip: *const f32, tip_width: usize, tip_height: usize, texture: *const f32, texture_width: usize,
    texture_height: usize, texture_x: usize, texture_y: usize, coverage: *mut f32,
) {
    let [x, y, width, height] = frame.map(|v| v as usize);
    let coverage = unsafe { from_raw_parts_mut(coverage, width * height) };
    coverage.fill(0.0);
    let points = unsafe { from_raw_parts(points, count) };
    let tip = Plane {
        data: unsafe { from_raw_parts(tip, tip_width * tip_height) }, width: tip_width, height: tip_height,
        origin: [0, 0],
    };
    let texture = Plane {
        data: unsafe { from_raw_parts(texture, texture_width * texture_height) },
        width: texture_width, height: texture_height, origin: [texture_x, texture_y],
    };
    let mut patch = Patch { coverage, x, y, width, height };
    let mut length = 0.0;
    for pair in points.windows(2) {
        if pair[1][3] == 0.0 {
            length += (pair[1][0] - pair[0][0]).hypot(pair[1][1] - pair[0][1]);
        }
    }
    let diameter = 2.0 * stroke.radius;
    let budget = (128_000_000.0 / (diameter * diameter)).clamp(256.0, 16000.0);
    let minimum = (1.0_f64).max(length / budget);
    let step = |pressure: f64| {
        minimum.max(diameter * stroke.spacing * if stroke.pressure != 0.0 { pressure.max(0.05) } else { 1.0 })
    };
    let mut index = 0;
    let mut visit = |point| {
        index += 1;
        patch.stamp(stroke, &tip, &texture, point, index);
    };
    if let Some(&[x, y, p, _]) = points.first() {
        visit([x, y, p]);
    }
    let mut remaining = points.first().map_or(minimum, |point| step(point[2]));
    for pair in points.windows(2) {
        let [x, y, p, start] = pair[1];
        if start != 0.0 {
            visit([x, y, p]);
            remaining = step(p);
            continue;
        }
        let [ax, ay, ap, _] = pair[0];
        let (dx, dy) = (x - ax, y - ay);
        let distance = dx.hypot(dy);
        while remaining <= distance {
            let t = remaining / distance;
            let pressure = ap + (p - ap) * t;
            visit([ax + dx * t, ay + dy * t, pressure]);
            remaining += step(pressure);
        }
        remaining -= distance;
    }
}
