//! Browser compositor for a masked moving sprite under a single overlay layer.
#![no_std]

use core::slice::{from_raw_parts, from_raw_parts_mut};

#[panic_handler]
fn panic(_: &core::panic::PanicInfo) -> ! {
    core::arch::wasm32::unreachable()
}

fn alpha(pixel: u32) -> u8 {
    (pixel >> 24) as u8
}

fn coverage(pixel: u32) -> f64 {
    f64::from(alpha(pixel)) / 255.0
}

fn linear_rgb(pixel: u32, shift: u32, transfer: &[f32; 256]) -> f64 {
    f64::from(transfer[((pixel >> shift) as u8) as usize])
}

fn clamped_byte(value: f64) -> u8 {
    let integer = value as u8;
    let fraction = value - f64::from(integer);
    let round_up = fraction > 0.5 || (fraction == 0.5 && integer % 2 != 0);
    integer.saturating_add(round_up as u8)
}

fn encode(value: f64, transfer: &[u8; 65536]) -> u8 {
    let scaled = value * 65535.0;
    let index = scaled as usize;
    // JavaScript's Math.round chooses the larger integer on a tie.
    let rounded = index + ((scaled - index as f64) >= 0.5) as usize;
    transfer[rounded.min(65535)]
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
