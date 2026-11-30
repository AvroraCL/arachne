//! Convert between straight bytes and linear premultiplied document pixels.

use crate::transfer::{gray, select_transfer};
use std::mem::MaybeUninit;
use std::slice::{from_raw_parts, from_raw_parts_mut};

pub(crate) const BUCKETS: usize = 4096;

#[inline]
pub(crate) fn shift_div_255(value: u32) -> u32 {
    ((value >> 8) + value) >> 8
}

#[inline]
pub(crate) fn straight_rgba8_over(mut destination: [u8; 4], rgb: [u8; 3], alpha: u8) -> [u8; 4] {
    if alpha == 0 {
        return destination;
    }
    if destination[3] == 0 || alpha == 255 {
        return [rgb[0], rgb[1], rgb[2], alpha];
    }
    // Preserve Pillow's seven fractional bits for straight RGBA source-over.
    let source = u32::from(alpha);
    let behind = u32::from(destination[3]) * (255 - source);
    let output = source * 255 + behind;
    let source_weight = source * 255 * 255 * 128 / output;
    let destination_weight = 255 * 128 - source_weight;
    for (channel, source) in destination[..3].iter_mut().zip(rgb) {
        let weighted = u32::from(source) * source_weight + u32::from(*channel) * destination_weight;
        *channel = (shift_div_255(weighted + (128 << 7)) >> 7) as u8;
    }
    destination[3] = shift_div_255(output + 128) as u8;
    destination
}

pub(crate) fn srgb_byte(value: f32, codes: &[u8; BUCKETS + 1], boundaries: &[f32; 256]) -> u8 {
    let value = value.max(0.0).min(1.0);
    let bucket = (value * BUCKETS as f32) as usize;
    let code = codes[bucket];
    code + (value >= boundaries[code as usize]) as u8
}

pub(crate) fn unit_byte(value: f32) -> u8 {
    (value.clamp(0.0, 1.0) * 255.0).round_ties_even() as u8
}

#[inline]
pub(crate) fn encode_pixel([r, g, b, alpha]: [f32; 4], encode_rgb: impl Fn([f32; 3]) -> [u8; 3]) -> [u8; 4] {
    if alpha > 0.0 {
        let [r, g, b] = encode_rgb([r / alpha, g / alpha, b / alpha]);
        [r, g, b, unit_byte(alpha)]
    } else {
        [0; 4]
    }
}

fn encode_rgba(
    pixels: &[[f32; 4]], output: &mut [MaybeUninit<[u8; 4]>],
    encode_rgb: impl Fn([f32; 3]) -> [u8; 3],
) {
    for (&pixel, destination) in pixels.iter().zip(output) {
        destination.write(encode_pixel(pixel, &encode_rgb));
    }
}

/// Encode a contiguous batch using quantization boundaries from the reference
/// f32 transfer function. Any bucket crosses at most one 8-bit boundary.
///
/// # Safety
/// The input and output each contain count RGBA pixels and do not overlap.
/// The two lookup buffers are readable for their fixed lengths. Code 255
/// has an infinite next boundary and the transfer maps to 0 through 255.
#[no_mangle]
pub unsafe extern "C" fn arachne_encode_srgb_v1(
    pixels: *const [f32; 4],
    count: usize,
    codes: *const [u8; BUCKETS + 1],
    boundaries: *const [f32; 256],
    output: *mut MaybeUninit<[u8; 4]>,
) {
    let (pixels, codes, boundaries, output) = unsafe {
        (
            from_raw_parts(pixels, count),
            &*codes,
            &*boundaries,
            from_raw_parts_mut(output, count),
        )
    };
    encode_rgba(pixels, output, |rgb| rgb.map(|v| srgb_byte(v, codes, boundaries)));
}

/// Pack an image document using its existing working-space transfer curve.
///
/// # Safety
/// Input and output each contain count aligned, disjoint pixels.
/// Kind is one of the six documented document transfer curve kinds.
#[no_mangle]
pub unsafe extern "C" fn arachne_encode_working_rgba_v1(
    pixels: *const [f32; 4], count: usize, kind: u8, params: &[f32; 3], gray: bool,
    output: *mut MaybeUninit<[u8; 4]>,
) {
    let (pixels, output) = unsafe {
        (from_raw_parts(pixels, count), from_raw_parts_mut(output, count))
    };
    if kind == 0 && !gray {
        encode_rgba(pixels, output, |rgb| rgb.map(unit_byte));
    } else {
        let transfer = select_transfer::<true>(kind);
        encode_rgba(pixels, output, |rgb| transfer(rgb, *params, gray).map(unit_byte));
    }
}

