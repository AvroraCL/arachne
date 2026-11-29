//! Separable 8-bit BOX resampling with the coverage rounding used by Pillow.

use std::ops::Range;

const WEIGHT_BITS: u32 = 22;

fn byte_average(sum: u32, weight: u32) -> u8 {
    ((sum * weight + (1 << (WEIGHT_BITS - 1))) >> WEIGHT_BITS).min(255) as u8
}

pub(crate) struct BoxFilter {
    axis: Vec<(Range<usize>, u32)>,
}

impl BoxFilter {
    pub(crate) fn new(source: usize, output: usize) -> Self {
        let scale = source as f64 / output as f64;
        let inverse_width = 1.0 / scale.max(1.0);
        let radius = 0.5 * scale.max(1.0);
        let axis = (0..output)
            .map(|i| {
                let center = (i as f64 + 0.5) * scale;
                let mut start = (center - radius + 0.5) as usize;
                let mut end = ((center + radius + 0.5) as usize).min(source);
                let inside = |index: usize| {
                    let distance = (index as f64 - center + 0.5) * inverse_width;
                    distance > -0.5 && distance <= 0.5
                };
                while start < end && !inside(start) {
                    start += 1;
                }
                while start < end && !inside(end - 1) {
                    end -= 1;
                }
                let weight = if start == end {
                    0
                } else {
                    ((1 << WEIGHT_BITS) as f64 / (end - start) as f64 + 0.5) as u32
                };
                (start..end, weight)
            })
            .collect();
        Self { axis }
    }

    pub(crate) fn horizontal(&self, source: &[u8], row: &mut [u8]) {
        for (value, (range, weight)) in row.iter_mut().zip(&self.axis) {
            let sum = source[range.clone()].iter().map(|&v| u32::from(v)).sum();
            *value = byte_average(sum, *weight);
        }
    }

    /// Read the horizontally reduced rows in order. Neighboring BOX
    /// intervals can share a boundary row, which is retained after rounding.
    pub(crate) fn resize<E>(
        &self,
        output: &mut [u8],
        mut read: impl FnMut(usize, &mut [u8]) -> Result<(), E>,
    ) -> Result<(), E> {
        let side = self.axis.len();
        let mut horizontal = vec![0; side];
        let mut sums = vec![0_u32; side];
        let mut cached_y = None;
        for (row, (range, weight)) in output.chunks_exact_mut(side).zip(&self.axis) {
            sums.fill(0);
            for y in range.clone() {
                if cached_y != Some(y) {
                    read(y, &mut horizontal)?;
                    cached_y = Some(y);
                }
                for (sum, &value) in sums.iter_mut().zip(&horizontal) {
                    *sum += u32::from(value);
                }
            }
            for (value, &sum) in row.iter_mut().zip(&sums) {
                *value = byte_average(sum, *weight);
            }
        }
        Ok(())
    }

    pub(crate) fn resize_pixels(&self, pixels: &[u8], size: usize, output: &mut [u8]) {
        let result = self.resize(output, |y, row| {
            self.horizontal(&pixels[y * size..(y + 1) * size], row);
            Ok::<_, std::convert::Infallible>(())
        });
        let Ok(()) = result;
    }
}
