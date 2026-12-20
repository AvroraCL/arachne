// Evaluate the two reconstructions at the same position on the welded
// edge. This is a filtering diagnostic, never an extra independent sample.
use super::{Frame, Line, Rgb};
use palette::{color_difference::Ciede2000, FromColor, Lab, LinSrgb, Srgb};

fn linear([r, g, b]: Rgb) -> LinSrgb<f32> {
    Srgb::new(r, g, b).into_format::<f32>().into_linear()
}

fn sample(f: &Frame, [u, v, x, y]: Line, t: f64) -> LinSrgb<f32> {
    let height = f.bytes.len() / f.stride / f.n;
    let axis = |a: f64, b: f64, n: usize| {
        let p = (((b - a) * t + a) * n as f64 - 0.5).clamp(0., (n - 1) as f64);
        let i = p as usize;
        (i, (i + 1).min(n - 1), (p - i as f64) as f32)
    };
    let (l, r, dx) = axis(u, x, f.n);
    let (top, bottom, dy) = axis(v, y, height);
    let row = |y| linear(f.color(y * f.n + l)) * (1. - dx) + linear(f.color(y * f.n + r)) * dx;
    row(top) * (1. - dy) + row(bottom) * dy
}

#[derive(Default)]
pub(super) struct Filtered {
    pub peak: f32,
    pub mean: f32,
}
impl Filtered {
    pub fn inspect(f: &Frame, edges: [Line; 2]) -> Self {
        let n = edges
            .map(|[x, y, u, v]| {
                ((x - u) * f.n as f64)
                    .hypot((y - v) * (f.bytes.len() / f.stride / f.n) as f64)
                    .ceil() as usize
            })
            .into_iter()
            .max()
            .unwrap()
            .clamp(3, 512);
        let mut result = Self::default();
        for i in 0..n {
            let t = (i as f64 + 0.5) / n as f64;
            let [a, b] = edges.map(|e| sample(f, e, t));
            if a == b {
                continue;
            }
            let d = Lab::from_color(a).difference(Lab::from_color(b));
            result.mean += d;
            result.peak = result.peak.max(d);
        }
        result.mean /= n as f32;
        result
    }
    pub fn stable(&self) -> bool {
        self.mean >= 6. && self.peak >= 10.
    }
    pub fn summary(&self) -> serde_json::Value {
        let round = |v: f32| (v * 100.).round() as f64 / 100.;
        serde_json::json!({"max":round(self.peak),"mean":round(self.mean),"risk":self.stable()})
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn bilinear_is_linear_light_and_clamps_at_border() {
        let f = Frame {
            n: 2,
            stride: 3,
            bytes: vec![0, 0, 0, 255, 255, 255, 0, 0, 0, 255, 255, 255],
        };
        assert_eq!(sample(&f, [0.5; 4], 0.5).red, 0.5);
        assert_eq!(sample(&f, [1.; 4], 0.5).red, 1.);
        assert!((Filtered::inspect(&f, [[0.; 4], [1.; 4]]).mean - 100.).abs() < 0.01);
        assert!(!Filtered::inspect(&f, [[0.5; 4]; 2]).stable());
    }
}
