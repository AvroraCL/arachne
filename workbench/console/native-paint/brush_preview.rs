//! Compositing for the drawing workspace's immediate brush patches.

use super::{brush_coverage::{BrushSpec, Stroke}, clamped_byte, encode_scaled};
use core::slice::{from_raw_parts, from_raw_parts_mut};

/// Predict the next tile from the last pointer step and align it to 64 pixels.
#[no_mangle]
pub extern "C" fn brush_tile_origin(
    origin: &mut [u32; 2],
    x: f64,
    y: f64,
    previous_x: f64,
    previous_y: f64,
    grid: u32,
    side: u32,
) {
    let grid = f64::from(grid);
    let side = f64::from(side);
    let (dx, dy) = (x - previous_x, y - previous_y);
    let distance = dx.hypot(dy);
    let mut target = [x, y];
    if distance > 0.0 {
        let ahead = (side / 4.0 / grid).min(distance * 6.0);
        target[0] += dx / distance * ahead;
        target[1] += dy / distance * ahead;
    }
    *origin = target.map(|value| {
        let cells = (value * grid - side / 2.0) / 64.0;
        ((cells + 0.5).floor() * 64.0).clamp(0.0, grid - side) as u32
    });
}

#[repr(C)]
pub struct PreviewStroke {
    brush: BrushSpec,
    clip: [f64; 4],
    opacity: f64,
    value: f64,
    count: u32,
    flags: u32,
    color: u32,
    _padding: u32,
}

impl PreviewStroke {
    fn edit(&self, grid: f64, linear: &[f32; 256], grayscale: bool, alpha_locked: bool) -> Edit {
        let kind = if self.flags & 4 != 0 {
            4
        } else {
            (self.flags & 1) | (u32::from(alpha_locked || self.flags & 2 != 0) << 1)
        };
        let rgb = if self.color == u32::MAX {
            [0.0; 3]
        } else {
            [16, 8, 0].map(|shift| f64::from(linear[((self.color >> shift) & 255) as usize]))
        };
        let rgb = if grayscale {
            [0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2]; 3]
        } else {
            rgb
        };
        Edit {
            clip: self.clip.map(|value| value * grid),
            opacity: self.opacity,
            value: self.value,
            rgb,
            kind: f64::from(kind),
        }
    }
}

/// Plan the sampled rectangle and the interior that can safely be displayed.
/// Return 0 for an unavailable tile, 1 for a visible rectangle, and 2 for an
/// empty clipped rectangle, and 3 if a clipped replay covers every new mark
/// since the displayed prefix. Rasterization reuses the same strokes and points.
///
/// # Safety
/// The stroke and point buffers are aligned and contain the declared counts.
/// Each stroke consumes its own count of points from the shared point buffer.
/// The raster and edit output buffers have stroke_count entries.
/// All buffers are aligned and disjoint. Stamp positions are replaced in place
/// with their document-pixel coordinates.
#[no_mangle]
pub unsafe extern "C" fn plan_brush_tile(
    frame: &mut [u32; 8],
    filter: &mut [f64; 2],
    strokes: *const PreviewStroke,
    stroke_count: usize,
    points: *mut [f64; 4],
    point_count: usize,
    raster: *mut Stroke,
    edits: *mut Edit,
    linear: &[f32; 256],
    grayscale: bool,
    alpha_locked: bool,
    tile_x: u32,
    tile_y: u32,
    grid: u32,
    side: u32,
    feather: f64,
    commit: bool,
    clip_to_tile: bool,
    displayed: usize,
) -> u32 {
    let strokes = unsafe { from_raw_parts(strokes, stroke_count) };
    let mut points = unsafe { from_raw_parts_mut(points, point_count) };
    // On a tile change we replay the prefix to reconstruct its coverage inside
    // the new tile. Only the connecting segment and the suffix must fit for
    // pixels already displayed outside it to remain authoritative.
    let mut covers_tail = clip_to_tile && !commit && feather == 0.0
        && stroke_count == 1 && (1..point_count).contains(&displayed);
    let raster = unsafe { from_raw_parts_mut(raster, stroke_count) };
    let edits = unsafe { from_raw_parts_mut(edits, stroke_count) };
    let variance = feather * feather / 3.0;
    let half = (((1.0 + 12.0 * variance).sqrt() - 1.0) / 2.0).floor();
    let edge = ((2.0 * half + 1.0) * (variance - half * (half + 1.0) / 3.0)
        / (2.0 * ((half + 1.0) * (half + 1.0) - variance))).clamp(0.0, 1.0);
    let halo = if feather != 0.0 { 3 * (half as u32 + 1) } else { 0 };
    *filter = [half, edge];
    let [mut l, mut t, mut r, mut b] = [f64::from(grid), f64::from(grid), 0.0, 0.0];
    for ((input, raster), edit) in strokes.iter().zip(raster.iter_mut()).zip(edits.iter_mut()) {
        let (stamps, remaining) = points.split_at_mut(input.count as usize);
        points = remaining;
        *raster = input.brush.raster(f64::from(grid));
        *edit = input.edit(f64::from(grid), linear, grayscale, alpha_locked);
        let reach = raster.preview_reach(input.flags & 8 != 0) + f64::from(halo);
        for (i, [x, y, _, _]) in stamps.iter_mut().enumerate() {
            *x *= f64::from(grid);
            *y *= f64::from(grid);
            if covers_tail && i + 1 >= displayed {
                covers_tail = (*x - reach).max(0.) >= f64::from(tile_x)
                    && (*y - reach).max(0.) >= f64::from(tile_y)
                    && (*x + reach).min(f64::from(grid)) <= f64::from(tile_x + side)
                    && (*y + reach).min(f64::from(grid)) <= f64::from(tile_y + side);
            }
            l = l.min(*x - reach);
            t = t.min(*y - reach);
            r = r.max(*x + reach);
            b = b.max(*y + reach);
        }
    }
    let [mut l, mut t, mut r, mut b] = [
        l.floor() as u32, t.floor() as u32, (r.ceil() as u32).min(grid), (b.ceil() as u32).min(grid),
    ];
    let [mut left, mut top, mut right, mut bottom] = [l, t, r, b];
    let [tile_right, tile_bottom] = [tile_x + side, tile_y + side];
    if clip_to_tile {
        // A draft may show only pixels with known filter neighbours. Advancing
        // a saved feathered tile requires all changed pixels to be available.
        if commit && halo != 0 && (l < tile_x || t < tile_y || r > tile_right || b > tile_bottom) {
            return 0;
        }
        if l < tile_x { l = tile_x; left = l + halo; }
        if t < tile_y { t = tile_y; top = t + halo; }
        if r > tile_right { r = tile_right; right = r.saturating_sub(halo); }
        if b > tile_bottom { b = tile_bottom; bottom = b.saturating_sub(halo); }
        if left >= right || top >= bottom {
            return 2;
        }
    }
    if l >= r || t >= b || l < tile_x || t < tile_y || r > tile_right || b > tile_bottom {
        return 0;
    }
    *frame = [l, t, r - l, b - t, left - l, top - t, right - l, bottom - t];
    if covers_tail { 3 } else { 1 }
}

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
