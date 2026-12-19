//! One Wasm instance per export. All radiance is linear HDR, before tone mapping.
//! The captured guides are the actual path hits used by OIDN. There is no
//! persistent learning, project mutation or access to any external data.
mod detail;
mod relief;
use detail::{Fit, Model};
use std::cell::RefCell;
type Pixel = [f32; 4];
type Guide = [u8; 4];
const WATER: usize = 33;
const TAG: u32 = 0x4c00_0000;
fn luma(c: Pixel) -> f32 {
    0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]
}
#[derive(Clone, Copy, Default)]
struct History {
    rgb: [f32; 3],
    z: u16,
    id: u8,
    normal: [u8; 3],
    albedo: [u8; 3],
}
fn tag(z: f32, water: bool) -> (usize, u32) {
    if z < 0. && water {
        return (WATER, (-z) as u32);
    }
    let bits = z.to_bits().wrapping_sub(TAG);
    if bits < 32 << 24 {
        (1 + (bits >> 24) as usize, bits & 0xff_ffff)
    } else {
        (0, 0)
    }
}
struct Frame {
    w: usize,
    h: usize,
    rgb: Vec<Pixel>,
    motion: Vec<Pixel>,
    normal: Vec<Guide>,
    albedo: Vec<Guide>,
    prev: Vec<History>,
    next: Vec<History>,
    relief: relief::Relief,
    models: [Model; WATER + 1],
}
impl Frame {
    fn new(w: usize, h: usize) -> Self {
        let n = w * h;
        Self {
            w,
            h,
            rgb: vec![[0.; 4]; n],
            motion: vec![[0.; 4]; n],
            normal: vec![[0; 4]; n],
            albedo: vec![[0; 4]; n],
            prev: vec![History::default(); n],
            next: vec![History::default(); n],
            relief: Default::default(),
            models: [Model::default(); WATER + 1],
        }
    }
    fn learn(&mut self, reset: bool, water: bool) {
        let w = self.w;
        let mut fits = vec![Fit::default(); WATER + 1];
        // A fixed sampling grid and shot-local damping avoid flicker from retraining.
        for y in (2..self.h - 2).step_by(5) {
            for x in (2..w - 2).step_by(5) {
                let i = y * w + x;
                let id = tag(self.motion[i][2], water).0;
                if id == 0 {
                    continue;
                }
                let mut valid = true;
                let mut blur = |j: usize| {
                    let taps = [j - 1, j + 1, j - w, j + w];
                    valid &= taps.iter().all(|&k| tag(self.motion[k][2], water).0 == id);
                    luma(self.rgb[j]) * 0.5
                        + taps.iter().map(|&k| luma(self.rgb[k])).sum::<f32>() * 0.125
                };
                let b = blur(i);
                let dx = b - (blur(i - 1) + blur(i + 1)) * 0.5;
                let dy = b - (blur(i - w) + blur(i + w)) * 0.5;
                let norm = 1. / (0.04 + b.abs());
                let target = (luma(self.rgb[i]) - b) * norm;
                if valid && target.abs() < 0.12 {
                    fits[id].observe(dx * norm, dy * norm, target);
                }
            }
        }
        for (m, f) in self.models.iter_mut().zip(fits) {
            if f.count >= 48 || reset {
                m.smooth(f.solve(), reset);
            }
        }
    }
    fn previous(&self, i: usize, p: History, expected: u16) -> ([f32; 3], f32) {
        let x = (i % self.w) as f32 + self.motion[i][0];
        let y = (i / self.w) as f32 + self.motion[i][1];
        if !(x >= 0. && y >= 0. && x < (self.w - 1) as f32 && y < (self.h - 1) as f32) {
            return ([0.; 3], 0.);
        }
        let j = y as usize * self.w + x as usize;
        let (fx, fy) = (x.fract(), y.fract());
        let mut rgb = [0.; 3];
        let mut valid = 0.;
        for (k, weight) in [
            (j, (1. - fx) * (1. - fy)),
            (j + 1, fx * (1. - fy)),
            (j + self.w, (1. - fx) * fy),
            (j + self.w + 1, fx * fy),
        ] {
            let q = self.prev[k];
            if q.id != p.id || q.z.abs_diff(expected) > 2 {
                continue;
            }
            let mut error = 0.;
            for c in 0..3 {
                let dn = p.normal[c] as f32 - q.normal[c] as f32;
                let da = p.albedo[c] as f32 - q.albedo[c] as f32;
                error += dn * dn + da * da * 2.;
            }
            let a = weight * (1. - error / 1600.).max(0.);
            for c in 0..3 {
                rgb[c] += q.rgb[c] * a;
            }
            valid += a;
        }
        (rgb, valid)
    }
    fn process(&mut self, reset: bool, water: bool, stability: f32, detail: f32) -> usize {
        if detail > 0. {
            self.learn(reset, water);
        }
        let w = self.w;
        let mut changed = 0;
        // Keep the neural estimate immutable until all neighbour queries finish.
        for i in 0..self.rgb.len() {
            let (id, z) = tag(self.motion[i][2], water);
            self.next[i].id = 0;
            self.rgb[i][3] = 0.;
            if id == 0 || z == 0 || i < w || i >= self.rgb.len() - w || i % w == 0 || i % w == w - 1
            {
                continue;
            }
            let taps = [i - 1, i + 1, i - w, i + w];
            if !taps.iter().all(|&k| tag(self.motion[k][2], water).0 == id) {
                continue;
            }
            let src = self.rgb[i];
            let mut p = History {
                rgb: [src[0], src[1], src[2]],
                z: (z & 4095) as u16,
                id: id as u8,
                normal: self.normal[i][..3].try_into().unwrap(),
                albedo: self.albedo[i][..3].try_into().unwrap(),
            };
            if !reset && stability > 0. {
                let (sum, weight) = self.previous(i, p, (z >> 12) as u16);
                if weight > 0.01 {
                    let old = sum.map(|v| v / weight);
                    let delta = (0..3)
                        .map(|c| (src[c] - old[c]).abs() / (0.025 + src[c].max(old[c])))
                        .fold(0., f32::max);
                    // Dynamic reflections have no stable material-space velocity.
                    let trust = (1. - (delta - 0.06).max(0.) * 3.).max(0.);
                    let mix = stability * weight * trust * if id == WATER { 0.18 } else { 0.94 };
                    for c in 0..3 {
                        let mut lo = src[c];
                        let mut hi = lo;
                        for &j in &taps {
                            lo = lo.min(self.rgb[j][c]);
                            hi = hi.max(self.rgb[j][c]);
                        }
                        let pad = 0.002 + 0.045 * src[c].abs();
                        p.rgb[c] += mix * (old[c].clamp(lo - pad, hi + pad) - src[c]);
                    }
                }
            }
            // A gain on luminance keeps chromaticity. Never feed enhancement
            // back into the next frame's temporal history.
            let l = luma(src);
            let dx = l - 0.5 * (luma(self.rgb[i - 1]) + luma(self.rgb[i + 1]));
            let dy = l - 0.5 * (luma(self.rgb[i - w]) + luma(self.rgb[i + w]));
            let inv = 1. / (0.04 + l.abs());
            let gain = detail * self.models[id].response(dx * inv, dy * inv);
            let relief = self.relief_gain(i, p, taps, l);
            // With no reconstruction requested, use the original composited
            // base everywhere the separate relief layer is masked out.
            if relief == 0. && detail == 0. && stability == 0. {
                continue;
            }
            self.rgb[i][3] = 1. + gain + relief;
            self.next[i] = p;
            changed += 1;
        }
        for (pixel, p) in self.rgb.iter_mut().zip(&self.next) {
            if p.id == 0 {
                continue;
            }
            for c in 0..3 {
                pixel[c] = p.rgb[c] * pixel[3];
            }
            pixel[3] = 1.;
        }
        std::mem::swap(&mut self.prev, &mut self.next);
        changed
    }
}

