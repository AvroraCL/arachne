//! Transparency-weighted histogram heights for the drawing curve panel.

use crate::transfer::linear_luminance64;
use std::io::{self, Write};

pub(crate) fn write_histogram(pixels: &[[u8; 4]], mut output: impl Write) -> io::Result<()> {
    let mut counts = [[0.0f32; 256]; 4];
    for &[r, g, b, alpha] in pixels {
        if alpha == 0 {
            continue;
        }
        let weight = f64::from(alpha) / 255.0;
        let luma = linear_luminance64([r, g, b].map(f64::from)).round() as usize;
        for (component, bin) in counts
            .iter_mut()
            .zip([luma, r as usize, g as usize, b as usize])
        {
            // Preserve the browser's Float32 bin rounding after each addition.
            component[bin] = (f64::from(component[bin]) + weight) as f32;
        }
    }
    for bins in counts {
        let heights: [f64; 256] = std::array::from_fn(|index| {
            let left = index
                .checked_sub(1)
                .map_or(0.0, |left| f64::from(bins[left]));
            let right = bins.get(index + 1).copied().unwrap_or(0.0);
            left + 2.0 * f64::from(bins[index]) + f64::from(right)
        });
        let peak = heights.iter().copied().fold(1.0f64, f64::max);
        let packet = heights.map(|count| (255.0 - 238.0 * (count / peak).sqrt()).to_le_bytes());
        output.write_all(packet.as_flattened())?;
    }
    Ok(())
}
