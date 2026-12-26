//! Orthographic placement analysis shared by the interactive tool and batch probes.
//! Distances use the projected model scale (metres), never texture resolution.
use super::{raster, Scene, HEIGHT, HIDDEN, HIT, MISS, PROTECTED, SHARED, SIDE, STATE};
const BLOCKED: u8 = 1;
const RIM: u8 = 2;
const STEP: u8 = 4;
const FOLD: u8 = 8;
const SEAM: u8 = 16;
const KEEP: u8 = 32;
const REUSED: u8 = 64;
const MARGIN: u8 = 128;
pub(super) const CLEARANCE_M: f32 = 0.012;
pub(super) const STEP_M: f32 = 0.005;

pub(super) fn discontinuity(a: [f32; 3], b: [f32; 3], axis: usize, pitch: f32, dz: f32) -> u8 {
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
pub(super) fn expand(bits: &mut [u8], radius: usize, width: usize) {
    let height = bits.len() / width;
    for (stride, lines, len) in [(1, height, width), (width, width, height)] {
        for line in 0..lines {
            let start = if stride == 1 { line * width } else { line };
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
fn rectangle(bits: &[u8], aspect: Option<f32>) -> [u32; 4] {
    clear_rect(bits, aspect, SIDE)
}

pub(super) fn clear_rect(bits: &[u8], aspect: Option<f32>, stride: usize) -> [u32; 4] {
    let mut best = [0; 4];
    let mut score = (0., 0);
    let mut heights = vec![0usize; stride + 1];
    let mut stack = Vec::<(usize, usize)>::with_capacity(stride);
    for (y, row) in bits.chunks_exact(stride).enumerate() {
        stack.clear();
        for (x, h) in heights.iter_mut().enumerate() {
            *h = if x < stride && row[x] == 0 { *h + 1 } else { 0 };
            let mut left = x;
            while stack.last().is_some_and(|&(_, v)| v > *h) {
                let (start, height) = stack.pop().unwrap();
                left = start;
                let width = x - start;
                // Rank by the height of the inscribed subject at its current
                // angle. Retain the full clear area for the chart-space fit.
                let fit = aspect.map_or(0., |r| (width as f32 / r).min(height as f32));
                if (fit, width * height) > score {
                    score = (fit, width * height);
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
    pub(super) fn clearance(&mut self, scale: f32, min_density: f32, panels: &[u32]) {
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
                if self.ids[j] != id || (!panels.is_empty() && panels[j] != panels[i]) {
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
        expand(bits, radius, SIDE);
        self.safe_rect = rectangle(bits, None);
        self.view_scale = scale;
    }
}
// Three alternative landing areas, then projected sample count, risk count,
// completeness, visible ink and whether the box spans multiple objects.
#[cfg_attr(target_arch = "wasm32", no_mangle)]
pub extern "C" fn assist_subject(
    left: f32,
    top: f32,
    right: f32,
    bottom: f32,
    angle: f32,
) -> *const u32 {
    STATE.with_borrow_mut(|s| {
        let [w, h] = s.source.size.map(|v| v as f32);
        if s.risk.len() != SIDE * HEIGHT
            || w == 0.
            || h == 0.
            || ![left, top, right, bottom]
                .iter()
                .all(|v| (0.0..=1.).contains(v))
            || left >= right
            || top >= bottom
            || !(-180.0..=180.).contains(&angle)
        {
            return std::ptr::null();
        }
        let (sin, cos) = angle.to_radians().sin_cos();
        let (dx, dy) = ((right - left) * w, (bottom - top) * h);
        let aspect = (cos.abs() * dx + sin.abs() * dy) / (sin.abs() * dx + cos.abs() * dy);
        let mut free = s.risk.clone();
        let mut report = [0; 17];
        for slot in report[..12].chunks_exact_mut(4) {
            let rect = rectangle(&free, Some(aspect));
            let [x, y, rw, rh] = rect.map(|v| v as usize);
            if rw < 4 || rh < 4 {
                break;
            }
            slot.copy_from_slice(&rect);
            for row in free.chunks_exact_mut(SIDE).skip(y).take(rh) {
                row[x..x + rw].fill(MARGIN);
            }
        }
        if let Some([c, sn, tx, ty]) = s.photo_transform {
            // Invert the actual bake, including rotation and chart unfolding.
            // Reproject neighbouring safe samples onto a small source-space
            // grid. Checking only visible pixels would accept a clipped face.
            const N: usize = 24;
            let mut covered = [false; N * N];
            let mut budget = 8_000_000;
            let mut owner = 0;
            let uv = |i: usize| {
                let [x, y] = s.chart_xy[i];
                [
                    (c * x + sn * y + tx - left * w) / dx * N as f32,
                    (c * y - sn * x + ty - top * h) / dy * N as f32,
                    0.,
                    0.,
                    0.,
                ]
            };
            for (i, &id) in s.ids.iter().enumerate() {
                if id == 0 {
                    continue;
                }
                let a = uv(i);
                if (0.0..=N as f32).contains(&a[0]) && (0.0..=N as f32).contains(&a[1]) {
                    report[12] += 1;
                    report[13] += u32::from(s.risk[i] != 0);
                    report[15] += u32::from(
                        s.coverage
                            .get(s.coords[i] as usize)
                            .is_some_and(|&v| v != 0),
                    );
                    if owner != 0 && owner != id {
                        report[16] = 1;
                    }
                    owner = id;
                }
                if i % SIDE == 0 || i < SIDE || budget == 0 {
                    continue;
                }
                let corners = [i, i - 1, i - SIDE - 1, i - SIDE];
                if corners.iter().any(|&k| s.ids[k] != id || s.risk[k] != 0) {
                    continue;
                }
                let [b, d, e] = [uv(i - 1), uv(i - SIDE - 1), uv(i - SIDE)];
                for tri in [[a, b, d], [a, d, e]] {
                    if raster(tri, [N, N], false, &mut budget, |k, _, _, _| {
                        covered[k] = true
                    })
                    .is_none()
                    {
                        budget = 0;
                        break;
                    }
                }
            }
            report[14] = u32::from(budget != 0 && covered.iter().all(|&b| b));
        }
        s.subject_report = report;
        s.subject_report.as_ptr()
    })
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
        expand(&mut b, 3, SIDE);
        assert_eq!(b[SIDE * 23 + 3], MARGIN);
        assert_eq!(b[SIDE * 20 + 4], 0);
        assert_eq!(b[SIDE * 20 + 6], 0);
        assert_eq!(b[SIDE * 20 - 1], 0);
        assert_eq!(b[SIDE * 20 + 10], FOLD);
    }
    #[test]
    fn panel_never_spans_a_latch() {
        let mut b = vec![RIM; SIDE * HEIGHT];
        assert_eq!(rectangle(&b, None), [0; 4]);
        for y in 10..60 {
            b[y * SIDE + 60..y * SIDE + 160].fill(0);
            b[y * SIDE + 90] = BLOCKED;
        }
        assert_eq!(rectangle(&b, None), [91, 10, 69, 50]);
    }
    #[test]
    fn face_aspect_outweighs_strip_area() {
        let mut b = vec![RIM; SIDE * HEIGHT];
        for row in b.chunks_exact_mut(SIDE).take(100) {
            row[20..120].fill(0);
        }
        for row in b.chunks_exact_mut(SIDE).skip(150).take(30) {
            row[10..510].fill(0);
        }
        assert_eq!(rectangle(&b, None), [10, 150, 500, 30]);
        assert_eq!(rectangle(&b, Some(1.)), [20, 0, 100, 100]);
        assert_eq!(rectangle(&b, Some(10.)), [10, 150, 500, 30]);
    }
}
