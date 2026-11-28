//! Pointwise adjustments for the drawing workspace's authored RGB encoding.

use crate::composite::{luminance, range, select_blend, set_luminance, NORMAL};
use crate::transfer::select_transfer;
use std::slice::{from_raw_parts, from_raw_parts_mut};

type Rgb = [f32; 3];
type Curve = [f32; 4096];

#[repr(C)]
pub struct LayerOptions {
    encode_params: [f32; 3],
    decode_params: [f32; 3],
    opacity: f32,
    kind: u8,
    gray: bool,
    blend: u8,
}

enum Batch<'a> {
    Rgb(&'a [Rgb], &'a mut [Rgb]),
    Layer {
        target: &'a mut [[f32; 4]],
        mask: Option<(&'a [isize], &'a [f32])>,
        options: &'a LayerOptions,
    },
}

impl Batch<'_> {
    fn apply(self, operation: impl Fn(Rgb) -> Rgb) {
        let adjust = |rgb| operation(rgb).map(|c| c.clamp(0.0, 1.0));
        match self {
            Self::Rgb(input, output) => {
                for (out, &rgb) in output.iter_mut().zip(input) {
                    *out = adjust(rgb);
                }
            }
            Self::Layer { target, mask, options } => apply_layer(target, mask, options, adjust),
        }
    }
}

fn apply_layer(
    target: &mut [[f32; 4]], mask: Option<(&[isize], &[f32])>,
    options: &LayerOptions, adjust: impl Fn(Rgb) -> Rgb,
) {
    let encode = select_transfer::<true>(options.kind);
    let decode = select_transfer::<false>(options.kind);
    let blend = select_blend(options.blend);
    let encoded = options.kind != 0 || options.gray;
    // Consecutive pixels often have identical straight RGB. Reuse the
    // transformed color in a flat run, even when alpha or mask weight varies.
    let mut last: Option<([u32; 3], Rgb)> = None;
    let mut edit = |pixel: &mut [f32; 4], opacity: f32| {
        let [r, g, b, a] = *pixel;
        if !(a > 0.0) {
            return;
        }
        let base = [r / a, g / a, b / a];
        let key = base.map(f32::to_bits);
        let mixed = match last {
            Some((previous, mixed)) if previous == key => mixed,
            _ => {
                let mut color = adjust(if encoded { encode(base, options.encode_params, options.gray) } else { base });
                if encoded {
                    color = decode(color, options.decode_params, options.gray);
                }
                let mixed = if options.blend == NORMAL { color } else { blend(base, color) };
                last = Some((key, mixed));
                mixed
            }
        };
        for (channel, color) in pixel[..3].iter_mut().zip(mixed) {
            *channel += (color * a - *channel) * opacity;
        }
    };
    if let Some((ids, coverage)) = mask {
        for (&id, &value) in ids.iter().zip(coverage) {
            if value > 0.0 {
                edit(&mut target[id as usize], options.opacity * value);
            }
        }
    } else {
        for pixel in target {
            edit(pixel, options.opacity);
        }
    }
}

fn hue_angle([r, g, b]: Rgb, high: f32, delta: f32) -> f32 {
    let distance = delta.max(1e-7);
    let hue = if high == r {
        (g - b) / distance
    } else if high == g {
        (b - r) / distance + 2.0
    } else {
        (r - g) / distance + 4.0
    };
    (hue * 60.0).rem_euclid(360.0)
}

fn angular_distance(hue: f32, center: f32) -> f32 {
    ((hue - center + 180.0).rem_euclid(360.0) - 180.0).abs()
}

