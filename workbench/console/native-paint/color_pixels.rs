//! Convert between straight bytes and linear premultiplied document pixels.

use crate::transfer::{document_transfer, gray, select_transfer, TransferRgb};
use std::mem::MaybeUninit;
use std::slice::{from_raw_parts, from_raw_parts_mut};
use std::sync::LazyLock;

const BUCKETS: usize = 4096;

pub(crate) static LINEAR_BYTES: [f32; 256] = {
    let mut bytes = [0.0; 256];
    let mut i = 0;
    while i < bytes.len() {
        bytes[i] = i as f32 / 255.0;
        i += 1;
    }
    bytes
};

pub(crate) static SRGB_BYTES: LazyLock<[f32; 256]> = LazyLock::new(|| {
    let decode = select_transfer::<false>(1);
    LINEAR_BYTES.map(|value| decode([value; 3], [0.0; 3], false)[0])
});

#[inline]
// Integer coverage in units of 1 / output, including fractional edge pixels.
pub(crate) fn texture_footprint(i: usize, input: usize, output: usize) -> impl Iterator<Item = (usize, f64)> {
    let start = i * input;
    let end = start + input;
    (start / output..end.div_ceil(output)).map(move |p| {
        let overlap = end.min((p + 1) * output) - start.max(p * output);
        (p, overlap as f64)
    })
}

pub(crate) fn texture_decode_table(srgb: bool) -> &'static [f32; 256] {
    if srgb { &SRGB_BYTES } else { &LINEAR_BYTES }
}

pub(crate) fn working_decode_table(space: &str) -> [f32; 256] {
    let spec = document_transfer(space, false);
    match spec.kind {
        0 => LINEAR_BYTES,
        1 => *SRGB_BYTES,
        kind => {
            let decode = select_transfer::<false>(kind);
            let params = spec.curve.map(|value| value as f32);
            LINEAR_BYTES.map(|value| decode([value; 3], params, false)[0])
        }
    }
}

pub(crate) struct TransferQuantization {
    codes: [u8; BUCKETS + 1],
    boundaries: [f32; 256],
}

pub(crate) static SRGB_QUANTIZATION: LazyLock<TransferQuantization> =
    LazyLock::new(|| TransferQuantization::new("srgb"));
static REC709_QUANTIZATION: LazyLock<TransferQuantization> =
    LazyLock::new(|| TransferQuantization::new("rec709"));
static REC2020_QUANTIZATION: LazyLock<TransferQuantization> =
    LazyLock::new(|| TransferQuantization::new("rec2020"));

impl TransferQuantization {
    fn new(space: &str) -> Self {
        let spec = document_transfer(space, true);
        let transfer = select_transfer::<true>(spec.kind);
        let params = spec.curve.map(|value| value as f32);
        let quantize = |linear| unit_byte(transfer([linear; 3], params, false)[0]);
        let codes = std::array::from_fn(|bucket| quantize(bucket as f32 / BUCKETS as f32));
        // These curves cross at most one quantization boundary per bucket.
        debug_assert!(codes.windows(2).all(|ends| ends[1] >= ends[0] && ends[1] - ends[0] <= 1));
        let mut boundaries = [f32::INFINITY; 256];
        for (code, boundary) in boundaries[..255].iter_mut().enumerate() {
            // Positive f32 bit patterns are ordered. Find the first value
            // whose transfer and ties-to-even rounding reaches the next code.
            let (mut low, mut high) = (0, 1.0_f32.to_bits());
            while low < high {
                let mid = (low + high) / 2;
                if quantize(f32::from_bits(mid)) <= code as u8 {
                    low = mid + 1;
                } else {
                    high = mid;
                }
            }
            *boundary = f32::from_bits(low);
        }
        Self { codes, boundaries }
    }

    #[inline]
    pub(crate) fn byte(&self, value: f32) -> u8 {
        let value = value.max(0.0).min(1.0);
        let bucket = (value * BUCKETS as f32) as usize;
        // Each bucket crosses at most one boundary.
        let code = self.codes[bucket];
        code + (value >= self.boundaries[code as usize]) as u8
    }
}

#[cfg(test)]
mod quantization_tests {
    use super::*;

