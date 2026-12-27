//! Screen-space UDIM brush. A capsule covers the whole pointer segment,
//! even if the OS coalesces events. Repeated samples cannot build up alpha.
//! Sweep between measured samples. The nearest centre is not necessarily
//! the strongest. A larger or darker disc further along may cover more.
#[derive(Clone, Copy)]
pub struct Pen {
    size: bool,
    opacity: bool,
    samples: [f64; 2],
}

impl Pen {
    pub fn from_flags(bits: u32, samples: [f64; 2]) -> Option<Self> {
        ((1..=3).contains(&bits) && samples.iter().all(|p| (0.0..=1.0).contains(p))).then_some(
            Self {
                size: bits & 1 != 0,
                opacity: bits & 2 != 0,
                samples,
            },
        )
    }
}

#[derive(Clone, Copy)]
struct Tip {
    radius: f64,
    softness: f64,
    pen: Pen,
}

impl Tip {
    #[inline]
    fn radius_at(self, p: f64) -> f64 {
        if self.pen.size {
            (self.radius * p.max(0.05)).max(0.5)
        } else {
            self.radius
        }
    }

    #[inline]
    fn coverage(self, p: f64, distance: f64) -> f64 {
        let r = self.radius_at(p);
        let width = r * self.softness;
        let edge = r + (1. - width).max(0.) * 0.5;
        let f = (edge - distance) / width.max(1.);
        // Keep the signed distance outside the edge for the peak search.
        if f <= 0. {
            return edge - distance;
        }
        f.min(1.) * if self.pen.opacity { p } else { 1. }
    }

    // Samples are ordered light to heavy. Before the nearest centre both
    // distance and pressure improve, so we only search its heavier side.
    #[inline]
    fn peak(self, nearest: f64, d2: f64, projected: f64, length2: f64) -> u8 {
        let [a, b] = self.pen.samples;
        let p = a + (b - a) * nearest;
        let d = d2.sqrt();
        let byte = |v: f64| (v * 255.).round() as u8;
        let mut best = self.coverage(p, d);
        let upper = byte(self.coverage(b, d));
        if nearest == 1. || byte(best) == upper {
            return upper;
        }
        let at = |t: f64| {
            let distance = (d2 + length2 * (t - nearest) * (t + nearest - 2. * projected))
                .max(0.)
                .sqrt();
            self.coverage(a + (b - a) * t, distance)
        };
        best = best.max(at(1.));
        if byte(best) == upper || length2 == 0. {
            return upper;
        }
        // Above the one-pixel antialiasing floor the soft radius is linear.
        // Solve the tangent point directly for large tips. With both axes
        // active the falloff is proportional to radius - distance; with
        // size alone it is proportional to 1 - distance / radius.
        if self.pen.size && a >= 0.05 && self.radius * a * self.softness >= 1. {
            let growth = self.radius * (b - a);
            if self.pen.opacity && growth * growth >= length2 {
                return byte(best);
            }
            let off2 = (d2 - length2 * (nearest - projected).powi(2)).max(0.);
            if !self.pen.opacity {
                let r = self.radius * a + growth * projected;
                if r <= 0. {
                    return byte(best);
                }
                let t = (projected + growth * off2 / (r * length2)).clamp(nearest, 1.);
                return byte(at(t).max(best));
            }
            let shift = growth * (off2 / (length2 * (length2 - growth * growth))).sqrt();
            let t = (projected + shift).clamp(nearest, 1.);
            let peak = at(t);
            // If the peak hits the opacity ceiling, it can keep climbing
            // inside the hard core. Run the bounded search only in that case.
            if peak < a + (b - a) * t {
                return byte(peak.max(best));
            }
        }
        // Bound the search to the part inside the largest possible tip.
        // Reuse one sample each step. The common fixed-pressure and opaque
        // interiors exit above without doing this search.
        let mut lo = nearest;
        let outer = self.radius_at(b) + 0.5;
        let mut hi = (projected
            + ((outer * outer - d2).max(0.) / length2 + (nearest - projected).powi(2)).sqrt())
        .min(1.);
        const R: f64 = 0.6180339887498949;
        let mut l = hi - (hi - lo) * R;
        let mut r = lo + (hi - lo) * R;
        let (mut left, mut right) = (at(l), at(r));
        for _ in 0..16 {
            if left < right {
                lo = l;
                l = r;
                left = right;
                r = lo + (hi - lo) * R;
                right = at(r);
            } else {
                hi = r;
                r = l;
                right = left;
                l = hi - (hi - lo) * R;
                left = at(l);
            }
        }
        byte(best.max(left).max(right))
    }
}

