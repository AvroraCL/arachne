//! Compositing for the drawing workspace's immediate brush patches.

use super::{clamped_byte, encode_scaled};
use core::slice::{from_raw_parts, from_raw_parts_mut};

#[repr(C)]
pub struct Edit {
    clip: [f64; 4],
    opacity: f64,
    value: f64,
    rgb: [f64; 3],
    kind: f64,
}

impl Edit {
    fn weight(&self, coverage: f32, x: f64, y: f64) -> f64 {
        let [left, top, right, bottom] = self.clip;
        if x < left || x >= right || y < top || y >= bottom {
            0.0
        } else {
            f64::from(coverage) * self.opacity
        }
    }

    fn is_mask(&self) -> bool {
        self.kind == 4.0
    }
}

fn update_mask(edits: &[Edit], amounts: &[f32], area: usize, i: usize, x: f64, y: f64, base: f64) -> f64 {
    let mut value = base;
    for (edit, coverage) in edits.iter().zip(amounts.chunks_exact(area)) {
        if edit.is_mask() {
            value += (edit.value - value) * edit.weight(coverage[i], x, y);
        }
    }
    value
}

fn box_pass(source: &[f32], output: &mut [f32], width: usize, height: usize, half: isize, edge: f64, vertical: bool) {
    let (lines, length, stride, next) = if vertical {
        (width, height, width, 1)
    } else {
        (height, width, 1, width)
    };
    let divisor = (2 * half + 1) as f64 + 2.0 * edge;
    for line in 0..lines {
        let start = line * next;
        let sample = |n: isize| f64::from(source[start + n.clamp(0, length as isize - 1) as usize * stride]);
        let mut sum = 0.0;
        for n in -half..=half {
            sum += sample(n);
        }
        for n in 0..length as isize {
            let outside = sample(n - half - 1) + sample(n + half + 1);
            output[start + n as usize * stride] = ((sum + edge * outside) / divisor) as f32;
            sum += sample(n + half + 1) - sample(n - half);
        }
    }
}

unsafe fn plane<'a, T>(ptr: *const T, size: usize) -> Option<&'a [T]> {
    (!ptr.is_null()).then(|| unsafe { from_raw_parts(ptr, size) })
}

unsafe fn plane_mut<'a, T>(ptr: *mut T, size: usize) -> Option<&'a mut [T]> {
    (!ptr.is_null()).then(|| unsafe { from_raw_parts_mut(ptr, size) })
}

/// Composite an affected brush rectangle, including feathered mask deltas.
///
/// # Safety
/// Packed planes, editing parameters, the transfer table and both scratch
/// arrays are aligned and disjoint. The input planes have one sample per
/// pixel, or four for RGBA, and absent neighbours or masks use null. Amounts
/// contains one packed plane for each edit. The output rectangle is within
/// the packed rectangle. Commit mode uses null pixels and updates the planes.
#[no_mangle]
pub unsafe extern "C" fn compose_brush_tile(
    frame: &[u32; 8], settings: &[f64; 4], active: *mut [f32; 4], below: *const [f32; 4],
    above: *const [f32; 4], raw: *mut f32, soft: *mut f32, coverage: *const f32,
    edits: *const Edit, count: usize, delta: *mut f32, scratch: *mut f32, half: isize,
    encoded: &[u8; 65536], pixels: *mut [u8; 4],
) {
    let [x, y, width, height, left, top, right, bottom] = frame.map(|v| v as usize);
    let [opacity, density, inspect_mask, box_edge] = *settings;
    let area = width * height;
    let active = unsafe { from_raw_parts_mut(active, area) };
    let amounts = unsafe { from_raw_parts(coverage, area * count) };
    let edits = unsafe { from_raw_parts(edits, count) };
    let (below, above, mut raw, mut soft, mut pixels, mut delta) = unsafe {
        (
            plane(below, area),
            plane(above, area),
            plane_mut(raw, area),
            plane_mut(soft, area),
            plane_mut(pixels, (right - left) * (bottom - top)),
            plane_mut(delta, area),
        )
    };
    if let Some(change) = &mut delta {
        for (i, slot) in change.iter_mut().enumerate() {
            let px = (x + i % width) as f64 + 0.5;
            let py = (y + i / width) as f64 + 0.5;
            let base = raw.as_ref().map_or(1.0, |plane| f64::from(plane[i]));
            *slot = (update_mask(edits, amounts, area, i, px, py, base) - base) as f32;
        }
        if let Some(temp) = unsafe { plane_mut(scratch, area) } {
            for _ in 0..3 {
                box_pass(change, temp, width, height, half, box_edge, true);
                box_pass(temp, change, width, height, half, box_edge, false);
            }
        }
    }
    for row in top..bottom {
        let py = (y + row) as f64 + 0.5;
        for col in left..right {
            let i = row * width + col;
            let px = (x + col) as f64 + 0.5;
            let change = delta.as_ref().map_or(0.0, |plane| f64::from(plane[i]));
            let unfiltered = raw.as_ref().map_or(1.0, |plane| f64::from(plane[i]));
            let filtered = soft.as_ref().map_or(unfiltered, |plane| f64::from(plane[i]));
            let mask = 1.0 - density * (1.0 - (filtered + change).clamp(0.0, 1.0));
            let [mut r, mut g, mut b, mut alpha] = active[i].map(f64::from);
            if inspect_mask == 0.0 || pixels.is_none() {
                for (edit, amount) in edits.iter().zip(amounts.chunks_exact(area)) {
                    if edit.is_mask() {
                        continue;
                    }
                    let weight = edit.weight(amount[i], px, py);
                    let kind = edit.kind as u8;
                    let ink_alpha = if kind & 2 != 0 { alpha } else { 1.0 };
                    let ink = |channel| {
                        if kind & 1 != 0 { 0.0 } else { edit.rgb[channel] * weight * ink_alpha }
                    };
                    r = r * (1.0 - weight) + ink(0);
                    g = g * (1.0 - weight) + ink(1);
                    b = b * (1.0 - weight) + ink(2);
                    if kind & 2 == 0 {
                        alpha = alpha * (1.0 - weight) + if kind & 1 != 0 { 0.0 } else { weight };
                    }
                }
            }
            if let Some(pixels) = &mut pixels {
                let out = &mut pixels[(row - top) * (right - left) + col - left];
                if inspect_mask != 0.0 {
                    let value = clamped_byte(mask * 255.0);
                    *out = [value, value, value, 255];
                    continue;
                }
                let below = below.map_or([0.0; 4], |plane| plane[i].map(f64::from));
                let above = above.map_or([0.0; 4], |plane| plane[i].map(f64::from));
                let opacity = opacity * mask;
                let rest = 1.0 - alpha * opacity;
                let front = 1.0 - above[3];
                alpha = (alpha * opacity + below[3] * rest) * front + 1.0 - front;
                for (c, ink) in [r, g, b].into_iter().enumerate() {
                    let v = if alpha != 0.0 {
                        (((ink * opacity + below[c] * rest) * front + above[c]) / alpha).clamp(0.0, 1.0)
                    } else {
                        0.0
                    };
                    out[c] = encode_scaled(v * 65535.0, encoded);
                }
                out[3] = clamped_byte(255.0 * alpha);
            } else {
                active[i] = [r as f32, g as f32, b as f32, alpha as f32];
                if let (Some(raw), Some(_)) = (&mut raw, &delta) {
                    raw[i] = update_mask(edits, amounts, area, i, px, py, unfiltered) as f32;
                    if let Some(soft) = &mut soft {
                        soft[i] = (filtered + change) as f32;
                    }
                }
            }
        }
    }
}
