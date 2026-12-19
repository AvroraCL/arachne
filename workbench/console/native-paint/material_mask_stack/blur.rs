//! Consecutive UV rows can stay in atlas order. A NaN marks a gap, so each
//! connected run keeps its own boundary divisor and running sum.
use super::{combine, produce, spatial, Blend, Coverage, MaskPlan, Op};

fn line(src: &[f32], dst: &mut [f32], radius: usize) {
    let mut end = 0;
    while end < src.len() {
        if src[end].is_nan() {
            dst[end] = f32::NAN;
            end += 1;
            continue;
        }
        let first = end;
        let mut nonzero = false;
        while end < src.len() && !src[end].is_nan() {
            nonzero |= src[end] != 0.;
            end += 1;
        }
        if !nonzero {
            dst[first..end].fill(0.);
            continue;
        }
        let mut sum = 0f64;
        let mut left = first;
        let mut right = first;
        for (i, out) in dst.iter_mut().enumerate().take(end).skip(first) {
            // Keep the reference order: subtract the departing sample before
            // adding the next one. A difference of prefix sums can round differently.
            if left + radius < i {
                sum -= f64::from(src[left]);
                left += 1;
            }
            while right < end && right <= i + radius {
                sum += f64::from(src[right]);
                right += 1;
            }
            *out = (sum / (right - left) as f64) as f32;
        }
    }
}

pub(super) fn plane(values: &mut [f32], width: usize, r: usize) {
    let height = values.len() / width;
    let mut scratch = vec![0.; height.max(width)];
    for row in values.chunks_exact_mut(width) {
        line(row, &mut scratch[..width], r);
        row.copy_from_slice(&scratch[..width]);
    }
    // Gather adjacent columns together to avoid a page-stride scan per column.
    const BLOCK: usize = 16;
    let mut strip = vec![0.; height * BLOCK];
    for x in (0..width).step_by(BLOCK) {
        let n = BLOCK.min(width - x);
        for (y, row) in values.chunks_exact(width).enumerate() {
            for (j, &v) in row[x..x + n].iter().enumerate() {
                strip[j * height + y] = v;
            }
        }
        for column in strip[..n * height].chunks_exact_mut(height) {
            line(column, &mut scratch[..height], r);
            column.copy_from_slice(&scratch[..height]);
        }
        for (y, row) in values.chunks_exact_mut(width).enumerate() {
            for (j, v) in row[x..x + n].iter_mut().enumerate() {
                *v = strip[j * height + y];
            }
        }
    }
}

impl MaskPlan {
    pub(crate) fn row_blurs(&self) -> bool {
        self.active() && self.effects.iter().all(|e| matches!(e.op, Op::Blur { .. }))
    }

    pub(crate) fn blur_rows<T: Coverage>(&self, values: &mut [T], allowed: &[u8], side: usize) {
        debug_assert_eq!(values.len(), allowed.len());
        let mut grid = Vec::with_capacity(values.len());
        for effect in &self.effects {
            grid.clear();
            grid.extend(values.iter().zip(allowed).map(|(&v, &a)| {
                if a == 0 {
                    f32::NAN
                } else {
                    v.into() as f32
                }
            }));
            plane(&mut grid, side, spatial::radius(&effect.op, side));
            if matches!(effect.blend, Blend::Replace) && effect.opacity == 1. {
                for (dst, &v) in values.iter_mut().zip(&grid) {
                    *dst = T::base(v);
                }
            } else {
                let previous = T::samples(values, false);
                let blurred = f32::samples(&grid, false);
                // Preserve the original mixed f32/f64 products for partial blends.
                let next = produce(values.len(), |out: *mut std::mem::MaybeUninit<T>| unsafe {
                    combine::<false>(
                        &previous,
                        Some(&blurred),
                        values.len(),
                        effect.opacity,
                        false,
                        effect.blend as u8,
                        out.cast(),
                    )
                })
                .expect("validated mask blend");
                values.copy_from_slice(&next);
            }
        }
        for (v, &a) in values.iter_mut().zip(allowed) {
            if a == 0 {
                *v = T::base(0.);
            }
        }
    }
}