pub fn draw(
    pixels: &mut [[u8; 4]],
    width: usize,
    [ax, ay]: [f64; 2],
    [bx, by]: [f64; 2],
    radius: f64,
    hardness: u32,
    ink: u32,
    mut pen: Option<Pen>,
) -> bool {
    if width == 0
        || pixels.len() % width != 0
        || !(0.5..=256.0).contains(&radius)
        || hardness > 100
        || ![ax, ay, bx, by].into_iter().all(f64::is_finite)
    {
        return false;
    }
    let (ax, ay, bx, by) = if let Some(p) = pen.as_mut().filter(|p| p.samples[0] > p.samples[1]) {
        p.samples.swap(0, 1);
        (bx, by, ax, ay)
    } else {
        (ax, ay, bx, by)
    };
    let tip = pen.map(|pen| Tip {
        radius,
        softness: 1. - f64::from(hardness) / 100.,
        pen,
    });
    let [_, red, green, blue] = ink.to_be_bytes();
    let (dx, dy) = (bx - ax, by - ay);
    let length2 = dx * dx + dy * dy;
    let inverse = if length2 > 0. { 1. / length2 } else { 0. };
    // Use the linear falloff of the drawing brush and at least a pixel of
    // antialiasing at the tip edge, including a one-pixel pen.
    let fade = radius * (1. - f64::from(hardness) / 100.);
    let outer = radius + (1. - fade).max(0.) * 0.5;
    let gain = 255. / fade.max(1.);
    let reach = tip.map_or(outer, |tip| tip.radius_at(tip.pen.samples[1]) + 0.5);
    for (y, row) in pixels.chunks_exact_mut(width).enumerate() {
        let v = y as f64 + 0.5 - ay;
        for (x, pixel) in row.iter_mut().enumerate() {
            let u = x as f64 + 0.5 - ax;
            let projected = (u * dx + v * dy) * inverse;
            let t = projected.clamp(0., 1.);
            let (rx, ry) = (u - t * dx, v - t * dy);
            let d2 = rx * rx + ry * ry;
            if d2 >= reach * reach {
                continue;
            }
            let alpha = if let Some(tip) = tip {
                tip.peak(t, d2, projected, length2)
            } else {
                ((outer - d2.sqrt()) * gain).round() as u8
            };
            // On equal coverage let the latest smear direction win.
            if alpha > 0 && alpha >= pixel[3] {
                *pixel = [red, green, blue, alpha];
            }
        }
    }
    true
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn soft_center_does_not_depend_on_event_density() {
        let (start, mid, end) = ([2.5, 4.5], [9.5, 4.5], [15.5, 4.5]);
        let mut once = vec![[0; 4]; 18 * 9];
        let mut split = once.clone();
        let line = |page: &mut [[u8; 4]], a, b| draw(page, 18, a, b, 4., 0, 0x102030, None);
        assert!(line(&mut once, start, end));
        assert!(line(&mut split, start, mid) && line(&mut split, mid, end));
        assert!(line(&mut split, mid, mid));
        assert_eq!(once, split);
        assert_eq!(once[4 * 18 + 2], [16, 32, 48, 255]);
        assert_eq!(once[2 * 18 + 9][3], 128);
        assert_eq!(once[9][3], 0);
    }

    #[test]
    fn pressure_only_changes_the_requested_axes() {
        for (axes, alpha, on_edge) in [(1, 255, 0), (2, 128, 128), (3, 128, 0)] {
            let mut page = [[0; 4]; 21 * 21];
            let p = Pen::from_flags(axes, [0.5, 0.5]).unwrap();
            assert!(draw(
                &mut page,
                21,
                [10.5; 2],
                [10.5; 2],
                8.,
                100,
                0x123abc,
                Some(p)
            ));
            assert_eq!(page[10 * 21 + 10], [18, 58, 188, alpha]);
            assert_eq!(page[10 * 21 + 16][3], on_edge);
        }
        for (axes, start, end) in [
            (4, 1., 1.),
            (0, 1., 1.),
            (1, -0.1, 1.),
            (2, 0., 1.1),
            (3, 1., f64::NAN),
        ] {
            assert!(Pen::from_flags(axes, [start, end]).is_none());
        }
    }

    #[test]
    fn pressure_is_continuous_through_long_moves_and_reversed_samples() {
        for axes in 1..=3 {
            for hardness in [0, 37, 86, 100] {
                let mut whole = vec![[0; 4]; 64 * 32];
                let mut split = whole.clone();
                let mut reversed = whole.clone();
                let line = |img: &mut [[u8; 4]], t: f64, u: f64| {
                    let point = |s: f64| [8.5 + 40. * s, 9.5 + 12. * s];
                    let pen = Pen::from_flags(axes, [t, u]).unwrap();
                    assert!(draw(
                        img,
                        64,
                        point(t),
                        point(u),
                        10.,
                        hardness,
                        0xffffff,
                        Some(pen)
                    ));
                };
                line(&mut whole, 0., 1.);
                line(&mut reversed, 1., 0.);
                assert_eq!(whole, reversed);
                for i in 0..8 {
                    line(&mut split, i as f64 / 8., (i + 1) as f64 / 8.);
                }
                let max = whole
                    .iter()
                    .zip(split)
                    .map(|(a, b)| a[3].abs_diff(b[3]))
                    .max()
                    .unwrap();
                assert!(
                    max <= 1,
                    "axes {axes}, hardness {hardness}, max delta {max}"
                );
                assert!(whole[15 * 64 + 28][3] >= 127);
            }
        }
    }
}
