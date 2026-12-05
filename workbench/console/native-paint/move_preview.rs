//! Browser compositor for masked moving layers and stationary foregrounds.
//! The JS bridge owns the arena starting at __heap_base. Kernels take
//! caller-provided scratch buffers and keep the Rust heap unused.
use core::slice::{from_raw_parts, from_raw_parts_mut};

/// An opaque composited strip can cover the saved canvas without blending twice.
///
/// # Safety
/// The caller supplies a readable strip of `count` RGBA pixels.
#[no_mangle]
pub unsafe extern "C" fn move_strip_is_opaque(pixels: *const [u8; 4], count: usize) -> bool {
    unsafe { from_raw_parts(pixels, count) }.iter().all(|pixel| pixel[3] == 255)
}

mod brush_preview;
mod brush_input;
mod brush_coverage;
mod brush_luminance;
mod brush_scatter;
mod pen_geometry;
mod exr_scanlines;
mod png_scanlines;
#[allow(dead_code)] mod mesh_vectors;
mod mesh_attribute;
mod mesh_position;
mod model_marquee;
mod viewport_topology;
mod viewport_transform;

fn alpha(pixel: u32) -> u8 {
    (pixel >> 24) as u8
}

const CLEAR_PATCH: u32 = 4;

/// Scan a packed RGBA strip and expand the bounds in source-region coordinates.
///
/// # Safety
/// Pixels holds width * rows initialized RGBA records, disjoint from bounds.
#[no_mangle]
pub unsafe extern "C" fn scan_move_alpha(
    pixels: *const [u8; 4],
    width: usize,
    rows: usize,
    first_row: usize,
    bounds: &mut [usize; 4],
    probe: bool,
) -> bool {
    let pixels = unsafe { from_raw_parts(pixels, width * rows) };
    for (row, pixels) in pixels.chunks_exact(width).enumerate() {
        let Some(left) = pixels.iter().position(|pixel| pixel[3] != 0) else {
            continue;
        };
        if probe {
            return true;
        }
        let right = left + pixels[left..].iter().rposition(|pixel| pixel[3] != 0).unwrap() + 1;
        bounds[0] = bounds[0].min(left);
        bounds[1] = bounds[1].min(first_row + row);
        bounds[2] = bounds[2].max(right);
        bounds[3] = first_row + row + 1;
    }
    bounds[0] < bounds[2]
}

fn coverage(pixel: u32) -> f64 {
    f64::from(alpha(pixel)) / 255.0
}

fn linear_rgb(pixel: u32, shift: u32, transfer: &[f32; 256]) -> f64 {
    f64::from(transfer[((pixel >> shift) as u8) as usize])
}

/// Decode the saved RGBA bytes into the browser brush's premultiplied plane.
/// Preserve the f64 alpha multiplication of the JavaScript canvas preview.
///
/// # Safety
/// Input and output are aligned, disjoint and hold count pixels each.
#[no_mangle]
pub unsafe extern "C" fn decode_brush_tile_rgba(
    pixels: *const u32, count: usize, transfer: &[f32; 256], output: *mut [f32; 4],
) {
    let (pixels, output) = unsafe { (from_raw_parts(pixels, count), from_raw_parts_mut(output, count)) };
    for (&pixel, dest) in pixels.iter().zip(output) {
        let a = coverage(pixel);
        *dest = [
            (linear_rgb(pixel, 0, transfer) * a) as f32,
            (linear_rgb(pixel, 8, transfer) * a) as f32,
            (linear_rgb(pixel, 16, transfer) * a) as f32,
            a as f32,
        ];
    }
}

fn clamped_byte(value: f64) -> u8 {
    let integer = value as u8;
    let fraction = value - f64::from(integer);
    let round_up = fraction > 0.5 || (fraction == 0.5 && integer % 2 != 0);
    integer.saturating_add(round_up as u8)
}

fn encode(value: f64, transfer: &[u8; 65536]) -> u8 {
    encode_scaled(value * 65535.0, transfer)
}

