//! Bounded export history. All subframes are accumulated in linear, premultiplied
//! light. Reject changing pixels before blending the previous resolved frame.
type Pixel = [u8; 4];
pub struct Exposure {
    input: Vec<Pixel>,
    sum: Vec<[f32; 4]>,
    width: usize,
    history: Vec<Pixel>,
    above: Vec<Pixel>,
    linear: [f32; 256],
    srgb: Vec<u8>,
}
impl Exposure {
    fn new(width: usize, height: usize, blur: bool, temporal: bool) -> Self {
        let count = width * height;
        let linear = std::array::from_fn(|i| {
            let v = i as f32 / 255.;
            if v <= 0.04045 {
                v / 12.92
            } else {
                ((v + 0.055) / 1.055).powf(2.4)
            }
        });
        let srgb = (0..=4096)
            .map(|i| {
                let v = i as f32 / 4096.;
                let x = if v <= 0.0031308 {
                    12.92 * v
                } else {
                    1.055 * v.powf(1. / 2.4) - 0.055
                };
                (x * 255.).round() as u8
            })
            .collect();
        Self {
            input: vec![[0; 4]; count],
            sum: vec![[0.; 4]; if blur { count } else { 0 }],
            width,
            above: vec![[0; 4]; if temporal { width } else { 0 }],
            history: vec![[0; 4]; if temporal { count } else { 0 }],
            linear,
            srgb,
        }
    }
    fn add(&mut self, weight: f32) {
        for (p, s) in self.input.iter().zip(&mut self.sum) {
            let a = weight * p[3] as f32;
            for j in 0..3 {
                s[j] += self.linear[p[j] as usize] * a;
            }
            s[3] += a;
        }
    }
    fn filter(&mut self, strength: f32, reset: bool) {
        for (p, s) in self.input.iter_mut().zip(&mut self.sum) {
            let k = 4096. / s[3].max(1e-8);
            for j in 0..3 {
                p[j] = self.srgb[((s[j] * k).round() as usize).min(4096)];
            }
            p[3] = s[3].round() as u8;
            *s = [0.; 4];
        }
        if !self.history.is_empty() && !reset && strength > 0.
            && !same_pixels(&self.input, &self.history)
        {
            resolve(&mut self.input, &self.history, &mut self.above, self.width, strength);
        }
    }

    // Keep the old in-place ABI for clients that always read exposure_pixels.
    fn finish(&mut self, strength: f32, reset: bool) {
        self.filter(strength, reset);
        if !self.history.is_empty() {
            self.history.copy_from_slice(&self.input);
        }
    }

    fn present(&mut self, strength: f32, reset: bool) -> &[Pixel] {
        self.filter(strength, reset);
        if self.history.is_empty() {
            return &self.input;
        }
        std::mem::swap(&mut self.input, &mut self.history);
        &self.history
    }
}

// Compare two pixels per load. On scalar WASM the generic slice comparison
// otherwise walks a complete still frame byte by byte.
fn same_pixels(a: &[Pixel], b: &[Pixel]) -> bool {
    debug_assert_eq!(a.len(), b.len());
    let (a, tail_a) = a.as_flattened().as_chunks::<8>();
    let (b, tail_b) = b.as_flattened().as_chunks::<8>();
    tail_a == tail_b && a.iter().zip(b).all(|(x, y)| u64::from_ne_bytes(*x) == u64::from_ne_bytes(*y))
}

// Match small regions against the previous resolved image. Use a sparse
// diamond search, then verify every pixel independently before reusing it.
// Keep history immutable until the entire output has been resolved.
const BLOCK: usize = 16;

