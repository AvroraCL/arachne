//! Scalar operators shared by per-texel baking and uniform optical inputs.
pub(super) fn ratio(a: f64, b: f64) -> f64 {
    if b.abs() > 1e-12 {
        a / b
    } else {
        0.
    }
}

pub(super) fn map_range(value: f64, lo: f64, hi: f64, from: f64, to: f64, clamp: bool) -> f64 {
    let t = ratio(value - lo, hi - lo);
    from + (to - from) * if clamp { t.clamp(0., 1.) } else { t }
}

pub(super) fn clamp(value: f64, a: f64, b: f64) -> f64 {
    value.max(a.min(b)).min(a.max(b))
}

pub(super) fn fresnel(ior: f64, cosine: f64) -> f64 {
    let n = ior.max(1.);
    let c = cosine.abs().min(1.);
    let t = (1. - (1. - c * c) / (n * n)).sqrt();
    (ratio(c - n * t, c + n * t).powi(2) + ratio(t - n * c, t + n * c).powi(2)) * 0.5
}