fn hue_saturation(rgb: Rgb, [hue, strength, light, center, width, falloff]: [f32; 6]) -> Rgb {
    let (low, high) = range(rgb);
    let delta = high - low;
    let chromatic = delta > 1e-7;
    let angle = hue_angle(rgb, high, delta);
    let hue = ((angle + hue) / 360.0).rem_euclid(1.0);
    let mut lightness = (high + low) * 0.5;
    let mut saturation = (delta / (1.0 - (2.0 * lightness - 1.0).abs()).max(1e-7)).clamp(0.0, 1.0);
    saturation += (if strength >= 0.0 { 1.0 - saturation } else { saturation }) * strength;
    if !chromatic {
        saturation = 0.0;
    }
    lightness += (if light >= 0.0 { 1.0 - lightness } else { lightness }) * light;
    let amplitude = saturation * lightness.min(1.0 - lightness);
    let adjusted = [0.0, 8.0, 4.0].map(|offset| {
        let p = (offset + hue * 12.0).rem_euclid(12.0);
        lightness - amplitude * (p - 3.0).min(9.0 - p).clamp(-1.0, 1.0)
    });
    if center < 0.0 {
        return adjusted;
    }
    if !chromatic {
        return rgb;
    }
    let distance = angular_distance(angle, center);
    let weight = if falloff != 0.0 {
        let w = (1.0 - (distance - width) / falloff).clamp(0.0, 1.0);
        w * (w * (3.0 - 2.0 * w))
    } else if distance <= width {
        1.0
    } else {
        0.0
    };
    std::array::from_fn(|c| rgb[c] + (adjusted[c] - rgb[c]) * weight)
}

fn selective_color(rgb: Rgb, tones: &[(usize, Rgb)], relative: bool) -> Rgb {
    let (low, high) = range(rgb);
    let chroma = high - low;
    let angle = hue_angle(rgb, high, chroma);
    let process = rgb.map(|c| 1.0 - c);
    let mut shift = [0.0; 3];
    // Preserve the original accumulation order: six hue ranges, white,
    // black, then neutral.
    for &(index, tone) in tones {
        let weight = match index {
            6 => (2.0 * low - 1.0).max(0.0),
            7 => (1.0 - 2.0 * high).max(0.0),
            8 => (1.0 - ((high - 0.5).abs() + (low - 0.5).abs())).clamp(0.0, 1.0),
            h => chroma * (1.0 - angular_distance(angle, h as f32 * 60.0) / 60.0).clamp(0.0, 1.0),
        };
        if weight != 0.0 {
            for c in 0..3 {
                let delta = if relative { process[c] * tone[c] } else { tone[c] };
                shift[c] += weight * delta.clamp(-process[c], rgb[c]);
            }
        }
    }
    std::array::from_fn(|c| rgb[c] - shift[c])
}

fn curve(value: f32, lut: Option<&Curve>) -> f32 {
    let Some(lut) = lut else { return value; };
    let scaled = value.clamp(0.0, 1.0) * (lut.len() - 1) as f32;
    let left = scaled as usize;
    let fraction = f64::from(scaled) - left as f64;
    let delta = lut[(left + 1).min(lut.len() - 1)] - lut[left];
    (f64::from(lut[left]) + fraction * f64::from(delta)) as f32
}

fn gamma(value: f32, exponent: f32) -> f32 {
    match exponent {
        1.0 => value,
        0.5 => value.sqrt(),
        2.0 => value * value,
        _ => value.powf(exponent),
    }
}

fn color_balance(rgb: Rgb, shifts: &[Rgb; 3], preserve: bool) -> Rgb {
    let light = luminance(rgb);
    let shadows = (1.0 - 2.0 * light).clamp(0.0, 1.0);
    let highlights = (2.0 * light - 1.0).clamp(0.0, 1.0);
    let midtones = 1.0 - shadows - highlights;
    let color = std::array::from_fn(|c| {
        // Accumulate the three tone banks with the same f32 rounding as
        // the matrix product in the previous compositor.
        let shift = highlights.mul_add(shifts[2][c], midtones.mul_add(shifts[1][c], shadows * shifts[0][c]));
        rgb[c] + shift
    });
    if preserve { set_luminance(color, light) } else { color }
}

