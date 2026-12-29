use super::{Encoder, Pixel, PreviewFrame, Result};

// Resolve weights in original canvas coordinates, then translate only
// integer indices into the cropped grid. Both delivery and the eyedropper
// use the same linear-light reconstruction, including at the last texel.
struct Tap {
    first: usize,
    second: usize,
    fraction: f32,
}

pub(super) struct LinearRegion {
    x: Vec<Tap>,
    y: Vec<Tap>,
    bounds: [usize; 4],
}

impl LinearRegion {
    pub(super) fn new(frame: &PreviewFrame, region: [usize; 4]) -> Self {
        let mut bounds = region;
        let mut axis = |i: usize| {
            let start = frame.region[i];
            let span = frame.region[i + 2] - start;
            let last = frame.shape[i] - 1;
            let mut taps: Vec<_> = (region[i]..region[i] + region[2 + i])
                .map(|p| {
                    let v = ((p as f32 + 0.5) * span / frame.target[i] as f32 + start - 0.5)
                        .clamp(0., last as f32);
                    Tap {
                        first: v as usize,
                        second: (v as usize + 1).min(last),
                        fraction: v.fract(),
                    }
                })
                .collect();
            let offset = taps[0].first;
            bounds[i] = offset;
            bounds[i + 2] = taps[taps.len() - 1].second - offset + 1;
            for tap in &mut taps {
                tap.first -= offset;
                tap.second -= offset;
            }
            taps
        };
        Self {
            x: axis(0),
            y: axis(1),
            bounds,
        }
    }

    pub(super) fn bounds(&self) -> [usize; 4] {
        self.bounds
    }

    pub(super) fn encode(
        &self,
        px: &[Pixel],
        side: usize,
        [left, top]: [usize; 2],
        encoder: &Encoder,
        bpp: usize,
        mut write_row: impl FnMut(&[u8]) -> std::io::Result<()>,
    ) -> Result<()> {
        let mut row = vec![0; self.x.len() * bpp];
        for y in &self.y {
            let base = |dy| (side - 1 - top - dy) * side + left;
            let (a, b) = (base(y.first), base(y.second));
            for (x, out) in self.x.iter().zip(row.chunks_exact_mut(bpp)) {
                let sample = |r: usize, k: usize| {
                    px[r + x.first][k] * (1. - x.fraction) + px[r + x.second][k] * x.fraction
                };
                encoder.store(
                    std::array::from_fn(|k| {
                        sample(a, k) * (1. - y.fraction) + sample(b, k) * y.fraction
                    }),
                    out,
                );
            }
            write_row(&row)?;
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::transfer::WorkingTransfer;

    #[test]
    fn high_resolution_sampling_rebases_indices_without_rounding_the_filter() {
        let side = 53;
        let pixels: Vec<Pixel> = (0..side * side)
            .map(|i| {
                let a = (i % 73) as f32 / 72.;
                [a * ((i % 13) as f32 / 12.), 0., a, a]
            })
            .collect();
        let frame = PreviewFrame {
            origin: [3, 2],
            shape: [48, 47],
            target: [7001, 255],
            region: [0.125, 0.25, 47.99, 46.91],
            resize: true,
        };
        let encoder = Encoder {
            linear_exr: true,
            wide: true,
            gray: false,
            transfer: WorkingTransfer::new("srgb"),
        };
        for region @ [x, y, w, h] in [
            [0, 0, 51, 51],
            [6950, 204, 51, 51],
            [3450, 77, 101, 101],
            [3421, 27, 1, 1],
        ] {
            let filter = LinearRegion::new(&frame, region);
            let [ox, oy, width, height] = filter.bounds();
            let n = width.max(height);
            assert!(n <= 21);
            let mut crop = vec![[0.; 4]; n * n];
            let read = |u: usize, v: usize| pixels[(side - 1 - 2 - v) * side + 3 + u];
            for j in 0..height {
                for i in 0..width {
                    crop[(n - 1 - j) * n + i] = read(ox + i, oy + j);
                }
            }
            let mut row = y;
            filter
                .encode(&crop, n, [0, 0], &encoder, 16, |bytes| {
                    let v =
                        ((row as f32 + 0.5) * (46.91 - 0.25) / 255. + 0.25 - 0.5).clamp(0., 46.);
                    assert_eq!(bytes.len(), w * 16);
                    for (col, p) in bytes.chunks_exact(16).enumerate() {
                        let u = (((x + col) as f32 + 0.5) * (47.99 - 0.125) / 7001. + 0.125 - 0.5)
                            .clamp(0., 47.);
                        for k in 0..4 {
                            let sample = |j| {
                                read(u as usize, j)[k] * (1. - u.fract())
                                    + read((u as usize + 1).min(47), j)[k] * u.fract()
                            };
                            let expected = sample(v as usize) * (1. - v.fract())
                                + sample((v as usize + 1).min(46)) * v.fract();
                            assert_eq!(p[k * 4..k * 4 + 4], expected.to_ne_bytes());
                        }
                    }
                    row += 1;
                    Ok(())
                })
                .unwrap();
            assert_eq!(row, y + h);
        }
    }
}
