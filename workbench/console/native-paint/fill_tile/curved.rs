//! Model-space wrap and free-form planar mapping. Remap the tangent frame
//! alongside coordinates, so normal maps follow the same rotation as color.
use super::*;

#[derive(Clone, Copy, Deserialize, PartialEq)]
#[serde(rename_all = "lowercase")]
pub(super) enum Mode {
    Triplanar,
    Cylindrical,
    Spherical,
    Warp,
}

type V = [f64; 3];

impl ProjectionSettings {
    fn mapping(&self, [x, y, z]: V) -> ([f64; 2], V, V) {
        let [x, y, z] = [x - self.offset[0], y - self.offset[1], z - self.offset[2]];
        match self.mode {
            Mode::Cylindrical | Mode::Spherical => {
                let r = x.hypot(y);
                let theta = if r < 1e-12 { 0. } else { y.atan2(x) };
                let (s, c) = theta.sin_cos();
                let (v, up) = if self.mode == Mode::Spherical {
                    let phi = if r.hypot(z) < 1e-12 { 0. } else { z.atan2(r) };
                    let (t, h) = phi.sin_cos();
                    (
                        phi / (std::f64::consts::PI * self.scale),
                        [-t * c, -t * s, h],
                    )
                } else {
                    (z, [0., 0., 1.])
                };
                (
                    [0.5 + theta / (std::f64::consts::TAU * self.scale), 0.5 + v],
                    [-s, c, 0.],
                    up,
                )
            }
            Mode::Warp => {
                // Bilinear control cage in projection space, ordered BL, BR, TL, TR.
                let (u, v) = (x + 0.5, y + 0.5);
                let [a, b, c, d] = self.corners;
                let mut uv = [u, v];
                let mut axes = [[1., 0., 0.], [0., 1., 0.]];
                for k in 0..2 {
                    let du = b[k] - a[k];
                    let dv = c[k] - a[k];
                    let twist = d[k] - b[k] - c[k] + a[k];
                    uv[k] += a[k] + u * du + v * dv + u * v * twist;
                    axes[k][0] += du + v * twist;
                    axes[k][1] += dv + u * twist;
                }
                uv[1] += self.bend * (1. - 4. * x * x);
                axes[1][0] -= 8. * x * self.bend;
                (uv, unit(axes[0]), unit(axes[1]))
            }
            Mode::Triplanar => unreachable!(),
        }
    }

    pub(super) fn translate<T: Float>(&self, pixels: &mut [Pixel<T>]) {
        for pixel in pixels {
            for (coord,offset) in pixel.coordinates.iter_mut().zip(self.offset) {
                *coord = *coord - T::from_f64(offset);
            }
        }
    }

    pub(super) fn remap<T: Float>(&self, pixels: &mut [Pixel<T>], basis: &mut Option<Basis>) {
        for (row, pixel) in pixels.iter_mut().enumerate() {
            let ([u, v], east, north) = self.mapping(pixel.coordinates.map(Float::f64));
            pixel.coordinates = [T::from_f64(u - 0.5), T::from_f64(v - 0.5), T::from(0.)];
            pixel.normal[2] = T::from(1.);
            pixel.weights = [T::from(0.), T::from(0.), T::from(1.)];
            fn align<F: Float>(vectors: &mut [Vec<Vector<F>>; 2], row: usize, east: V, north: V) {
                for vector in vectors {
                    let dir = vector[row].map(Float::f64);
                    vector[row][0] = F::from_f64(dot(dir, east));
                    vector[row][1] = F::from_f64(dot(dir, north));
                }
            }
            match basis {
                Some(Basis::Single(b)) => align(b, row, east, north),
                Some(Basis::Double(b)) => align(b, row, east, north),
                None => {}
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn wrap_poles_and_control_points() {
        let mut p = ProjectionSettings {
            mode: Mode::Cylindrical,
            scale: 1.,
            rotation: [0.; 3],
            blend: 0.,
            offset: [0.; 3],
            corners: [[0.; 2]; 4],
            bend: 0.,
        };
        assert_eq!(p.mapping([0., 1., 0.25]).0, [0.75, 0.75]);
        p.mode = Mode::Spherical;
        assert_eq!(p.mapping([0., 0., 1.]).0, [0.5, 1.]);
        assert_eq!(p.mapping([0., 0., 0.]).0, [0.5, 0.5]);
        p.mode = Mode::Warp;
        p.corners[3] = [-0.25, 0.25];
        assert_eq!(p.mapping([0.5, 0.5, 0.]).0, [0.75, 1.25]);
        assert_eq!(p.mapping([-0.5, -0.5, 0.]).0, [0., 0.]);
    }
}
