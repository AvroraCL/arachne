//! Transfer curves for native document RGB and grayscale encodings.

use std::mem::MaybeUninit;
use std::slice::{from_raw_parts, from_raw_parts_mut};

const LINEAR: u8 = 0;
const SRGB: u8 = 1;
const POWER: u8 = 2;
const VIDEO: u8 = 3;
const ECI: u8 = 4;
const PROPHOTO: u8 = 5;
const ECI_TOE: f32 = (216.0_f64 / 24389.0) as f32;

fn nonnegative(x: f32) -> f32 {
    if x < 0.0 { 0.0 } else { x }
}

fn sample<const KIND: u8, const ENCODE: bool>(c: f32, [a, b, exponent]: [f32; 3]) -> f32 {
    match (KIND, ENCODE) {
        (LINEAR, _) => c,
        (SRGB, true) if c <= 0.0031308 => c * 12.92,
        (SRGB, true) => 1.055 * nonnegative(c).powf((1.0_f64 / 2.4) as f32) - 0.055,
        (SRGB, false) if c <= 0.04045 => c / 12.92,
        (SRGB, false) => ((c + 0.055) / 1.055).powf(2.4),
        (POWER, _) => nonnegative(c).powf(exponent),
        (VIDEO, true) if c < 0.018 => c * 4.5,
        (VIDEO, true) => (nonnegative(c).powf(0.45) - b) / a,
        (VIDEO, false) if c < 0.081 => c / 4.5,
        (VIDEO, false) => nonnegative(a * c + b).powf((1.0_f64 / 0.45) as f32),
        (ECI, true) if c <= ECI_TOE => c * (24389.0 / 2700.0),
        (ECI, true) => 1.16 * c.cbrt() - 0.16,
        (ECI, false) if c <= 0.08 => c * (2700.0 / 24389.0),
        (ECI, false) => ((c + 0.16) / 1.16).powf(3.0),
        (PROPHOTO, true) if c < 1.0 / 512.0 => c * 16.0,
        (PROPHOTO, true) => nonnegative(c).powf((1.0_f64 / 1.8) as f32),
        (PROPHOTO, false) if c < 1.0 / 32.0 => c / 16.0,
        (PROPHOTO, false) => nonnegative(c).powf(1.8),
        _ => unreachable!(),
    }
}

pub(crate) fn gray([r, g, b]: [f32; 3]) -> f32 {
    r * 0.2126 + g * 0.7152 + b * 0.0722
}

pub(crate) fn linear_luminance64([r, g, b]: [f64; 3]) -> f64 {
    r * 0.2126 + g * 0.7152 + b * 0.0722
}

fn rgb<const KIND: u8, const ENCODE: bool>(color: [f32; 3], params: [f32; 3], gray_rgb: bool) -> [f32; 3] {
    let convert = |c| sample::<KIND, ENCODE>(c, params);
    if gray_rgb {
        let light = if ENCODE { convert(gray(color)) } else { gray(color.map(convert)) };
        [light; 3]
    } else {
        color.map(convert)
    }
}

pub(crate) type TransferRgb = fn([f32; 3], [f32; 3], bool) -> [f32; 3];

pub(crate) fn select_transfer<const ENCODE: bool>(kind: u8) -> TransferRgb {
    match kind {
        LINEAR => rgb::<LINEAR, ENCODE>,
        SRGB => rgb::<SRGB, ENCODE>,
        POWER => rgb::<POWER, ENCODE>,
        VIDEO => rgb::<VIDEO, ENCODE>,
        ECI => rgb::<ECI, ENCODE>,
        PROPHOTO => rgb::<PROPHOTO, ENCODE>,
        _ => unreachable!(),
    }
}

fn transfer<const KIND: u8, const ENCODE: bool>(
    input: &[f32], output: &mut [MaybeUninit<f32>], params: [f32; 3], gray_rgb: bool,
) {
    let convert = |c| sample::<KIND, ENCODE>(c, params);
    if gray_rgb {
        for (source, destination) in input.chunks_exact(3).zip(output.chunks_exact_mut(3)) {
            let converted = rgb::<KIND, ENCODE>([source[0], source[1], source[2]], params, true);
            destination.fill(MaybeUninit::new(converted[0]));
        }
    } else {
        for (&c, result) in input.iter().zip(output) {
            result.write(convert(c));
        }
    }
}

/// Apply a transfer curve to floats before working-space math or display.
/// # Safety
/// Input contains count floats, output has count writable slots and is disjoint,
/// kind is one of 0 through 5, and count is a multiple of 3 for gray RGB.
#[no_mangle]
pub unsafe extern "C" fn arachne_color_transfer_v1(
    input: *const f32, output: *mut f32, count: usize,
    kind: u8, encode: bool, gray_rgb: bool, a: f32, b: f32, exponent: f32,
) {
    let (input, output) = unsafe {
        (from_raw_parts(input, count), from_raw_parts_mut(output.cast::<MaybeUninit<f32>>(), count))
    };
    let params = [a, b, exponent];
    match (kind, encode) {
        (LINEAR, true) => transfer::<LINEAR, true>(input, output, params, gray_rgb),
        (LINEAR, false) => transfer::<LINEAR, false>(input, output, params, gray_rgb),
        (SRGB, true) => transfer::<SRGB, true>(input, output, params, gray_rgb),
        (SRGB, false) => transfer::<SRGB, false>(input, output, params, gray_rgb),
        (POWER, true) => transfer::<POWER, true>(input, output, params, gray_rgb),
        (POWER, false) => transfer::<POWER, false>(input, output, params, gray_rgb),
        (VIDEO, true) => transfer::<VIDEO, true>(input, output, params, gray_rgb),
        (VIDEO, false) => transfer::<VIDEO, false>(input, output, params, gray_rgb),
        (ECI, true) => transfer::<ECI, true>(input, output, params, gray_rgb),
        (ECI, false) => transfer::<ECI, false>(input, output, params, gray_rgb),
        (PROPHOTO, true) => transfer::<PROPHOTO, true>(input, output, params, gray_rgb),
        (PROPHOTO, false) => transfer::<PROPHOTO, false>(input, output, params, gray_rgb),
        _ => unreachable!(),
    }
}
