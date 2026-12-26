//! Linear premultiplied color operations shared by EXR and animation frames.
pub(crate) fn grade(rgba: &mut [[f32; 4]], exposure: f32, saturation: f32) {
    let k = exposure.exp2();
    for p in rgba {
        let l = p[0] * 0.2126 + p[1] * 0.7152 + p[2] * 0.0722;
        for c in &mut p[..3] {
            *c = (l + (*c - l) * saturation) * k;
        }
    }
}

pub(crate) fn glow(
    rgba: &mut [[f32; 4]],
    w: usize,
    h: usize,
    threshold: f32,
    radius: usize,
    strength: f32,
) {
    let mut light = rgba.to_vec();
    for p in &mut light {
        let v = p[0].max(p[1]).max(p[2]);
        let gain = if v > threshold {
            strength * (1. - threshold / v)
        } else {
            0.
        };
        for c in p {
            *c *= gain;
        }
    }
    crate::box_pass::blur(light.as_flattened_mut(), h, w, 4, radius, 0.);
    for (p, l) in rgba.iter_mut().zip(light) {
        for k in 0..3 {
            p[k] += l[k];
        }
        p[3] = (p[3] + l[3]).min(1.);
    }
}
