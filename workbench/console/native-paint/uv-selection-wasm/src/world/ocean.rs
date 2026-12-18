//! A travelling, directional swell and a seamless wind-independent detail field.
//! Both renderers consume the same phases and slopes. No time integration or RNG.
use base64::{engine::general_purpose::STANDARD, Engine};
use serde_json::{json, Value};
use std::{f64::consts::TAU, ops::RangeInclusive};

pub(super) const SWELL: RangeInclusive<f64> = 0.25..=4.0;
const SIZE: usize = 256;

// Relative wavelength, spread in degrees and amplitude. Keep the sum under
// 1.5 so that ray intersection always starts outside the displaced surface.
const BANDS: [(f64, f64, f64); 8] = [
    (1.0, -8., 0.396),
    (0.739, 13., 0.281),
    (0.528, -32., 0.191),
    (0.359, 54., 0.127),
    (0.247, 4., 0.079),
    (0.177, -51., 0.051),
    (0.113, 31., 0.029),
    (0.076, -19., 0.017),
];

pub(crate) fn waves(
    wind: f64,
    direction: f64,
    swell: f64,
    spectrum: bool,
) -> Result<Value, &'static str> {
    if !(0.0..=50.0).contains(&wind)
        || !(0.0..=360.0).contains(&direction)
        || !SWELL.contains(&swell)
    {
        return Err("无效风浪参数");
    }
    let waves = BANDS.map(|(length, spread, a)| {
        let k = TAU / (length * (12.0 + wind * 2.6) * swell);
        let (x, z) = (direction + spread).to_radians().sin_cos();
        [k * x, k * z, (9.81 * k).sqrt(), a]
    });
    let mut result = json!({"waves":waves});
    if spectrum {
        result["ripples"] = Value::String(STANDARD.encode(spectrum_tile()));
    }
    Ok(result)
}

// Integer harmonics meet exactly at both repeat seams. Split x and y using
// angle addition: just one lookup table instead of millions of trig calls.
// RG are signed slopes, B is short crest breakup, A is longer-lived turbulence.
fn spectrum_tile() -> Vec<u8> {
    let phase: [(f32, f32); SIZE] = std::array::from_fn(|i| {
        let (s, c) = (TAU * i as f64 / SIZE as f64).sin_cos();
        (s as f32, c as f32)
    });
    let mut field = vec![[0f32; 4]; SIZE * SIZE];
    for j in 0..64 {
        let eddy = j >= 48;
        let angle = 2.3999632297 * j as f64;
        let frequency = if eddy {
            1. + (j * 7 % 13) as f64
        } else {
            5. + (j * 29 % 59) as f64
        };
        let (dx, dz) = (angle.sin() * frequency, angle.cos() * frequency);
        let step_x = dx.round() as i32 as usize;
        let step_z = dz.round() as i32 as usize;
        let offset = (j * 77 + j * j * 27) as usize;
        let weight = (6. / frequency).sqrt() as f32;
        let wx = weight * (dx / frequency) as f32;
        let wz = weight * (dz / frequency) as f32;
        let row: [_; SIZE] =
            std::array::from_fn(|x| phase[(x.wrapping_mul(step_x).wrapping_add(offset)) % SIZE]);
        for (z, pixels) in field.chunks_exact_mut(SIZE).enumerate() {
            let (sz, cz) = phase[z.wrapping_mul(step_z) % SIZE];
            for (p, &(sx, cx)) in pixels.iter_mut().zip(&row) {
                let height = sx * cz + cx * sz;
                if eddy {
                    p[3] += height * weight;
                } else {
                    let slope = cx * cz - sx * sz;
                    p[0] += slope * wx;
                    p[1] += slope * wz;
                    p[2] += height * weight;
                }
            }
        }
    }
    let mut bytes = Vec::with_capacity(SIZE * SIZE * 4);
    for [x, z, crest, turbulence] in field {
        bytes.extend(
            [x * 23., z * 23., crest * 19., turbulence * 12.].map(|v| (128. + v).round() as u8),
        );
    }
    bytes
}