fn displacement(now: &[Pixel], prev: &[Pixel], width: usize, x: usize, y: usize) -> isize {
    let height = now.len() / width;
    if x + BLOCK > width || y + BLOCK > height {
        return 0;
    }
    let score = |dx: isize, dy: isize| {
        let left = x.wrapping_add_signed(dx);
        let top = y.wrapping_add_signed(dy);
        if left > width - BLOCK || top > height - BLOCK {
            return u32::MAX;
        }
        let mut cost = 0u32;
        for j in (2..BLOCK).step_by(4) {
            for i in (2..BLOCK).step_by(4) {
                let a = now[(y + j) * width + x + i];
                let b = prev[(top + j) * width + left + i];
                cost += u32::from(a[1].abs_diff(b[1])) * 2
                    + u32::from(a[0].abs_diff(b[0]))
                    + u32::from(a[2].abs_diff(b[2]));
            }
        }
        cost + 2 * (dx.unsigned_abs() + dy.unsigned_abs()) as u32
    };
    let mut best = score(0, 0);
    if best <= 64 {
        return 0;
    }
    let (mut dx, mut dy) = (0, 0);
    for step in [8, 4, 2, 1] {
        let (u, v) = (dx, dy);
        for (i, j) in [(u - step, v), (u + step, v), (u, v - step), (u, v + step)] {
            let cost = score(i, j);
            if cost < best {
                best = cost;
                dx = i;
                dy = j;
            }
        }
    }
    dy * width as isize + dx
}

fn resolve(now: &mut [Pixel], prev: &[Pixel], above: &mut [Pixel], width: usize, strength: f32) {
    let height = now.len() / width;
    let weights: [f32; 32] =
        std::array::from_fn(|d| strength.clamp(0., 0.85) * (1. - (d as f32 / 32.).powi(2)).powi(2));
    for y in (0..height).step_by(BLOCK) {
        // Displacement only reads the unprocessed block. Save the original
        // cross neighbors as we go, including the left edge of each block.
        let mut left = [[0; 4]; BLOCK];
        for x in (0..width).step_by(BLOCK) {
            let shift = displacement(now, prev, width, x, y);
            for row in y..(y + BLOCK).min(height) {
                let end = (x + BLOCK).min(width);
                let range = row * width + x..row * width + end;
                if shift == 0 && same_pixels(&now[range.clone()], &prev[range.clone()]) {
                    above[x..end].copy_from_slice(&now[range]);
                    left[row - y] = above[end - 1];
                    continue;
                }
                let mut last = left[row - y];
                for col in x..end {
                    let i = row * width + col;
                    let mut p = now[i];
                    let l = if col == 0 { p } else { last };
                    let t = if row == 0 { p } else { above[col] };
                    last = p;
                    above[col] = p;
                    let h = prev[i.wrapping_add_signed(shift)];
                    if p[3] != 0 && p[3] == h[3] && p != h {
                        let d = p[0]
                            .abs_diff(h[0])
                            .max(p[1].abs_diff(h[1]))
                            .max(p[2].abs_diff(h[2]));
                        if let Some(&weight) = weights.get(d as usize) {
                            // Clip to a cross in the current frame. The small margin
                            // permits noise suppression even on a flat surface.
                            let r = now[if col + 1 == width { i } else { i + 1 }];
                            let b = now[if row + 1 == height { i } else { i + width }];
                            for c in 0..3 {
                                let lo = p[c]
                                    .min(l[c])
                                    .min(r[c])
                                    .min(t[c])
                                    .min(b[c])
                                    .saturating_sub(4);
                                let hi = p[c]
                                    .max(l[c])
                                    .max(r[c])
                                    .max(t[c])
                                    .max(b[c])
                                    .saturating_add(4);
                                let sample = h[c].clamp(lo, hi);
                                p[c] = (p[c] as f32 + weight * (sample as f32 - p[c] as f32))
                                    .round() as u8;
                            }
                        }
                    }
                    now[i] = p;
                }
                left[row - y] = last;
            }
        }
    }
}

