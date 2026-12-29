//! Transparency-weighted histogram heights for the drawing curve and levels panels.

use crate::transfer::linear_luminance64;
use std::io::{self, Write};

// Only Levels requests the eight bytes of input endpoints. Keep the old
// curves packet byte-for-byte, including its luminance and smoothing.
pub(crate) struct Histogram {
    counts: [[f32; 256]; 4],
    levels: bool,
}

impl Histogram {
    pub(crate) fn new(levels: bool) -> Self {
        Self {
            counts: [[0.0; 256]; 4],
            levels,
        }
    }

    pub(crate) fn extend(&mut self, pixels: &[[u8; 4]]) {
        for &[r, g, b, alpha] in pixels {
            if alpha == 0 {
                continue;
            }
            let weight = f64::from(alpha) / 255.0;
            // Preserve the browser's Float32 rounding after each addition.
            let add = |bin: &mut f32| *bin = (f64::from(*bin) + weight) as f32;
            if !self.levels {
                let luma = linear_luminance64([r, g, b].map(f64::from)).round() as usize;
                add(&mut self.counts[0][luma]);
            }
            add(&mut self.counts[1][r as usize]);
            add(&mut self.counts[2][g as usize]);
            add(&mut self.counts[3][b as usize]);
        }
    }
    pub(crate) fn write(self, mut output: impl Write) -> io::Result<()> {
        let Self { mut counts, levels } = self;
        if levels {
            // RGB levels apply the same function to all three channels. Use a
            // pooled histogram rather than luma so saturated colors keep their
            // channel endpoints. The display curve never feeds the percentiles.
            counts[0] = std::array::from_fn(|i| counts[1][i] + counts[2][i] + counts[3][i]);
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
        if levels {
            for bins in &counts {
                output.write_all(&auto_inputs(bins))?;
            }
        }
        Ok(())
    }
}

// Ignore the outer 0.1% of opacity at each end. Never stretch a flat
// channel, a transparent image or a one-code quantization step.
fn auto_inputs(bins: &[f32; 256]) -> [u8; 2] {
    let tail = bins.iter().copied().map(f64::from).sum::<f64>() * 0.001;
    let end = |reverse: bool| {
        let mut sum = 0.0;
        (0..=255u8)
            .map(|i| if reverse { 255 - i } else { i })
            .find(|&i| {
                sum += f64::from(bins[usize::from(i)]);
                sum > tail
            })
            .unwrap_or(0)
    };
    let bounds = [end(false), end(true)];
    if bounds[1].saturating_sub(bounds[0]) < 2 {
        [0, 0]
    } else {
        bounds
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn auto_levels_use_unsmoothed_alpha_weighted_channels_and_preserve_curve_packet() {
        let mut pixels = vec![[40, 50, 60, 255]; 100];
        pixels.extend([[150, 50, 61, 255], [1, 0, 0, 1], [250, 255, 255, 0]]);
        let mut curve = Vec::new();
        let mut levels = Vec::new();
        for (is_levels, result) in [(false, &mut curve), (true, &mut levels)] {
            let mut whole = Histogram::new(is_levels);
            whole.extend(&pixels);
            whole.write(&mut *result).unwrap();
            let mut streamed = Histogram::new(is_levels);
            for band in pixels.chunks(7) {
                streamed.extend(band);
            }
            let mut packet = Vec::new();
            streamed.write(&mut packet).unwrap();
            assert_eq!(packet, *result);
        }
        assert_eq!(curve.len(), 4 * 256 * 8);
        assert_eq!(&curve[256 * 8..], &levels[256 * 8..curve.len()]);
        assert_eq!(&levels[curve.len()..], &[40, 150, 40, 150, 0, 0, 0, 0]);
        assert_eq!(auto_inputs(&[0.; 256]), [0, 0]);
    }
}