pub(crate) struct DecodeRgba<'a> {
    pub(crate) color: &'a [f32; 256],
    pub(crate) alpha: &'a [f32; 256],
}

impl DecodeRgba<'_> {
    pub(crate) fn pixel<const GRAY: bool>(&self, [r, g, b, a]: [u8; 4]) -> [f32; 4] {
        let rgb = [r, g, b].map(|c| self.color[c as usize]);
        let [r, g, b] = if GRAY { [gray(rgb); 3] } else { rgb };
        let a = self.alpha[a as usize];
        [r * a, g * a, b * a, a]
    }

    pub(crate) fn center<const GRAY: bool>(&self, pixels: [[u8; 4]; 4]) -> [f32; 4] {
        let mut rgba = [0.0; 4];
        // Match the existing four center taps and the f32 addition order.
        for pixel in pixels {
            for (value, sample) in rgba.iter_mut().zip(self.pixel::<GRAY>(pixel)) {
                *value += sample * 0.25;
            }
        }
        rgba
    }
}

fn decode_rows<const GRAY: bool>(
    row_at: impl Fn(usize) -> *const [u8; 4], source_width: usize,
    [width, height]: [usize; 2], step: usize, reverse_rows: bool,
    transfer: DecodeRgba<'_>, output: &mut [MaybeUninit<[f32; 4]>],
) {
    // Each addressed row is initialized and borrowed by the caller for this operation.
    let source = |y| unsafe { from_raw_parts(row_at(y), source_width) };
    for (row, target) in output.chunks_exact_mut(width).enumerate() {
        let y = if reverse_rows { height - 1 - row } else { row };
        if step == 1 {
            for (&pixel, destination) in source(y).iter().zip(target) {
                destination.write(transfer.pixel::<GRAY>(pixel));
            }
        } else {
            let y = y * step + step / 2;
            let rows = [source(y - 1), source(y)];
            for (x, destination) in target.iter_mut().enumerate() {
                let x = x * step + step / 2;
                destination.write(transfer.center::<GRAY>([
                    rows[0][x - 1], rows[0][x], rows[1][x - 1], rows[1][x],
                ]));
            }
        }
    }
}

/// Decode a packed RGBA image or a reduced raster checkpoint directly into
/// premultiplied values, with optional grayscale luminance and row reversal.
///
/// # Safety
/// Input points to the first logical row. Each row addressed by the output
/// dimensions and step is readable for source_width pixels at its signed
/// byte pitch. At step 1, row and column indices are direct. For step > 1
/// each axis reads the two neighbors at index * step + step / 2 - 1 and +0.
/// Output is aligned, disjoint and has width * height entries. Both tables
/// contain 256 aligned floats.
#[no_mangle]
pub unsafe extern "C" fn arachne_decode_rgba_v2(
    pixels: *const u8, pitch: isize, source_width: usize, width: usize, height: usize, step: usize,
    color: &[f32; 256], alpha: &[f32; 256], gray: bool, reverse_rows: bool,
    output: *mut MaybeUninit<[f32; 4]>,
) {
    let output = unsafe { from_raw_parts_mut(output, width * height) };
    let row = |y: usize| unsafe { pixels.offset(y as isize * pitch).cast::<[u8; 4]>() };
    let transfer = DecodeRgba { color, alpha };
    if gray {
        decode_rows::<true>(row, source_width, [width, height], step, reverse_rows, transfer, output);
    } else {
        decode_rows::<false>(row, source_width, [width, height], step, reverse_rows, transfer, output);
    }
}

/// Convert ICC-adjusted center taps to bottom-up premultiplied preview pixels.
///
/// # Safety
/// Input and output have side * side initialized tap groups and writable
/// pixels respectively and do not overlap. Each table holds 256 floats.
#[no_mangle]
pub unsafe extern "C" fn arachne_decode_rgba_centers_v1(
    taps: *const [[u8; 4]; 4],
    side: usize,
    color: &[f32; 256],
    alpha: &[f32; 256],
    gray: bool,
    output: *mut MaybeUninit<[f32; 4]>,
) {
    let taps = unsafe { from_raw_parts(taps, side * side) };
    let output = unsafe { from_raw_parts_mut(output, side * side) };
    let transfer = DecodeRgba { color, alpha };
    for (source, target) in taps.chunks_exact(side).zip(output.chunks_exact_mut(side).rev()) {
        for (&samples, dst) in source.iter().zip(target) {
            dst.write(if gray { transfer.center::<true>(samples) } else { transfer.center::<false>(samples) });
        }
    }
}