fn encode_scaled(scaled: f64, transfer: &[u8; 65536]) -> u8 {
    let index = scaled as usize;
    // JavaScript's Math.round chooses the larger integer on a tie.
    let rounded = index + ((scaled - index as f64) >= 0.5) as usize;
    transfer[rounded.min(65535)]
}

#[repr(C)]
#[derive(Clone, Copy)]
pub struct Plane {
    pixels: u32,
    underlay: u32,
    left: u32,
    top: u32,
    width: u32,
    height: u32,
    mode: u32,
}

impl Plane {
    fn index(&self, col: u32, row: u32) -> Option<usize> {
        let x = col.wrapping_sub(self.left);
        let y = row.wrapping_sub(self.top);
        (x < self.width && y < self.height).then(|| (y * self.width + x) as usize)
    }

    fn at(&self, arena: &[u32], col: u32, row: u32) -> u32 {
        self.index(col, row).map_or(0, |p| arena[self.pixels as usize + p])
    }
}

/// Lay out a strip's clipped source planes once, then populate the foreground
/// and replay records in their original order. Records can share source bytes.
///
/// # Safety
/// Sources and unique records have source_count entries. Indices and records
/// have record_count entries, with each index smaller than source_count.
/// The four buffers are aligned and disjoint. Bounds use canvas pixel units.
#[no_mangle]
pub unsafe extern "C" fn plan_move_strip(
    sources: *const [i32; 6],
    source_count: usize,
    indices: *const u32,
    record_count: usize,
    unique: *mut Plane,
    records: *mut Plane,
    left: i32,
    top: i32,
    width: i32,
    height: i32,
) -> u32 {
    let (sources, indices, unique, records) = unsafe {
        (
            from_raw_parts(sources, source_count),
            from_raw_parts(indices, record_count),
            from_raw_parts_mut(unique, source_count),
            from_raw_parts_mut(records, record_count),
        )
    };
    let mut pixels = 0;
    for (&[x, y, right, bottom, mode, underlay], record) in sources.iter().zip(unique.iter_mut()) {
        let start = x.max(left);
        let first = y.max(top);
        let span = (right.min(left + width) - start).max(0) as u32;
        let rows = (bottom.min(top + height) - first).max(0) as u32;
        let area = span * rows;
        let base = pixels;
        if mode as u32 != CLEAR_PATCH {
            pixels += area;
        }
        let underlay = if underlay == 0 {
            u32::MAX
        } else {
            let offset = pixels;
            pixels += area;
            offset
        };
        *record = Plane {
            pixels: base,
            underlay,
            left: (start - left) as u32,
            top: (first - top) as u32,
            width: span,
            height: rows,
            mode: mode as u32,
        };
    }
    for (record, &index) in records.iter_mut().zip(indices) {
        *record = unique[index as usize];
    }
    pixels
}

/// Restore vacated sprite regions and prior composites into one patch strip.
///
/// # Safety
/// The output is writable and disjoint from the planes and arena. Each
/// nonempty record lies inside the output and each copy lies inside the arena.
#[no_mangle]
pub unsafe extern "C" fn restore_move_backdrop(
    output: *mut u32,
    width: usize,
    height: usize,
    planes: *const Plane,
    count: usize,
    arena: *const u32,
    pixels: usize,
) {
    let (output, planes, arena) = unsafe {
        (
            from_raw_parts_mut(output, width * height),
            from_raw_parts(planes, count),
            from_raw_parts(arena, pixels),
        )
    };
    for plane in planes {
        let span = plane.width as usize;
        if span == 0 || plane.height == 0 {
            continue;
        }
        let mut destination = plane.top as usize * width + plane.left as usize;
        let mut source = plane.pixels as usize;
        for _ in 0..plane.height {
            let target = &mut output[destination..destination + span];
            if plane.mode == CLEAR_PATCH {
                target.fill(0);
            } else {
                target.copy_from_slice(&arena[source..source + span]);
            }
            destination += width;
            source += span;
        }
    }
}

fn rgb(pixel: u32, linear: &[f32; 256]) -> [f64; 3] {
    [0, 8, 16].map(|shift| linear_rgb(pixel, shift, linear))
}

