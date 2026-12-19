//! Local contrast in linear light, downstream of reconstruction. The wave
//! guide is the actual deep-water / whitecap blend from ocean-surface.mjs.
//! Solid taps reject markings and discontinuities, even within one slot.
use super::{luma, tag, Frame, Guide, History, WATER};

#[derive(Default)]
pub(super) struct Relief {
    pub mask: u32,
    pub strength: f32,
    pub waves: f32,
}

fn ramp(v: f32, lo: f32, hi: f32) -> f32 {
    let x = ((v - lo) / (hi - lo)).clamp(0., 1.);
    x * x * (3. - 2. * x)
}

// Conservative guard for black, bright and strongly coloured painted areas.
// Decals baked into arbitrary textures cannot be identified by ID alone.
fn substrate([r, g, b, _]: Guide) -> f32 {
    let low = r.min(g).min(b) as f32;
    let high = r.max(g).max(b) as f32;
    ramp(high, 9., 20.)
        * (1. - ramp(low, 18., 28.))
        * (1. - ramp(high, 55., 85.))
        * ramp(low, 0.12 * high, 0.29 * high + 0.1)
}

fn shade(c: Guide) -> f32 {
    (c[0] as f32 + 2. * c[1] as f32 + c[2] as f32) * 0.25
}

impl Frame {
    pub(super) fn relief_gain(&self, i: usize, p: History, taps: [usize; 4], light: f32) -> f32 {
        let id = p.id as usize;
        let sea = id == WATER;
        let strength = if sea {
            self.relief.waves
        } else if self.relief.mask & (1 << (id - 1)) != 0 {
            self.relief.strength
        } else {
            return 0.;
        };
        if strength == 0. {
            return 0.;
        }
        let base = self.albedo[i];
        let mut weight = strength;
        if !sea {
            weight *= substrate(base);
            if weight == 0. {
                return 0.;
            }
            for k in taps {
                weight = weight.min(strength * substrate(self.albedo[k]));
            }
            if weight == 0. {
                return 0.;
            }
        }

        // Two footprints, scaled with output resolution. Missing taps count
        // as the centre so the effect fades out at occlusions and silhouettes.
        let w = self.w;
        let x = i % w;
        let y = i / w;
        let radius = ((self.h + 54) / 108).clamp(3, 32);
        let a = shade(base);
        let mut contrast = 0.;
        let mut texture = 0.;
        for r in [radius / 3, radius] {
            let dy = r * w;
            let mut lum_sum = 0.;
            let mut guide_sum = 0.;
            let mut valid = 0.;
            for j in [
                x.checked_sub(r).map(|_| i - r),
                (x + r < w).then_some(i + r),
                y.checked_sub(r).map(|_| i - dy),
                (y + r < self.h).then_some(i + dy),
            ]
            .into_iter()
            .flatten()
            {
                let (slot, depth) = tag(self.motion[j][2], sea);
                if slot != id {
                    continue;
                }
                let dz = p.z.abs_diff((depth & 4095) as u16) as f32;
                let gate = if sea {
                    1. - ramp(dz, 15., 52.)
                } else {
                    (1. - ramp(dz, 4., 20.)) * substrate(self.albedo[j])
                };
                lum_sum += gate * (light - luma(self.rgb[j]));
                guide_sum += gate * (a - shade(self.albedo[j]));
                valid += gate;
            }
            let c = lum_sum / (4. * (2. * light.abs() + 0.014) - lum_sum);
            let t = guide_sum / (4. * (2. * a + 12.) - guide_sum);
            let scale = if r == radius { 0.65 } else { 0.35 };
            contrast += scale * c;
            texture += scale * t;
            if r == radius {
                weight *= 0.25 * valid;
            }
        }

        if sea {
            // Smooth the foam guide to avoid amplifying single-sample sparkle.
            let red = base[0] as f32 * 0.5
                + taps.iter().map(|&k| self.albedo[k][0] as f32).sum::<f32>() * 0.125;
            let foam = ramp(red, 8., 178.);
            let sheen = ramp(light, 0.055, 0.40);
            let lift = 0.23 * foam + (1. - foam) * (0.30 * sheen - 0.17);
            weight * (lift + 1.25 * contrast + 0.22 * texture).clamp(-0.44, 0.55)
        } else {
            // Open the shaded plates slightly, preserving their RGB ratios.
            let lift = 0.16 * (1. - ramp(light, 0.025, 0.15));
            weight * (lift + 1.15 * contrast + 1.45 * texture).clamp(-0.42, 0.55)
        }
    }
}
