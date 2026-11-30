//! Transfer curves for native document RGB and grayscale encodings.

use std::mem::MaybeUninit;
use std::slice::{from_raw_parts, from_raw_parts_mut};
use std::str::from_utf8;

const LINEAR: u8 = 0;
const SRGB: u8 = 1;
const POWER: u8 = 2;
const VIDEO: u8 = 3;
const ECI: u8 = 4;
const PROPHOTO: u8 = 5;

pub struct TransferParameters {
    pub(crate) kind: u8,
    pub(crate) curve: [f64; 3],
}

pub(crate) fn document_transfer(space: &str, encoding: bool) -> TransferParameters {
    let power = |gamma| TransferParameters {
        kind: POWER,
        curve: [0.0, 0.0, if encoding { 1.0 / gamma } else { gamma }],
    };
    // Inverse OETF coefficients from the bundled BT.709 / BT.2020 rTRC tags.
    let video = |a, b| TransferParameters { kind: VIDEO, curve: [a, b, 0.0] };
    let kind = match space {
        "gray-linear" | "linear" | "linear-srgb" | "linear-p3" | "linear-rec2020"
        | "linear-adobe-rgb" | "linear-prophoto-rgb" | "acescg" | "aces2065-1" => LINEAR,
        "gray-g22" => return power(2.2),
        "adobe-rgb" => return power(563.0 / 256.0),
        "dci-p3" => return power(2.6),
        "rec2020-g24" | "rec709-g24" => return power(2.4),
        "rec709" => return video(0.909912109375, 0.090087890625),
        "rec2020" => return video(0.90966796875, 0.09033203125),
        "eci-rgb-v2" => ECI,
        "prophoto-rgb" => PROPHOTO,
        _ => SRGB,
    };
    TransferParameters { kind, curve: [0.0; 3] }
}

macro_rules! sample_curve {
    ($name:ident, $number:ty) => {
        fn $name<const KIND: u8, const ENCODE: bool>(
            c: $number, [a, b, exponent]: [$number; 3],
        ) -> $number {
            let nonnegative = |x| if x < 0.0 { 0.0 } else { x };
            match (KIND, ENCODE) {
                (LINEAR, _) => c,
                (SRGB, true) if c <= 0.0031308 => c * 12.92,
                (SRGB, true) => 1.055 * nonnegative(c).powf((1.0_f64 / 2.4) as $number) - 0.055,
                (SRGB, false) if c <= 0.04045 => c / 12.92,
                (SRGB, false) => ((c + 0.055) / 1.055).powf(2.4),
                (POWER, _) => nonnegative(c).powf(exponent),
                (VIDEO, true) if c < 0.018 => c * 4.5,
                (VIDEO, true) => (nonnegative(c).powf(0.45) - b) / a,
                (VIDEO, false) if c < 0.081 => c / 4.5,
                (VIDEO, false) => nonnegative(a * c + b).powf((1.0_f64 / 0.45) as $number),
                (ECI, true) if c <= (216.0_f64 / 24389.0) as $number => c * (24389.0 / 2700.0),
                (ECI, true) => 1.16 * c.cbrt() - 0.16,
                (ECI, false) if c <= 0.08 => c * (2700.0 / 24389.0),
                (ECI, false) => ((c + 0.16) / 1.16).powf(3.0),
                (PROPHOTO, true) if c < 1.0 / 512.0 => c * 16.0,
                (PROPHOTO, true) => nonnegative(c).powf((1.0_f64 / 1.8) as $number),
                (PROPHOTO, false) if c < 1.0 / 32.0 => c / 16.0,
                (PROPHOTO, false) => nonnegative(c).powf(1.8),
                _ => unreachable!(),
            }
        }
    };
}

sample_curve!(sample, f32);
sample_curve!(sample_f64, f64);

pub(crate) fn decode_srgb64(value: f64) -> f64 {
    sample_f64::<SRGB, false>(value, [0.0; 3])
}

#[cfg(target_arch = "wasm32")]
pub(crate) fn working_component<const ENCODE: bool>(space: &str) -> impl Fn(f64) -> f64 {
    let transfer = document_transfer(space, ENCODE);
    let sample = match transfer.kind {
        LINEAR => sample_f64::<LINEAR, ENCODE>,
        SRGB => sample_f64::<SRGB, ENCODE>,
        POWER => sample_f64::<POWER, ENCODE>,
        VIDEO => sample_f64::<VIDEO, ENCODE>,
        ECI => sample_f64::<ECI, ENCODE>,
        PROPHOTO => sample_f64::<PROPHOTO, ENCODE>,
        _ => unreachable!(),
    };
    move |value| sample(value, transfer.curve)
}

