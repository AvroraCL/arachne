//! Short seams may have no common one-pixel inset. Pair actual texel centres
//! inside both triangles instead, using distance along the welded edge.
use super::{delta, Frame, Line};

struct Side {
    origin: [f64; 2],
    tangent: [f64; 2],
    length: f64,
    tip: [f64; 2],
}

impl Side {
    fn new(edge: Line, tip: [f64; 2], n: usize) -> Option<Self> {
        if !edge.iter().all(|v| (-1e-6..=1.000001).contains(v)) {
            return None;
        }
        let [x, y, u, v] = edge.map(|v| v * n as f64);
        let length = (u - x).hypot(v - y);
        if length < 1e-6 {
            return None;
        }
        let (a, b) = ((u - x) / length, (v - y) / length);
        let (s, t) = (tip[0] * n as f64 - x, (1. - tip[1]) * n as f64 - y);
        let tip = [s * a + t * b, t * a - s * b];
        if !tip[0].is_finite() || !tip[1].is_finite() || tip[1].abs() < 1e-6 {
            return None;
        }
        Some(Self {
            origin: [x, y],
            tangent: [a, b],
            length,
            tip,
        })
    }

    fn nearest(&self, t: f64, n: usize) -> Option<(usize, f64)> {
        let [x, y] = self.origin;
        let [a, b] = self.tangent;
        let target = t * self.length;
        let mut score = f64::INFINITY;
        let mut best = None;
        let col = (x + target * a).floor() as isize;
        let row = (y + target * b).floor() as isize;
        for j in (row - 2).max(0)..=(row + 2).min(n as isize - 1) {
            for i in (col - 2).max(0)..=(col + 2).min(n as isize - 1) {
                let (dx, dy) = (i as f64 + 0.5 - x, j as f64 + 0.5 - y);
                let along = dx * a + dy * b;
                let depth = dy * a - dx * b;
                let weight = depth / self.tip[1];
                // Strict interior excludes shared fill-rule boundaries.
                if depth.abs() > 1.5
                    || !(0. < weight && weight < 1.)
                    || along <= 0.
                    || along >= self.length
                    || (along - target).abs() > 0.8
                {
                    continue;
                }
                let projected = along - weight * self.tip[0];
                if projected <= 0. || projected >= (1. - weight) * self.length {
                    continue;
                }
                let cost = (along - target).powi(2) + (depth.abs() - 0.75).powi(2);
                if cost < score {
                    score = cost;
                    best = Some((j as usize * n + i as usize, along / self.length));
                }
            }
        }
        best
    }
}

#[derive(Default)]
pub(super) struct Comparison {
    pub peak: Option<u8>,
    pub review: bool,
    pub count: usize,
    pub independent: usize,
    pub pixels: Vec<[usize; 2]>,
    last_independent: Option<[usize; 2]>,
    last: Option<[usize; 2]>,
    streak: usize,
}
impl Comparison {
    pub fn add(&mut self, frame: &Frame, pair: [usize; 2]) {
        self.add_delta(pair, delta(frame.color(pair[0]), frame.color(pair[1])));
    }
    fn add_delta(&mut self, pair: [usize; 2], d: u8) {
        // Keep the high-density side's colour changes even when the opposite
        // side maps several consecutive samples to a single texel.

        if d <= 48 {
            self.streak = 0;
        }
        if self.last == Some(pair) {
            return;
        }
        let fresh = self
            .last_independent
            .is_none_or(|p| p[0] != pair[0] && p[1] != pair[1]);
        self.last = Some(pair);
        self.peak = Some(self.peak.unwrap_or(0).max(d));
        self.count += 1;
        if fresh {
            self.last_independent = Some(pair);
            self.independent += 1;
        }
        if d > 48 {
            self.streak += 1;
        }
        self.review |= self.streak >= 3;
    }
}

// Locate pairs before requesting any high-resolution pixels. A failed probe
// breaks a run: sparse islands must not combine into a single warning.
pub(super) struct Sites {
    pairs: Vec<([usize; 2], bool)>,
    missing: &'static str,
}
impl Sites {
    fn empty(&self) -> bool {
        self.pairs.is_empty()
    }
    pub fn pixels(&self) -> impl Iterator<Item = usize> + '_ {
        self.pairs.iter().flat_map(|(p, _)| *p)
    }
    pub fn compare(self, frame: &Frame) -> Comparison {
        self.compare_with(|i| Some(frame.color(i)))
    }
    pub fn compare_with(self, color: impl Fn(usize) -> Option<super::Rgb>) -> Comparison {
        let mut result = Comparison::default();
        for ([x, y], gap) in self.pairs {
            let (Some(a), Some(b)) = (color(x), color(y)) else {
                result.streak = 0;
                continue;
            };
            let diff = delta(a, b);
            if gap {
                result.streak = 0;
            }
            if result.last.is_none_or(|p| p[0] != x && p[1] != y) {
                result.add_delta([x, y], diff);
                result.pixels.push([x, y]);
            } else if diff <= 48 {
                result.streak = 0;
            }
        }
        result
    }
}