/// Run a prepared adjustment on one batch of RGB pixels.
/// # Safety
/// Input and output each hold count initialized RGB triples and do not
/// overlap. For the given operation, params has 2, 6, 28, 11, 0, 1, 0,
/// 6, 3, 3, or 10 double values respectively. Curve mode also supplies
/// four optional fixed-size lookup table pointers (null means identity).
#[no_mangle]
pub unsafe extern "C" fn arachne_adjust_rgb_v2(
    input: *const Rgb, output: *mut Rgb, count: usize, operation: u8,
    params: *const f64, curves: *const [*const Curve; 4],
) {
    let (input, output) = unsafe { (from_raw_parts(input, count), from_raw_parts_mut(output, count)) };
    unsafe { run(Batch::Rgb(input, output), operation, params, curves) };
}

unsafe fn run(batch: Batch<'_>, operation: u8, params: *const f64, curves: *const [*const Curve; 4]) {
    match operation {
        0 => {
            let [gain, offset] = unsafe { *params.cast::<[f64; 2]>() }.map(|p| p as f32);
            batch.apply(|rgb| rgb.map(|c| (c - 0.5) * gain + 0.5 + offset));
        }
        1 => {
            let hue = unsafe { *params.cast::<[f64; 6]>() }.map(|p| p as f32);
            batch.apply(|rgb| hue_saturation(rgb, hue));
        }
        2 => {
            let values = unsafe { from_raw_parts(params, 28) };
            let relative = values[27] != 0.0;
            let tones: Vec<_> = values[..27].chunks_exact(3).enumerate()
                .filter(|(_, channels)| channels.iter().any(|&v| v != 0.0))
                .map(|(index, c)| (index, [c[0] as f32, c[1] as f32, c[2] as f32])).collect();
            batch.apply(|rgb| selective_color(rgb, &tones, relative));
        }
        3 => {
            let values = unsafe { from_raw_parts(params, 11) };
            let middle = values[9];
            let reverse = values[10] != 0.0;
            let widths = [middle, 1.0 - middle];
            let slope: [[f64; 3]; 2] = std::array::from_fn(|i| {
                std::array::from_fn(|c| (values[(i + 1) * 3 + c] - values[i * 3 + c]) / widths[i])
            });
            batch.apply(|rgb| {
                let tone = luminance(rgb);
                let tone = f64::from(if reverse { 1.0 - tone } else { tone }).clamp(0.0, 1.0);
                let row = usize::from(tone >= middle);
                let delta = tone - if row == 0 { 0.0 } else { middle };
                std::array::from_fn(|c| (values[row * 3 + c] + delta * slope[row][c]) as f32)
            });
        }
        4 => batch.apply(|rgb| rgb.map(|c| 1.0 - c)),
        5 => {
            let levels = unsafe { *params } as f32;
            batch.apply(|rgb| rgb.map(|c| (c * levels).round_ties_even() / levels));
        }
        6 => {
            let [master, red, green, blue] = unsafe { (*curves).map(|lut| lut.as_ref()) };
            batch.apply(|rgb| {
                let [r, g, b] = rgb.map(|value| curve(value, master));
                [curve(r, red), curve(g, green), curve(b, blue)]
            });
        }
        7 => {
            let [low, span, out_low, out_span, exponent, channel] = unsafe { *params.cast::<[f64; 6]>() };
            let [low, span, out_low, out_span, exponent] = [low, span, out_low, out_span, exponent].map(|x| x as f32);
            let adjust = |c: f32| out_low + gamma(((c - low) / span).clamp(0.0, 1.0), exponent) * out_span;
            if channel == -1.0 {
                batch.apply(|rgb| rgb.map(adjust));
            } else {
                let channel = channel as usize;
                batch.apply(|mut rgb| { rgb[channel] = adjust(rgb[channel]); rgb });
            }
        }
        8 => {
            let [gain, offset, exponent] = unsafe { *params.cast::<[f64; 3]>() }.map(|x| x as f32);
            batch.apply(|rgb| rgb.map(|c| gamma((c * gain + offset).max(0.0), exponent)));
        }
        9 => {
            let [r, g, b] = unsafe { *params.cast::<[f64; 3]>() }.map(|x| x as f32);
            batch.apply(|[x, y, z]| [x * r + y * g + z * b; 3]);
        }
        10 => {
            let p = unsafe { from_raw_parts(params, 10) };
            let shifts = std::array::from_fn(|i| std::array::from_fn(|c| p[i * 3 + c] as f32));
            batch.apply(|rgb| color_balance(rgb, &shifts, p[9] != 0.0));
        }
        _ => unreachable!(),
    }
}