macro_rules! apply_transfer {
    ($encode:expr, $kind:expr, $run:ident, $input:expr, $output:expr, $params:expr, $gray:expr) => {
        match ($kind, $encode) {
            (LINEAR, true) => $run::<LINEAR, true>($input, $output, $params, $gray),
            (LINEAR, false) => $run::<LINEAR, false>($input, $output, $params, $gray),
            (SRGB, true) => $run::<SRGB, true>($input, $output, $params, $gray),
            (SRGB, false) => $run::<SRGB, false>($input, $output, $params, $gray),
            (POWER, true) => $run::<POWER, true>($input, $output, $params, $gray),
            (POWER, false) => $run::<POWER, false>($input, $output, $params, $gray),
            (VIDEO, true) => $run::<VIDEO, true>($input, $output, $params, $gray),
            (VIDEO, false) => $run::<VIDEO, false>($input, $output, $params, $gray),
            (ECI, true) => $run::<ECI, true>($input, $output, $params, $gray),
            (ECI, false) => $run::<ECI, false>($input, $output, $params, $gray),
            (PROPHOTO, true) => $run::<PROPHOTO, true>($input, $output, $params, $gray),
            (PROPHOTO, false) => $run::<PROPHOTO, false>($input, $output, $params, $gray),
            _ => unreachable!(),
        }
    };
}

fn transfer_f64<const KIND: u8, const ENCODE: bool>(
    input: &[f64], output: &mut [MaybeUninit<f64>], params: [f64; 3], gray_rgb: bool,
) {
    let convert = |c| sample_f64::<KIND, ENCODE>(c, params);
    if gray_rgb {
        for (&rgb, destination) in input.as_chunks::<3>().0.iter().zip(output.as_chunks_mut::<3>().0) {
            let light = if ENCODE { convert(linear_luminance64(rgb)) } else { linear_luminance64(rgb.map(convert)) };
            destination.fill(MaybeUninit::new(light));
        }
    } else {
        for (&c, result) in input.iter().zip(output) {
            result.write(convert(c));
        }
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

pub(crate) fn gray_space(space: &str) -> bool {
    matches!(space, "gray-g22" | "gray-linear")
}

#[derive(Clone, Copy)]
pub(crate) struct WorkingTransfer {
    pub(crate) active: bool,
    gray: bool,
    encode: (TransferRgb, [f32; 3]),
    decode: (TransferRgb, [f32; 3]),
}

impl WorkingTransfer {
    pub(crate) fn new(space: &str) -> Self {
        let encode = document_transfer(space, true);
        let decode = document_transfer(space, false);
        let gray = gray_space(space);
        Self {
            active: encode.kind != LINEAR || gray,
            gray,
            encode: (select_transfer::<true>(encode.kind), encode.curve.map(|value| value as f32)),
            decode: (select_transfer::<false>(decode.kind), decode.curve.map(|value| value as f32)),
        }
    }

    pub(crate) fn encode(&self, rgb: [f32; 3]) -> [f32; 3] {
        (self.encode.0)(rgb, self.encode.1, self.gray)
    }

    pub(crate) fn decode(&self, rgb: [f32; 3]) -> [f32; 3] {
        (self.decode.0)(rgb, self.decode.1, self.gray)
    }
}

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

/// Report whether a working transfer needs conversion before allocating pixels.
/// # Safety
/// Space contains length readable bytes. Return codes are 0 for invalid UTF-8,
/// 1 for an active transfer and 2 for an identity transfer.
#[no_mangle]
pub unsafe extern "C" fn arachne_working_transfer_status_v1(
    space: *const u8, length: usize, rgb: bool,
) -> u8 {
    let Ok(space) = from_utf8(unsafe { from_raw_parts(space, length) }) else { return 0 };
    if document_transfer(space, false).kind == LINEAR && !(rgb && gray_space(space)) {
        2
    } else {
        1
    }
}

macro_rules! working_transfer {
    ($name:ident, $number:ty, $run:ident) => {
        /// Apply the working color space transfer to an entire float buffer.
        /// # Safety
        /// Input and output hold count disjoint values. Space contains length
        /// readable bytes. With RGB input, count is a multiple of three.
        #[no_mangle]
        pub unsafe extern "C" fn $name(
            input: *const $number, output: *mut MaybeUninit<$number>, count: usize,
            space: *const u8, length: usize, encode: bool, rgb: bool,
        ) -> bool {
            let Ok(space) = from_utf8(unsafe { from_raw_parts(space, length) }) else { return false };
            let transfer = document_transfer(space, encode);
            let (input, output) = unsafe { (from_raw_parts(input, count), from_raw_parts_mut(output, count)) };
            apply_transfer!(encode, transfer.kind, $run, input, output,
                            transfer.curve.map(|value| value as $number), rgb && gray_space(space));
            true
        }
    };
}

working_transfer!(arachne_color_transfer_v2, f32, transfer);
working_transfer!(arachne_color_transfer_f64_v2, f64, transfer_f64);
