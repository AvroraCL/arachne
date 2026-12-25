//! Orthographic placement analysis shared by the interactive tool and batch probes.
//! Distances use the projected model scale (metres), never texture resolution.
use super::{Scene, HEIGHT, HIDDEN, HIT, MISS, PROTECTED, SHARED, SIDE};
const BLOCKED: u8 = 1;
const RIM: u8 = 2;
const STEP: u8 = 4;
const FOLD: u8 = 8;
const SEAM: u8 = 16;
const KEEP: u8 = 32;
const REUSED: u8 = 64;
const MARGIN: u8 = 128;
const CLEARANCE_M: f32 = 0.012;
pub(super) const STEP_M: f32 = 0.005;

fn discontinuity(a: [f32; 3], b: [f32; 3], axis: usize, pitch: f32, dz: f32) -> u8 {
    // Distance from each tangent plane cancels the regular slope of angled armour.
    let residual = |n: [f32; 3]| (pitch * n[axis] + dz * n[2]).abs();
    let mut flags = 0;
    if residual(a).max(residual(b)) > STEP_M {
        flags |= STEP
    }
    if (a[0] * b[0] + a[1] * b[1] + a[2] * b[2]).abs() < 0.95105654 {
        flags |= FOLD
    } // cos 18°
    flags
}

// Two separable passes. Keep original causes at their source, not at nearby pixels.
fn expand(bits: &mut [u8], radius: usize) {
    for (stride, lines, len) in [(1, HEIGHT, SIDE), (SIDE, SIDE, HEIGHT)] {
        for line in 0..lines {
            let start = if stride == 1 { line * SIDE } else { line };
            let mut last = None;
            for x in 0..len {
                let i = start + x * stride;
                if bits[i] != 0 {
                    let lower = last.map_or(0, |v| v + 1).max(x.saturating_sub(radius));
                    for k in lower..x {
                        bits[start + k * stride] = MARGIN
                    }
                    last = Some(x);
                } else if last.is_some_and(|v| x - v <= radius) {
                    bits[i] = MARGIN
                }
            }
        }
    }
}

// Largest axis-aligned clear rectangle, linear in the number of preview pixels.
// Coordinates stay in the current frame so its centre can seed Chart::build.
fn rectangle(bits: &[u8]) -> [u32; 4] {
    let mut best = [0; 4];
    let mut area = 0;
    let mut heights = [0usize; SIDE + 1];
    let mut stack = Vec::<(usize, usize)>::with_capacity(SIDE);
    for (y, row) in bits.chunks_exact(SIDE).enumerate() {
        stack.clear();
        for (x, h) in heights.iter_mut().enumerate() {
            *h = if x < SIDE && row[x] == 0 { *h + 1 } else { 0 };
            let mut left = x;
            while stack.last().is_some_and(|&(_, v)| v > *h) {
                let (start, height) = stack.pop().unwrap();
                left = start;
                if (x - start) * height > area {
                    area = (x - start) * height;
                    best = [start, y + 1 - height, x - start, height]
                }
            }
            if *h > 0 && stack.last().is_none_or(|&(_, v)| v < *h) {
                stack.push((left, *h))
            }
        }
    }
    best.map(|v| v as u32)
}

impl Scene {
    pub(super) fn clearance(&mut self, scale: f32, min_density: f32) {
        let w = self.size[0] as u32;
        let pitch = scale.recip();
        let bits = &mut self.risk;
        bits.clear();
        bits.resize(SIDE * HEIGHT, 0);
        for i in 0..bits.len() {
            let id = self.ids[i];
            if id == 0 {
                bits[i] = RIM;
                continue;
            }
            let t = self.coords[i];
            let Some(&mask) = self.mask.get(t as usize) else {
                bits[i] = SEAM;
                continue;
            };
            if mask & (HIT | MISS) == 0 {
                bits[i] |= SEAM
            }
            if self.behind[i] != 0 || mask & HIDDEN != 0 {
                bits[i] |= BLOCKED
            }
            if mask & PROTECTED != 0 {
                bits[i] |= KEEP
            }
            if mask & SHARED != 0 {
                bits[i] |= REUSED
            }
            if self.density[i] < min_density && bits[i] == 0 {
                bits[i] = MARGIN;
            }
            for (axis, step) in [(0, 1), (1, SIDE)] {
                if i < step || step == 1 && i % SIDE == 0 {
                    continue;
                }
                let j = i - step;
                if self.ids[j] == 0 {
                    continue;
                }
                let s = self.coords[j];
                let mut reason = discontinuity(
                    self.normals[j],
                    self.normals[i],
                    axis,
                    pitch,
                    self.surface[i] - self.surface[j],
                );
                if self.ids[j] != id {
                    reason |= RIM
                }
                if (t % w).abs_diff(s % w) > 32 || (t / w).abs_diff(s / w) > 32 {
                    reason |= SEAM
                }
                bits[i] |= reason;
                bits[j] |= reason;
            }
        }
        // Border of a cropped preview is not necessarily a part boundary.
        let radius = (CLEARANCE_M * scale).ceil().clamp(1., SIDE as f32) as usize;
        expand(bits, radius);
        self.safe_rect = rectangle(bits);
        self.view_scale = scale;
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn tilt_is_not_a_step() {
        let n = [0.6, 0., 0.8];
        assert_eq!(discontinuity(n, n, 0, 0.02, -0.015), 0);
        assert_eq!(discontinuity(n, n, 0, 0.02, -0.005), STEP);
        assert_eq!(discontinuity(n, [0., 0., 1.], 0, 0.001, 0.), FOLD);
    }
    #[test]
    fn margin_does_not_grow_itself_or_wrap_rows() {
        let mut b = vec![0; SIDE * HEIGHT];
        b[SIDE * 20] = STEP;
        b[SIDE * 20 + 10] = FOLD;
        expand(&mut b, 3);
        assert_eq!(b[SIDE * 23 + 3], MARGIN);
        assert_eq!(b[SIDE * 20 + 4], 0);
        assert_eq!(b[SIDE * 20 + 6], 0);
        assert_eq!(b[SIDE * 20 - 1], 0);
        assert_eq!(b[SIDE * 20 + 10], FOLD);
    }
    #[test]
    fn panel_never_spans_a_latch() {
        let mut b = vec![RIM; SIDE * HEIGHT];
        assert_eq!(rectangle(&b), [0; 4]);
        for y in 10..60 {
            b[y * SIDE + 60..y * SIDE + 160].fill(0);
            b[y * SIDE + 90] = BLOCKED;
        }
        assert_eq!(rectangle(&b), [91, 10, 69, 50]);
    }
}
