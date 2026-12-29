//! Shared separable filter weights for native drawing and the data-map worker.
use std::f64::consts::PI;

pub(crate) struct Window<T> {
    pub(crate) start: usize,
    pub(crate) weights: Vec<T>,
}

#[derive(Clone, Copy)]
pub(crate) enum Kernel {
    Bilinear,
    Bicubic,
    Lanczos,
}

impl Kernel {
    fn radius(self) -> f64 {
        match self {
            Self::Bilinear => 1.0,
            Self::Bicubic => 2.0,
            Self::Lanczos => 3.0,
        }
    }

    fn weight(self, distance: f64) -> f64 {
        match self {
            Self::Bilinear => (1.0 - distance.abs()).max(0.0),
            Self::Bicubic => cubic(distance),
            Self::Lanczos if (-3.0..3.0).contains(&distance) => sinc(distance) * sinc(distance / 3.0),
            Self::Lanczos => 0.0,
        }
    }
}

fn sinc(x: f64) -> f64 {
    if x == 0.0 { 1.0 } else { (x * PI).sin() / (x * PI) }
}

fn cubic(distance: f64) -> f64 {
    let d = distance.abs();
    if d < 1.0 {
        (1.5 * d - 2.5) * d * d + 1.0
    } else if d < 2.0 {
        -0.5 * (((d - 5.0) * d + 8.0) * d - 4.0)
    } else {
        0.0
    }
}

pub(crate) fn windows<T>(
    length: usize, output: usize, start: f32, end: f32, kernel: Kernel, weight_type: impl Fn(f64) -> T,
) -> Vec<Window<T>> {
    axis(length, output, start, end, kernel, weight_type).collect()
}

pub(crate) fn axis<T>(
    length: usize, output: usize, start: f32, end: f32, kernel: Kernel, weight_type: impl Fn(f64) -> T,
) -> impl Iterator<Item = Window<T>> {
    let scale = f64::from(end - start) / output as f64;
    let inverse = 1.0 / scale.max(1.0);
    let radius = kernel.radius() * scale.max(1.0);
    (0..output)
        .map(move |p| {
            let center = f64::from(start) + (p as f64 + 0.5) * scale;
            let first = (center - radius + 0.5) as usize;
            let last = length.min((center + radius + 0.5) as usize);
            let weights: Vec<_> = (first..last)
                .map(|i| kernel.weight((i as f64 - center + 0.5) * inverse))
                .collect();
            let total: f64 = weights.iter().sum();
            let weights = weights.into_iter()
                .map(|value| weight_type(value / total))
                .collect();
            Window { start: first, weights }
        })
}