    #[test]
    fn video_tables_match_direct_transfer_at_every_code_boundary() {
        for (space, table) in [("rec709", &*REC709_QUANTIZATION), ("rec2020", &*REC2020_QUANTIZATION)] {
            let spec = document_transfer(space, true);
            let transfer = select_transfer::<true>(spec.kind);
            let params = spec.curve.map(|value| value as f32);
            let check = |value| {
                assert_eq!(table.byte(value), unit_byte(transfer([value; 3], params, false)[0]),
                    "{space} at {value:?}");
            };
            assert!(table.codes.windows(2).all(|ends| ends[1] >= ends[0] && ends[1] - ends[0] <= 1));
            for boundary in &table.boundaries[..255] {
                let bits = boundary.to_bits();
                for sample in bits - 2..=bits + 2 {
                    check(f32::from_bits(sample));
                }
            }
            for i in 0..=65_536 {
                check(i as f32 / 65_536.0);
            }
            for value in [-8.0, -0.001, 1.25, 8.0] {
                check(value);
            }
        }
    }
}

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

pub(crate) enum ColorEncoding {
    Table(&'static TransferQuantization),
    Linear,
    Working { transfer: TransferRgb, params: [f32; 3], gray: bool },
}

impl ColorEncoding {
    pub(crate) fn working(space: &str) -> Self {
        match space {
            "rec709" => return Self::Table(&REC709_QUANTIZATION),
            "rec2020" => return Self::Table(&REC2020_QUANTIZATION),
            _ => (),
        }
        let transfer = document_transfer(space, true);
        let gray = matches!(space, "gray-g22" | "gray-linear");
        match transfer.kind {
            1 => Self::Table(&SRGB_QUANTIZATION),
            0 if !gray => Self::Linear,
            kind => Self::Working {
                transfer: select_transfer::<true>(kind),
                params: transfer.curve.map(|value| value as f32),
                gray,
            },
        }
    }

    pub(crate) fn write<T>(
        &self, pixels: &[[f32; 4]], output: &mut [T], store: impl FnMut(&mut T, [u8; 4]),
    ) {
        fn write_pixels<T>(
            pixels: &[[f32; 4]], output: &mut [T], mut store: impl FnMut(&mut T, [u8; 4]),
            encode: impl Fn([f32; 3]) -> [u8; 3],
        ) {
            for (&pixel, target) in pixels.iter().zip(output) {
                store(target, encode_pixel(pixel, &encode));
            }
        }
        match *self {
            Self::Table(codes) => write_pixels(pixels, output, store, |rgb| rgb.map(|c| codes.byte(c))),
            Self::Linear => write_pixels(pixels, output, store, |rgb| rgb.map(unit_byte)),
            Self::Working { transfer, params, gray } =>
                write_pixels(pixels, output, store, |rgb| transfer(rgb, params, gray).map(unit_byte)),
        }
    }
}

/// Pack an image document using its existing working-space transfer curve.
///
/// # Safety
/// Input and output each contain count aligned, disjoint pixels.
/// Space names the working color space and is readable for space_length bytes.
#[no_mangle]
pub unsafe extern "C" fn arachne_encode_working_rgba_v2(
    pixels: *const [f32; 4], count: usize, space: *const u8, space_length: usize,
    output: *mut MaybeUninit<[u8; 4]>,
) -> bool {
    let Ok(space) = std::str::from_utf8(unsafe { from_raw_parts(space, space_length) }) else { return false };
    let (pixels, output) = unsafe {
        (from_raw_parts(pixels, count), from_raw_parts_mut(output, count))
    };
    ColorEncoding::working(space).write(pixels, output, |out, pixel| { out.write(pixel); });
    true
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
/// Output is aligned, disjoint and has width * height entries. Space names
/// the working space and is readable for space_length bytes.
#[no_mangle]
pub unsafe extern "C" fn arachne_decode_rgba_v3(
    pixels: *const u8, pitch: isize, source_width: usize, width: usize, height: usize, step: usize,
    space: *const u8, space_length: usize, reverse_rows: bool,
    output: *mut MaybeUninit<[f32; 4]>,
) -> bool {
    let Ok(space) = std::str::from_utf8(unsafe { from_raw_parts(space, space_length) }) else { return false };
    let output = unsafe { from_raw_parts_mut(output, width * height) };
    let row = |y: usize| unsafe { pixels.offset(y as isize * pitch).cast::<[u8; 4]>() };
    let color = working_decode_table(space);
    let transfer = DecodeRgba { color: &color, alpha: &LINEAR_BYTES };
    if matches!(space, "gray-g22" | "gray-linear") {
        decode_rows::<true>(row, source_width, [width, height], step, reverse_rows, transfer, output);
    } else {
        decode_rows::<false>(row, source_width, [width, height], step, reverse_rows, transfer, output);
    }
    true
}