/// Apply one pointwise adjustment directly to its existing premultiplied layer.
/// # Safety
/// Target contains count writable pixels, disjoint from the inputs.
/// Null ids means the whole target. Otherwise ids and weights hold selected
/// entries and each index is distinct and within the target. The adjustment
/// parameters follow the same convention as arachne_adjust_rgb_v2.
#[no_mangle]
pub unsafe extern "C" fn arachne_adjust_layer_v1(
    target: *mut [f32; 4], count: usize, ids: *const isize, weights: *const f32, selected: usize,
    options: *const LayerOptions, operation: u8, params: *const f64, curves: *const [*const Curve; 4],
) {
    let target = unsafe { from_raw_parts_mut(target, count) };
    let mask = if ids.is_null() {
        None
    } else {
        Some(unsafe { (from_raw_parts(ids, selected), from_raw_parts(weights, selected)) })
    };
    unsafe { run(Batch::Layer { target, mask, options: &*options }, operation, params, curves) };
}

/// # Safety
/// Same buffers as V2. Only modes 0 through 6 are requested by V1 callers.
#[no_mangle]
pub unsafe extern "C" fn arachne_adjust_rgb_v1(
    input: *const Rgb, output: *mut Rgb, count: usize, operation: u8,
    params: *const f64, curves: *const [*const Curve; 4],
) {
    unsafe { arachne_adjust_rgb_v2(input, output, count, operation, params, curves) };
}

/// Build the monotone cubic table for an authored master or channel curve.
/// # Safety
/// Points contain count pairs with strictly increasing x from 0 to 255.
/// Count is at least two. The independent output is a writable 4096-value
/// table.
#[no_mangle]
pub unsafe extern "C" fn arachne_curve_lut_v1(
    points: *const [f64; 2], count: usize, output: *mut Curve,
) {
    let points = unsafe { from_raw_parts(points, count) };
    let output = unsafe { &mut *output };
    let spans: Vec<_> = points.windows(2).map(|part| part[1][0] - part[0][0]).collect();
    let slopes: Vec<_> = points.windows(2).zip(&spans).map(|(part, h)| (part[1][1] - part[0][1]) / h).collect();
    let mut tangents = vec![0.0; count];
    tangents[0] = slopes[0];
    tangents[count - 1] = slopes[count - 2];
    for i in 1..count - 1 {
        if slopes[i - 1] * slopes[i] > 0.0 {
            let a = 2.0 * spans[i] + spans[i - 1];
            let b = spans[i] + 2.0 * spans[i - 1];
            tangents[i] = (a + b) / (a / slopes[i - 1] + b / slopes[i]);
        }
    }
    let mut i = 0;
    let last = output.len() - 1;
    let step = 255.0 / last as f64;
    for (index, value) in output.iter_mut().enumerate() {
        let x = if index == last { 255.0 } else { index as f64 * step };
        while i + 1 < count - 1 && points[i + 1][0] <= x {
            i += 1;
        }
        let h = spans[i];
        let t = (x - points[i][0]) / h;
        let t2 = t * t;
        let t3 = t2 * t;
        let y = (2.0 * t3 - 3.0 * t2 + 1.0) * points[i][1]
            + (t3 - 2.0 * t2 + t) * h * tangents[i]
            + (-2.0 * t3 + 3.0 * t2) * points[i + 1][1]
            + (t3 - t2) * h * tangents[i + 1];
        *value = (y / 255.0).clamp(0.0, 1.0) as f32;
    }
}