#[cfg(target_arch = "wasm32")]
mod wasm {
    use super::Exposure;
    #[no_mangle]
    pub extern "C" fn exposure_new_2d(
        width: usize,
        height: usize,
        blur: bool,
        temporal: bool,
    ) -> *mut Exposure {
        if !(1..=8_388_608).contains(&width.saturating_mul(height)) {
            return std::ptr::null_mut();
        }
        Box::into_raw(Box::new(Exposure::new(width, height, blur, temporal)))
    }
    #[no_mangle]
    pub extern "C" fn exposure_pixels(state: &mut Exposure) -> *mut u8 {
        state.input.as_mut_ptr().cast()
    }
    #[no_mangle]
    pub extern "C" fn exposure_add(state: &mut Exposure, w: f32) {
        state.add(w);
    }
    #[no_mangle]
    pub extern "C" fn exposure_finish(state: &mut Exposure, t: f32, reset: bool) {
        state.finish(t, reset);
    }
    #[no_mangle]
    pub extern "C" fn exposure_resolve(state: &mut Exposure, t: f32, reset: bool) -> *const u8 {
        state.present(t, reset).as_ptr().cast()
    }
    /// # Safety
    /// Only pass a live handle allocated by exposure_new_2d, exactly once.
    #[no_mangle]
    pub unsafe extern "C" fn exposure_free(state: *mut Exposure) {
        drop(unsafe { Box::from_raw(state) });
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn temporal_cross_uses_original_pixels_across_blocks_and_keeps_odd_tail() {
        let mut e = Exposure::new(33, 33, false, true);
        e.input.fill([100, 100, 100, 255]);
        e.present(0.85, true);
        e.input.fill([80, 80, 80, 255]);
        for i in [15 * 33 + 16, 16 * 33 + 15] {
            e.input[i] = [88, 88, 88, 255];
        }
        let result = e.present(0.85, false);
        assert_eq!(result[15 * 33 + 16][0], 91);
        assert_eq!(result[16 * 33 + 15][0], 91);
        assert_eq!(result[16 * 33 + 16][0], 84);
        e.input.copy_from_slice(&e.history);
        e.input.last_mut().unwrap()[0] += 3;
        assert!(!same_pixels(&e.input, &e.history));
        let result = e.present(0.85, false);
        assert_eq!(result.last().unwrap()[0], 81);
    }

    #[test]
    fn follow_a_moving_patch_without_carrying_a_disappearing_edge() {
        let mut e = Exposure::new(48, 17, false, true);
        e.input.fill([10, 10, 10, 255]);
        for row in e.input.chunks_exact_mut(48) {
            row[8..24].fill([100, 100, 100, 255]);
        }
        e.finish(0.65, true);
        e.input.fill([10, 10, 10, 255]);
        for row in e.input.chunks_exact_mut(48) {
            row[16..32].fill([107, 107, 107, 255]);
        }
        e.finish(0.65, false);
        assert!(e.input[29][0] < 107);
        assert_eq!(e.input[13][0], 10);
        assert_eq!(e.input[32][0], 10);
        assert_eq!(e.input[48 * 16 + 29][0], 107);
    }

    #[test]
    fn linear_blur_preserves_coverage() {
        let mut e = Exposure::new(2, 1, true, false);
        e.input = [[0, 0, 0, 255], [0, 0, 255, 0]].to_vec();
        e.add(0.5);
        e.input = [[255; 4], [255, 0, 0, 255]].to_vec();
        e.add(0.5);
        e.finish(0., true);
        assert_eq!(e.input, [[188, 188, 188, 255], [255, 0, 0, 128]]);
    }
    #[test]
    fn reject_moving_edges_and_cuts() {
        let mut e = Exposure::new(3, 1, false, true);
        e.input.fill([100; 4]);
        e.finish(0.6, true);
        e.input = [
            [108, 108, 108, 100],
            [200, 200, 200, 100],
            [108, 108, 108, 90],
        ]
        .to_vec();
        e.finish(0.6, false);
        assert!(e.input[0][0] < 108);
        assert_eq!(e.input[1][0], 200);
        assert_eq!(e.input[2][0], 108);
        e.input.fill([110, 110, 110, 100]);
        e.finish(0.6, true);
        assert_eq!(e.input[0][0], 110);
    }
}
