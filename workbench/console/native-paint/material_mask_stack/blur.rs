//! Consecutive UV rows can stay in atlas order. A NaN marks a gap, so each
//! connected run keeps its own boundary divisor and running sum.
use super::{combine, produce, spatial, Blend, Coverage, MaskPlan, Op};

// All components use the same UV chart and divisor. Sliding one vector at
// a time keeps the original f64 summation order for every component.
fn line<const N: usize>(src: &[[f32; N]], dst: &mut [[f32; N]], radius: usize) {
    let mut end = 0;
    while end < src.len() {
        if src[end][0].is_nan() {
            dst[end] = [f32::NAN; N];
            end += 1;
            continue;
        }
        let first = end;
        let mut nonzero = false;
        while end < src.len() && !src[end][0].is_nan() {
            nonzero |= src[end] != [0.; N];
            end += 1;
        }
        if !nonzero {
            dst[first..end].fill([0.; N]);
            continue;
        }
        let mut sum = [0f64; N];
        let mut left = first;
        let mut right = first;
        let mut nonzero_end = first;
        for (i, out) in dst.iter_mut().enumerate().take(end).skip(first) {
            // Keep the reference order: subtract the departing sample before
            // adding the next one. A difference of prefix sums can round differently.
            if left + radius < i {
                for (v, x) in sum.iter_mut().zip(src[left]) {
                    *v -= f64::from(x);
                }
                left += 1;
            }
            while right < end && right <= i + radius {
                if src[right] != [0.; N] {
                    nonzero_end = right + 1;
                }
                for (v, x) in sum.iter_mut().zip(src[right]) {
                    *v += f64::from(x);
                }
                right += 1;
            }
            // An empty window must be exactly zero: even a positive roundoff
            // residual would mark the entire tail of a UV run as painted.
            if left >= nonzero_end {
                sum = [0.; N];
            } else if N == 1 && sum[0] <= 0. {
                // A tiny live contribution may disappear when a much
                // larger value leaves. Rebase only for cancellation.
                sum[0] = src[left..right].iter().map(|v| f64::from(v[0])).sum();
            }
            *out = sum.map(|v| (v / (right - left) as f64) as f32);
        }
    }
}

pub(super) fn plane(values: &mut [f32], width: usize, r: usize) {
    blur_grid(values.as_chunks_mut::<1>().0, width, r);
}