fn replay(
    ground: u32,
    stack: &[Plane],
    arena: &[u32],
    col: u32,
    row: u32,
    linear: &[f32; 256],
    encoded: &[u8; 65536],
) -> u32 {
    let mut alpha = coverage(ground);
    let mut accumulated = rgb(ground, linear);
    for layer in stack {
        let pixel = layer.at(arena, col, row);
        let cover = coverage(pixel);
        if cover == 0.0 {
            continue;
        }
        let back = alpha * (1.0 - cover);
        let sum = cover + back;
        for (dst, src) in accumulated.iter_mut().zip(rgb(pixel, linear)) {
            let mix = match layer.mode {
                1 => *dst * src,
                2 => *dst + src - *dst * src,
                3 if *dst <= 0.5 => 2.0 * *dst * src,
                3 => 1.0 - 2.0 * (1.0 - *dst) * (1.0 - src),
                _ => src,
            };
            *dst = (back * *dst + cover * (src + alpha * (mix - src))) / sum;
        }
        alpha = sum;
    }
    let mut output = u32::from(clamped_byte(255.0 * alpha)) << 24;
    for (channel, value) in accumulated.into_iter().enumerate() {
        output |= u32::from(encode(value, encoded)) << (8 * channel);
    }
    output
}

fn composite_affine(
    source: u32,
    ground: u32,
    front: &[Plane],
    arena: &[u32],
    col: u32,
    row: u32,
    linear: &[f32; 256],
    encoded: &[u8; 65536],
) -> u32 {
    let alpha = coverage(source);
    let back = coverage(ground) * (1.0 - alpha);
    let sum = alpha + back;
    let mut accumulated = rgb(source, linear);
    for layer in front {
        let pixel = layer.at(arena, col, row);
        let cover = coverage(pixel);
        if cover == 0.0 {
            continue;
        }
        for (dst, src) in accumulated.iter_mut().zip(rgb(pixel, linear)) {
            match layer.mode {
                1 => *dst *= 1.0 + cover * (src - 1.0),
                2 => *dst += cover * src * (1.0 - *dst),
                _ => *dst += cover * (src - *dst),
            }
        }
    }
    let mut output = u32::from(clamped_byte(sum * 255.0)) << 24;
    for (channel, (value, ground)) in accumulated.into_iter().zip(rgb(ground, linear)).enumerate() {
        let value = value * alpha + ground * back;
        output |= u32::from(encode_scaled(65535.0 * value / sum, encoded)) << (8 * channel);
    }
    output
}

/// # Safety
/// The input and writable output contain width * height pixels with positive
/// width. Plane records contain front_count + stack_count elements. Each
/// nonempty plane fits entirely in the arena at its specified offset; the
/// underlay offset is either valid for that same extent or u32::MAX.
/// Inputs do not overlap the output.
#[no_mangle]
pub unsafe extern "C" fn blend_move_stack(
    sprite: *const u32,
    output: *mut u32,
    width: usize,
    height: usize,
    planes: *const Plane,
    front_count: usize,
    stack_count: usize,
    arena: *const u32,
    pixels: usize,
    linear: *const [f32; 256],
    encoded: *const [u8; 65536],
) {
    let (sprite, output, planes, arena, linear, encoded) = unsafe {
        (
            from_raw_parts(sprite, width * height),
            from_raw_parts_mut(output, width * height),
            from_raw_parts(planes, front_count + stack_count),
            from_raw_parts(arena, pixels),
            &*linear,
            &*encoded,
        )
    };
    let (front, stack) = planes.split_at(front_count);
    let can_cache = stack.is_empty() && front.len() <= 1;
    let mut previous = (0, 0, 0);
    let mut mixed = 0;
    for (row, (source, destination)) in sprite.chunks_exact(width)
        .zip(output.chunks_exact_mut(width)).enumerate() {
        let row = row as u32;
        for (col, (&source, out)) in source.iter().zip(destination).enumerate() {
            if alpha(source) == 0 {
                continue;
            }
            if front.is_empty() && (alpha(source) == 255 || alpha(*out) == 0) {
                *out = source;
                continue;
            }
            let col = col as u32;
            if !stack.is_empty() {
                if let Some(ground) = front.iter().filter(|p| p.underlay != u32::MAX)
                    .find_map(|p| p.index(col, row).map(|i| arena[p.underlay as usize + i])) {
                    *out = replay(ground, stack, arena, col, row, linear, encoded);
                    continue;
                }
            }
            if can_cache {
                let tint = front.first().map_or(0, |p| p.at(arena, col, row));
                let inputs = (source, *out, tint);
                if inputs != previous {
                    previous = inputs;
                    mixed = composite_affine(source, *out, front, arena, col, row, linear, encoded);
                }
                *out = mixed;
            } else {
                *out = composite_affine(source, *out, front, arena, col, row, linear, encoded);
            }
        }
    }
}

