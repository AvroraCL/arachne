//! Self-supervised single hidden layer (extreme learning machine). Learn a
//! separate, bounded luminance residual per material from real OIDN pixels.
//! The teacher is the current frame, the input is a lightly blurred version.
//! Fixed nonlinear basis + ridge regression avoids SGD randomness and a model download.
const N: usize = 6;
type Row = [f32; N];

#[derive(Default, Clone)]
pub struct Fit {
    a: [[f64; N]; N],
    b: [f64; N],
    pub count: u32,
}
#[derive(Default, Clone, Copy)]
pub struct Model {
    weights: Row,
}

fn hidden(x: f32, y: f32) -> Row {
    let s = |u: f32| u / (1. + u.abs());
    [
        s(x),
        s(y),
        s(4. * x),
        s(4. * y),
        s(2. * (x + y)),
        s(8. * (x + y)),
    ]
}
impl Fit {
    pub fn observe(&mut self, x: f32, y: f32, target: f32) {
        let h = hidden(x, y).map(f64::from);
        for i in 0..N {
            for j in 0..N {
                self.a[i][j] += h[i] * h[j];
            }
            self.b[i] += h[i] * target as f64;
        }
        self.count += 1;
    }
    pub fn solve(mut self) -> Model {
        if self.count < 48 {
            return Model::default();
        }
        // Positive definite after regularization, including for flat surfaces.
        for i in 0..N {
            self.a[i][i] += self.count as f64 * 0.001;
        }
        for i in 0..N {
            let scale = self.a[i][i];
            for j in i..N {
                self.a[i][j] /= scale;
            }
            self.b[i] /= scale;
            for k in 0..N {
                if k == i {
                    continue;
                }
                let m = self.a[k][i];
                for j in i..N {
                    self.a[k][j] -= m * self.a[i][j];
                }
                self.b[k] -= m * self.b[i];
            }
        }
        Model {
            weights: self.b.map(|v| v as f32),
        }
    }
}
impl Model {
    pub fn response(&self, x: f32, y: f32) -> f32 {
        let cap = (x.abs() + y.abs()).min(0.10);
        hidden(x, y)
            .into_iter()
            .zip(self.weights)
            .map(|(a, b)| a * b)
            .sum::<f32>()
            .clamp(-cap, cap)
    }
    pub fn smooth(&mut self, next: Self, reset: bool) {
        for i in 0..N {
            self.weights[i] += (next.weights[i] - self.weights[i]) * if reset { 1. } else { 0.1 };
        }
    }
}

#[test]
fn learns_signed_texture_without_inventing_detail_on_flat_surfaces() {
    let mut fit = Fit::default();
    for i in -100..=100 {
        let x = i as f32 * 0.001;
        fit.observe(x, 0., 0.4 * x);
    }
    let m = fit.solve();
    assert_eq!(m.response(0., 0.), 0.);
    assert!((m.response(0.07, 0.) - 0.028).abs() < 0.006);
    assert_eq!(m.response(-0.07, 0.), -m.response(0.07, 0.));
    assert!(m.response(10., 10.).abs() <= 0.1);
}