fn blur_grid<const N: usize>(values: &mut [[f32; N]], width: usize, r: usize) {
    let height = values.len() / width;
    const BLOCK: usize = 16;
    let mut active = vec![false; width.div_ceil(BLOCK)];
    let mut scratch = vec![[0.; N]; height.max(width)];
    for row in values.chunks_exact_mut(width) {
        line(row, &mut scratch[..width], r);
        row.copy_from_slice(&scratch[..width]);
        // A vertical pass cannot spread data between columns.
        for (flag, cells) in active.iter_mut().zip(row.chunks(BLOCK)) {
            if !*flag {
                *flag = cells.iter().any(|v| !v[0].is_nan() && *v != [0.; N]);
            }
        }
    }
    // Gather adjacent columns together to avoid a page-stride scan per column.
    let mut strip = vec![[0.; N]; height * BLOCK];
    for x in (0..width).step_by(BLOCK) {
        if !active[x / BLOCK] {
            continue;
        }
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
    fn gpu_effects(&self, side: usize) -> Vec<crate::gpu::Effect> {
        self.effects
            .iter()
            .map(|e| crate::gpu::Effect {
                radius: spatial::radius(&e.op, side),
                opacity: e.opacity as f32,
                mode: e.blend as u8,
            })
            .collect()
    }

    pub(crate) fn row_blurs(&self) -> bool {
        self.active() && self.effects.iter().all(|e| matches!(e.op, Op::Blur { .. }))
    }

    pub(crate) fn blur_rows<T: Coverage>(&self, values: &mut [T], allowed: &[u8], side: usize) {
        debug_assert_eq!(values.len(), allowed.len());
        // The caller has already included the entire filter halo. Every
        // supported blend of zero with zero leaves an empty band empty.
        if values.iter().all(|&v| v.into() == 0.) {
            return;
        }
        self.blur_mask_backend(
            values,
            allowed,
            side,
            crate::gpu::prefer(values.len(), 1, self.effects.len()),
        );
    }

    fn blur_mask_backend<T: Coverage>(
        &self,
        values: &mut [T],
        allowed: &[u8],
        side: usize,
        gpu: bool,
    ) -> bool {
        let mut grid = Vec::with_capacity(values.len());
        // A replace pass already stores the f32 plane even for wide masks.
        // Partial wide blends still use the original f64 blend and opacity.
        let batch = !T::WIDE
            || self
                .effects
                .iter()
                .all(|e| matches!(e.blend, Blend::Replace) && e.opacity == 1.);
        if gpu && batch {
            grid.extend(values.iter().zip(allowed).map(|(&v, &a)| {
                if a == 0 {
                    f32::NAN
                } else {
                    v.into() as f32
                }
            }));
            if crate::gpu::compose(&mut grid, side, 1, &self.gpu_effects(side)) {
                for ((v, &a), x) in values.iter_mut().zip(allowed).zip(grid) {
                    *v = T::base(if a == 0 { 0. } else { x });
                }
                return true;
            }
        }
        for effect in &self.effects {
            grid.clear();
            grid.extend(values.iter().zip(allowed).map(|(&v, &a)| {
                if a == 0 {
                    f32::NAN
                } else {
                    v.into() as f32
                }
            }));
            let radius = spatial::radius(&effect.op, side);
            if !gpu
                || batch
                || !crate::gpu::prefer(grid.len(), 1, 1)
                || !crate::gpu::compose(
                    &mut grid,
                    side,
                    1,
                    &[crate::gpu::Effect {
                        radius,
                        opacity: 1.,
                        mode: 0,
                    }],
                )
            {
                plane(&mut grid, side, radius);
            }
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
        false
    }
}

impl MaskPlan {
    pub(crate) fn blur_rgba_rows(&self, pixels: &mut [[f32; 4]], allowed: &[u8], side: usize) {
        self.blur_color_backend(
            pixels,
            allowed,
            side,
            crate::gpu::prefer(pixels.len(), 4, self.effects.len()),
        );
    }

    fn blur_color_backend(
        &self,
        pixels: &mut [[f32; 4]],
        allowed: &[u8],
        side: usize,
        gpu: bool,
    ) -> bool {
        let mut field = Vec::with_capacity(pixels.len());
        if gpu {
            field.extend(pixels.iter().zip(allowed).map(
                |(&p, &a)| {
                    if a == 0 {
                        [f32::NAN; 4]
                    } else {
                        p
                    }
                },
            ));
            if crate::gpu::compose(field.as_flattened_mut(), side, 4, &self.gpu_effects(side)) {
                pixels.copy_from_slice(&field);
                return true;
            }
        }
        for effect in &self.effects {
            field.clear();
            field.extend(pixels.iter().zip(allowed).map(
                |(&p, &a)| {
                    if a != 0 {
                        p
                    } else {
                        [f32::NAN; 4]
                    }
                },
            ));
            blur_grid(&mut field, side, spatial::radius(&effect.op, side));
            for (pixel, value) in pixels.iter_mut().zip(&field) {
                for (dst, &src) in pixel.iter_mut().zip(value) {
                    *dst += (src - *dst) * effect.opacity as f32;
                }
            }
            for [r, g, b, a] in pixels.iter_mut() {
                *r = r.min(*a);
                *g = g.min(*a);
                *b = b.min(*a);
            }
        }
        false
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::material_mask_stack::{evaluate_stack, Field};
    use serde_json::json;

    #[test]
    fn empty_window_has_no_phantom_coverage() {
        let src = [[1e-19], [1.], [0.], [0.], [0.], [0.]];
        let mut out = src;
        line(&src, &mut out, 1);
        assert_eq!(&out[3..], &[[0.]; 3]);
        let src = [[1.], [1e-19], [0.], [0.], [0.], [0.]];
        line(&src, &mut out, 1);
        assert!(out[2][0] > 0.);
    }

    #[test]
    fn sparse_columns_match_two_unpruned_passes_with_gaps() {
        let (w, h) = (79, 53);
        let mut input = vec![[0.; 4]; w * h];
        for i in (0..input.len()).step_by(31) {
            input[i] = [f32::NAN; 4];
        }
        input[10 * w + 17] = [0.9, 0.1, 0.6, 1.];
        input[22 * w + 76] = [0.01; 4];
        let mut reference = input.clone();
        for (src, dst) in input.chunks(w).zip(reference.chunks_mut(w)) {
            line(src, dst, 6);
        }
        for x in 0..w {
            let column: Vec<_> = (0..h).map(|y| reference[y * w + x]).collect();
            let mut result = column.clone();
            line(&column, &mut result, 6);
            for (y, p) in result.into_iter().enumerate() {
                reference[y * w + x] = p;
            }
        }
        blur_grid(&mut input, w, 6);
        for (a, b) in input.iter().zip(reference) {
            assert_eq!(a.map(f32::to_bits), b.map(f32::to_bits));
        }
    }

    #[test]
    fn dense_mask_matches_selected_rows_with_uv_gaps_and_mixed_precision() {
        let side = 43;
        let count = side * side;
        let ids: Vec<_> = (0..count as isize).collect();
        let allowed: Vec<_> = (0..count)
            .map(|i| u8::from(i % 11 != 0 && i % side != 23))
            .collect();
        for blend in ["replace", "multiply", "subtract", "add", "min", "max"] {
            let effects = json!([
                {"kind":"blur","radius":7,"opacity":0.731,"blend":blend},
                {"kind":"blur","radius":2,"opacity":1.0}
            ]);
            let plan = MaskPlan::bake(0., &effects, 3, false).unwrap();
            let mut dense: Vec<_> = (0..count).map(|i| (i % 53) as f64 / 53.).collect();
            let mut expected = dense.clone();
            assert!(evaluate_stack(
                &plan,
                None,
                &allowed,
                &ids,
                &mut expected,
                |op, values, selected, _| spatial::filter(op, values, selected, count)
                    .map(Field::Single)
            ));
            plan.blur_rows(&mut dense, &allowed, side);
            assert_eq!(dense, expected, "{blend}");
        }
    }

    #[test]
    fn dense_color_keeps_premultiplied_values_and_stops_at_chart_boundaries() {
        let side = 49;
        let count = side * side;
        let allowed: Vec<_> = (0..count)
            .map(|i| u8::from(i % side != 24 && i % 17 != 0))
            .collect();
        let ids: Vec<_> = (0..count)
            .filter(|&i| allowed[i] != 0)
            .map(|i| i as isize)
            .collect();
        let mut pixels: Vec<_> = (0..count)
            .map(|i| {
                if i % side < 24 {
                    [0.4, 0.25, 0., (i % 11) as f32 / 11.]
                } else {
                    [0.; 4]
                }
            })
            .collect();
        let mut expected: Vec<_> = ids.iter().map(|&i| pixels[i as usize]).collect();
        let effects = json!([
            {"kind":"blur","radius":11,"opacity":0.63},
            {"kind":"blur","radius":2,"opacity":1.}
        ]);
        let plan = MaskPlan::bake(0., &effects, 3, false).unwrap();
        plan.filter_rgba(&ids, count, &mut expected).unwrap();
        plan.blur_rgba_rows(&mut pixels, &allowed, side);
        for (id, pixel) in ids.into_iter().zip(expected) {
            assert_eq!(pixel, pixels[id as usize]);
        }
    }

    #[test]
    #[ignore = "requires a physical GPU"]
    fn gpu_material_compare() {
        use std::time::Instant;
        for side in [4096, 8192] {
            let n = side * 96;
            let allowed: Vec<_> = (0..n)
                .map(|i| u8::from(i % side != 128 && i % 113 != 0))
                .collect();
            for mode in ["replace", "multiply", "subtract", "add", "max", "min"] {
                let plan = MaskPlan::bake(
                    0.,
                    &json!([
                        {"kind":"blur","radius":4,"opacity":0.73,"blend":mode},
                        {"kind":"blur","radius":2,"opacity":1.}
                    ]),
                    3,
                    false,
                )
                .unwrap();
                let mut cpu: Vec<_> = (0..n).map(|i| (i % 53) as f32 / 53.).collect();
                let mut gpu = cpu.clone();
                let start = Instant::now();
                assert!(!plan.blur_mask_backend(&mut cpu, &allowed, side, false));
                let cpu_ms = start.elapsed();
                let start = Instant::now();
                assert!(plan.blur_mask_backend(&mut gpu, &allowed, side, true));
                let elapsed = start.elapsed();
                let mut error = 0f32;
                for (&a, b) in cpu.iter().zip(gpu) {
                    assert!(b.is_finite());
                    error = error.max((a - b).abs());
                }
                eprintln!("mask {side} {mode} cpu {cpu_ms:?} gpu {elapsed:?} error {error}");
                assert!(error < 0.000005);
                if mode != "replace" {
                    continue;
                }
                let mut cpu: Vec<_> = (0..n)
                    .map(|i| [0.1, 0.2, 0.3, (i % 53) as f32 / 53.])
                    .collect();
                let mut gpu = cpu.clone();
                let start = Instant::now();
                assert!(!plan.blur_color_backend(&mut cpu, &allowed, side, false));
                let cpu_ms = start.elapsed();
                let start = Instant::now();
                assert!(plan.blur_color_backend(&mut gpu, &allowed, side, true));
                let elapsed = start.elapsed();
                let mut error = 0f32;
                for ((a, b), flag) in cpu.iter().zip(gpu).zip(&allowed) {
                    for (&x, y) in a.iter().zip(b) {
                        if *flag == 0 {
                            assert!(y.is_nan());
                            continue;
                        }
                        assert!(y.is_finite());
                        error = error.max((x - y).abs());
                    }
                }
                eprintln!("color {side} cpu {cpu_ms:?} gpu {elapsed:?} error {error}");
                assert!(error < 0.000005);
            }
        }
    }
}