thread_local! {static FRAME:RefCell<Option<Frame>>=const{RefCell::new(None)};}
#[no_mangle]
pub extern "C" fn init(w: usize, h: usize) -> bool {
    if !(16..=8192).contains(&w) || !(16..=8192).contains(&h) || w * h > 8_388_608 {
        return false;
    }
    FRAME.with(|f| *f.borrow_mut() = Some(Frame::new(w, h)));
    true
}
#[no_mangle]
pub extern "C" fn set_relief(mask: u32, strength: u32, waves: u32) {
    FRAME.with(|f| {
        if let Some(f) = f.borrow_mut().as_mut() {
            f.relief = relief::Relief {
                mask,
                strength: strength.min(100) as f32 / 100.,
                waves: waves.min(100) as f32 / 100.,
            };
        }
    });
}
#[no_mangle]
pub extern "C" fn buffer(index: u32) -> usize {
    FRAME.with(|f| {
        let mut f = f.borrow_mut();
        let Some(f) = f.as_mut() else { return 0 };
        match index {
            0 => f.rgb.as_mut_ptr() as usize,
            1 => f.motion.as_mut_ptr() as usize,
            2 => f.normal.as_mut_ptr() as usize,
            3 => f.albedo.as_mut_ptr() as usize,
            _ => 0,
        }
    })
}
#[no_mangle]
pub extern "C" fn reconstruct(reset: bool, water: bool, stability: u32, detail: u32) -> usize {
    FRAME.with(|f| {
        f.borrow_mut().as_mut().map_or(0, |f| {
            f.process(
                reset,
                water,
                stability.min(100) as f32 / 100.,
                detail.min(100) as f32 / 100.,
            )
        })
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    const D: u32 = 2048 * 4097;
    fn marked(n: u32) -> f32 {
        f32::from_bits(TAG + ((n - 1) << 24) + D)
    }
    fn fill(f: &mut Frame, z: f32, l: f32) {
        f.motion.fill([0., 0., z, 1.]);
        f.rgb.fill([l, l, l, 1.]);
    }
    #[test]
    fn all_slots_preserve_depth_and_water_is_opt_in() {
        for id in 1..=32 {
            assert_eq!(tag(marked(id), false), (id as usize, D));
        }
        assert_eq!(tag(D as f32, true), (0, 0));
        assert_eq!(tag(-(D as f32), false), (0, 0));
        assert_eq!(tag(-(D as f32), true), (WATER, D));
        assert_eq!(tag(f32::NAN, false), (0, 0));
    }
    #[test]
    fn reject_history_on_cut_depth_material_normal_albedo_or_screen_exit() {
        for case in 0..=6 {
            let mut f = Frame::new(16, 16);
            fill(&mut f, marked(1), 0.5);
            f.process(true, false, 1., 0.);
            fill(&mut f, marked(1), 0.52);
            match case {
                2 => fill(&mut f, marked(2), 0.52),
                3 => fill(&mut f, f32::from_bits(marked(1).to_bits() + 4096 * 4), 0.52),
                4 => f.normal.fill([255; 4]),
                5 => f.albedo.fill([255; 4]),
                6 => f.motion[68][0] = -12.,
                _ => (),
            }
            f.process(case == 1, false, 1., 0.);
            if case == 0 {
                assert!(f.rgb[68][0] < 0.51)
            } else {
                assert_eq!(f.rgb[68][0], 0.52)
            }
        }
    }
    #[test]
    fn exact_unselected_fallback_and_edge_guard() {
        let mut f = Frame::new(16, 16);
        fill(&mut f, marked(1), 0.5);
        f.motion[68][2] = D as f32;
        assert_eq!(f.process(true, true, 1., 1.), 14 * 14 - 5);
        for i in [68, 67, 69, 52, 84] {
            assert_eq!(f.rgb[i], [0.5, 0.5, 0.5, 0.]);
        }
        assert_eq!(f.rgb[70], [0.5, 0.5, 0.5, 1.]);
    }
    #[test]
    fn reproject_to_previous_coordinate_and_forget_detail_on_cut() {
        let mut f = Frame::new(16, 16);
        fill(&mut f, marked(1), 0.52);
        f.rgb[72] = [0.5; 4];
        f.process(true, false, 1., 0.);
        fill(&mut f, marked(1), 0.52);
        f.motion[68][0] = 4.;
        f.process(false, false, 1., 0.);
        assert!(f.rgb[68][0] < 0.51);
        assert_eq!(f.rgb[69][0], 0.52);
        fill(&mut f, marked(1), 0.52);
        f.process(true, false, 1., 1.);
        assert_eq!(f.rgb[68][0], 0.52);
    }
    #[test]
    fn relief_is_selective_and_never_enters_history() {
        let mut f = Frame::new(32, 32);
        f.relief.mask = 1 << 31;
        f.relief.strength = 1.;
        let i = 16 * 32 + 16;
        f.albedo.fill([14, 23, 32, 255]);
        fill(&mut f, marked(1), 0.02);
        f.process(true, false, 0., 0.);
        assert_eq!(f.rgb[i][3], 0.);
        fill(&mut f, marked(32), 0.02);
        f.process(true, false, 0., 0.);
        assert!(f.rgb[i][0] > 0.022);
        assert_eq!(f.prev[i].rgb, [0.02; 3]);
        for ink in [[78, 82, 70, 255], [255, 10, 10, 255], [2, 3, 4, 255]] {
            fill(&mut f, marked(32), 0.02);
            f.albedo[i] = ink;
            f.process(false, false, 1., 0.);
            for k in [i, i - 1, i + 1, i - 32, i + 32] {
                assert_eq!(f.rgb[k], [0.02, 0.02, 0.02, 1.]);
            }
        }
    }

    #[test]
    fn wide_taps_ignore_foreign_material_and_depth_steps() {
        let mut f = Frame::new(32, 32);
        let i = 16 * 32 + 16;
        f.relief.mask = 1;
        f.relief.strength = 1.;
        f.albedo.fill([14, 23, 32, 255]);
        for z in [marked(2), f32::from_bits(marked(1).to_bits() + 60)] {
            fill(&mut f, marked(1), 0.02);
            f.motion[i + 3][2] = z;
            f.rgb[i + 3] = [9.; 4];
            f.process(true, false, 0., 0.);
            let a = f.rgb[i];
            fill(&mut f, marked(1), 0.02);
            f.motion[i + 3][2] = z;
            f.process(true, false, 0., 0.);
            assert_eq!(f.rgb[i], a);
        }
    }

    #[test]
    fn waves_follow_foam_and_keep_chromaticity() {
        let mut f = Frame::new(32, 32);
        f.relief.waves = 1.;
        let i = 16 * 32 + 16;
        for foam in [false, true] {
            fill(&mut f, -(D as f32), 0.04);
            f.albedo.fill(if foam {
                [190, 210, 225, 255]
            } else {
                [1, 8, 13, 255]
            });
            f.rgb.fill([0.02, 0.04, 0.08, 1.]);
            f.process(true, true, 0., 0.);
            let [r, g, b, _] = f.rgb[i];
            assert_eq!(r * 2., g);
            assert_eq!(g * 2., b);
            if foam {
                assert!(g > 0.04)
            } else {
                assert!(g < 0.04)
            }
        }
    }
}
