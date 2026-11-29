//! Convert between straight bytes and linear premultiplied document pixels.

use crate::transfer::select_transfer;
use std::mem::MaybeUninit;
use std::slice::{from_raw_parts, from_raw_parts_mut};

pub(crate) const BUCKETS: usize = 4096;

pub(crate) fn srgb_byte(value: f32, codes: &[u8; BUCKETS + 1], boundaries: &[f32; 256]) -> u8 {
    let value = value.max(0.0).min(1.0);
    let bucket = (value * BUCKETS as f32) as usize;
    let code = codes[bucket];
    code + (value >= boundaries[code as usize]) as u8
}

pub(crate) fn unit_byte(value: f32) -> u8 {
    (value.clamp(0.0, 1.0) * 255.0).round_ties_even() as u8
}

fn encode_rgba(
    pixels: &[[f32; 4]], output: &mut [MaybeUninit<[u8; 4]>],
    encode_rgb: impl Fn([f32; 3]) -> [u8; 3],
) {
    for (&[r, g, b, alpha], destination) in pixels.iter().zip(output) {
        let packed = if alpha > 0.0 {
            let [r, g, b] = encode_rgb([r / alpha, g / alpha, b / alpha]);
            [r, g, b, unit_byte(alpha)]
        } else {
            [0; 4]
        };
        destination.write(packed);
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

/// Decode RGBA bytes using the selected working space's transfer table.
/// Rows may be written in reverse order for the compositor's UV raster.
///
/// # Safety
/// Input and output contain width * height pixels and do not overlap. Width
/// is positive. The color and alpha tables each contain all 256 byte values.
#[no_mangle]
pub unsafe extern "C" fn arachne_decode_rgba_v1(
    pixels: *const [u8; 4],
    width: usize,
    height: usize,
    color: *const [f32; 256],
    alpha: *const [f32; 256],
    reverse_rows: bool,
    output: *mut [f32; 4],
) {
    let (pixels, color, alpha, output) = unsafe {
        (
            from_raw_parts(pixels, width * height),
            &*color,
            &*alpha,
            from_raw_parts_mut(output, width * height),
        )
    };

    for (y, target) in output.chunks_exact_mut(width).enumerate() {
        let y = if reverse_rows { height - 1 - y } else { y };
        let source = &pixels[y * width..(y + 1) * width];
        for (&[r, g, b, a], destination) in source.iter().zip(target) {
            let a = alpha[a as usize];
            *destination = [
                color[r as usize] * a,
                color[g as usize] * a,
                color[b as usize] * a,
                a,
            ];
        }
    }
}