fn blend(
    sprite: u32,
    ground: u32,
    band: u32,
    linear: &[f32; 256],
    encoded: &[u8; 65536],
) -> u32 {
    let band_alpha = coverage(band);
    if band_alpha == 0.0 && (alpha(sprite) == 255 || alpha(ground) == 0) {
        return sprite;
    }
    let sprite_alpha = coverage(sprite);
    let under_weight = coverage(ground) * (1.0 - sprite_alpha);
    let base_alpha = sprite_alpha + under_weight;
    let result_alpha = band_alpha + base_alpha * (1.0 - band_alpha);
    let mut result = u32::from(clamped_byte(result_alpha * 255.0)) << 24;
    for shift in [0, 8, 16] {
        let base = (linear_rgb(sprite, shift, linear) * sprite_alpha
            + linear_rgb(ground, shift, linear) * under_weight)
            / base_alpha;
        let value = if band_alpha == 0.0 {
            base
        } else {
            let color = linear_rgb(band, shift, linear);
            let mixed = if base <= 0.5 {
                2.0 * base * color
            } else {
                1.0 - 2.0 * (1.0 - base) * (1.0 - color)
            };
            (base * base_alpha * (1.0 - band_alpha)
                + band_alpha * (color + base_alpha * (mixed - color)))
                / result_alpha
        };
        result |= u32::from(encode(value, encoded)) << shift;
    }
    result
}

/// # Safety
/// Each pointer is aligned and valid for the declared number of pixels or
/// transfer entries. Output is writable and disjoint from the inputs. The
/// overlay rectangle, when nonempty, is within the current destination strip.
#[no_mangle]
pub unsafe extern "C" fn blend_overlay_band(
    sprite: *const u32,
    output: *mut u32,
    band: *const u32,
    underlay: *const u32,
    width: usize,
    height: usize,
    band_x: usize,
    band_y: usize,
    band_width: usize,
    band_height: usize,
    linear: *const [f32; 256],
    encoded: *const [u8; 65536],
) {
    let (sprite, output, band, underlay, linear, encoded) = unsafe {
        (
            from_raw_parts(sprite, width * height),
            from_raw_parts_mut(output, width * height),
            from_raw_parts(band, band_width * band_height),
            from_raw_parts(underlay, band_width * band_height),
            &*linear,
            &*encoded,
        )
    };
    let mut previous = (0, 0, 0);
    let mut mixed = 0;
    for (row, (source_row, out_row)) in sprite
        .chunks_exact(width)
        .zip(output.chunks_exact_mut(width))
        .enumerate()
    {
        let band_row = row.wrapping_sub(band_y);
        for (col, (&source, target)) in source_row.iter().zip(out_row).enumerate() {
            if alpha(source) == 0 {
                continue;
            }
            let band_col = col.wrapping_sub(band_x);
            let (ground, tint) = if band_row < band_height && band_col < band_width {
                let index = band_row * band_width + band_col;
                (underlay[index], band[index])
            } else {
                (*target, 0)
            };
            let inputs = (source, ground, tint);
            if inputs != previous {
                previous = inputs;
                mixed = blend(source, ground, tint, linear, encoded);
            }
            *target = mixed;
        }
    }
}