// Request real 4K or 8K pixels only when geometry proves that a pair exists.
pub(super) fn plan(
    n: usize,
    edges: [Line; 2],
    tips: [[f64; 2]; 2],
) -> Result<(usize, Sites), &'static str> {
    let mut reason = "noInteriorPair";
    for side in [n, 4096, 8192] {
        let sites = sites(side, edges, tips).ok_or("invalidOrOutside")?;
        if !sites.empty() {
            return Ok((side, sites));
        }
        if sites.missing == "unaligned" {
            reason = sites.missing;
        }
    }
    Err(reason)
}

fn sites(n: usize, edges: [Line; 2], tips: [[f64; 2]; 2]) -> Option<Sites> {
    let a = Side::new(edges[0], tips[0], n)?;
    let b = Side::new(edges[1], tips[1], n)?;
    let length = a.length.max(b.length);
    let steps = (length.ceil() as usize).clamp(1, 512);
    let mut pairs = Vec::new();
    let (mut left, mut right) = (false, false);
    // Retain the original probes when possible. For unmatched seams also
    // search fractional positions, keeping the same 0.8 texel tolerance.
    for count in [steps, (steps * 4).clamp(8, 2048)] {
        let mut gap = false;
        for i in 0..count {
            let t = (i as f64 + 0.5) / count as f64;
            let (x, y) = (a.nearest(t, n), b.nearest(t, n));
            left |= x.is_some();
            right |= y.is_some();
            if let (Some((x, l)), Some((y, r))) = (x, y) {
                if (l - r).abs() * length <= 0.8 {
                    pairs.push(([x, y], gap));
                    gap = false;
                    continue;
                }
            }
            gap = true;
        }
        if !pairs.is_empty() {
            break;
        }
    }
    Some(Sites {
        pairs,
        missing: if left && right {
            "unaligned"
        } else {
            "noInteriorPair"
        },
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn dense_side_differences_are_not_dropped_or_double_counted() {
        let mut f = Frame {
            stride: super::super::PACK,
            n: 4,
            bytes: vec![0; 16 * super::super::PACK],
        };
        f.bytes[super::super::PACK..].fill(255);
        let mut c = Comparison::default();
        for _ in 0..4 {
            c.add(&f, [0, 1]);
        }
        assert_eq!(c.count, 1);
        assert!(!c.review);
        c.add(&f, [0, 2]);
        c.add(&f, [0, 3]);
        assert!(c.review);
        assert_eq!(c.independent, 1);
    }
    #[test]
    fn native_pairing_drops_incomplete_or_unowned_samples() {
        let sites = Sites {
            pairs: vec![([1, 2], false), ([3, 4], false), ([5, 6], false)],
            missing: "",
        };
        let comparison =
            sites.compare_with(|i| (i != 4).then_some([if i % 2 == 0 { 255 } else { 0 }; 3]));
        assert_eq!(comparison.count, 2);
        assert_eq!(comparison.peak, Some(255));
        assert!(!comparison.review);
        assert_eq!(comparison.pixels, [[1, 2], [5, 6]]);
    }
    #[test]
    fn thin_strips_only_compare_supported_interior_pixels() {
        let mut f = Frame {
            stride: super::super::PACK,
            n: 16,
            bytes: vec![0; 16 * 16 * super::super::PACK],
        };
        f.bytes[8 * 16 * super::super::PACK..].fill(255);
        let edges = [[0., 0., 0.5, 0.], [0., 1., 0.5, 1.]];
        let test = |h: f64| {
            sites(f.n, edges, [[0., 1. - h], [0., h]])
                .unwrap()
                .compare(&f)
        };
        assert!(test(0.075).review);
        assert_eq!(test(0.01).peak, None);
        let thin = [[0., 0.98], [0., 0.02]];
        assert!(sites(16, edges, thin).unwrap().empty());
        assert!(!sites(32, edges, thin).unwrap().empty());
        let one = test(0.036);
        assert_eq!(one.peak, Some(255));
        assert!(!one.review);
        assert!(sites(f.n, edges, [[0., 1.], [0., 0.]]).is_none());
        assert!(sites(f.n, [[0., 0., 1.1, 0.]; 2], [[0., 0.]; 2]).is_none());
    }
}
