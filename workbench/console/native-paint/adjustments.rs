//! Pointwise adjustments for the drawing workspace's authored RGB encoding.

use crate::composite::{luminance, range};
use std::slice::{from_raw_parts, from_raw_parts_mut};

type Rgb = [f32; 3];
type Curve = [f32; 4096];

fn apply(input: &[Rgb], output: &mut [Rgb], operation: impl Fn(Rgb) -> Rgb) {
    for (out, &rgb) in output.iter_mut().zip(input) {
        *out = operation(rgb).map(|c| c.clamp(0.0, 1.0));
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

/// Run a prepared adjustment on one batch of RGB pixels.
/// # Safety
/// Input and output each hold count initialized RGB triples and do not
/// overlap. For the given operation, params has 2, 6, 28, 11, 0, 1, or 0
/// double values respectively. Curve mode also supplies four optional
/// pointers to fixed-size lookup tables (null means identity).
#[no_mangle]
pub unsafe extern "C" fn arachne_adjust_rgb_v1(
    input: *const Rgb, output: *mut Rgb, count: usize, operation: u8,
    params: *const f64, curves: *const [*const Curve; 4],
) {
    let (input, output) = unsafe { (from_raw_parts(input, count), from_raw_parts_mut(output, count)) };
    match operation {
        0 => {
            let [gain, offset] = unsafe { *params.cast::<[f64; 2]>() }.map(|p| p as f32);
            apply(input, output, |rgb| rgb.map(|c| (c - 0.5) * gain + 0.5 + offset));
        }
        1 => {
            let hue = unsafe { *params.cast::<[f64; 6]>() }.map(|p| p as f32);
            apply(input, output, |rgb| hue_saturation(rgb, hue));
        }
        2 => {
            let values = unsafe { from_raw_parts(params, 28) };
            let relative = values[27] != 0.0;
            let tones: Vec<_> = values[..27].chunks_exact(3).enumerate()
                .filter(|(_, channels)| channels.iter().any(|&v| v != 0.0))
                .map(|(index, c)| (index, [c[0] as f32, c[1] as f32, c[2] as f32])).collect();
            apply(input, output, |rgb| selective_color(rgb, &tones, relative));
        }
        3 => {
            let values = unsafe { from_raw_parts(params, 11) };
            let middle = values[9];
            let reverse = values[10] != 0.0;
            let widths = [middle, 1.0 - middle];
            let slope: [[f64; 3]; 2] = std::array::from_fn(|i| {
                std::array::from_fn(|c| (values[(i + 1) * 3 + c] - values[i * 3 + c]) / widths[i])
            });
            apply(input, output, |rgb| {
                let tone = luminance(rgb);
                let tone = f64::from(if reverse { 1.0 - tone } else { tone }).clamp(0.0, 1.0);
                let row = usize::from(tone >= middle);
                let delta = tone - if row == 0 { 0.0 } else { middle };
                std::array::from_fn(|c| (values[row * 3 + c] + delta * slope[row][c]) as f32)
            });
        }
        4 => apply(input, output, |rgb| rgb.map(|c| 1.0 - c)),
        5 => {
            let levels = unsafe { *params } as f32;
            apply(input, output, |rgb| rgb.map(|c| (c * levels).round_ties_even() / levels));
        }
        6 => {
            let [master, red, green, blue] = unsafe { (*curves).map(|lut| lut.as_ref()) };
            apply(input, output, |rgb| {
                let [r, g, b] = rgb.map(|value| curve(value, master));
                [curve(r, red), curve(g, green), curve(b, blue)]
            });
        }
        _ => unreachable!(),
    }
}
