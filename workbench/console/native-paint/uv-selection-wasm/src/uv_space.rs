//! Keep stationary islands in place. For a partial pack use maximal empty
//! rectangles so that gaps above, below and between locked charts are usable.
use super::uv_atlas::{Chart, Placement};

#[derive(Clone, Copy)]
struct Rect {
    l: f64,
    t: f64,
    r: f64,
    b: f64,
}
impl Rect {
    fn contains(self, other: Self) -> bool {
        self.l <= other.l && self.r >= other.r && self.t <= other.t && self.b >= other.b
    }
    fn width(self) -> f64 {
        self.r - self.l
    }
    fn height(self) -> f64 {
        self.b - self.t
    }
}
pub(super) struct Space(Vec<Rect>);
impl Space {
    pub(super) fn reserve(stationary: &[Chart], pad: f64, size: [f64; 2], exact: bool) -> Option<Self> {
        let mut room = Self(vec![Rect {
            l: pad,
            t: pad,
            r: size[0],
            b: size[1],
        }]);
        for chart in stationary {
            let [x, y] = [chart.min[0] * size[0], chart.min[1] * size[1]];
            let [w, h] = [chart.size[0] * size[0], chart.size[1] * size[1]];
            // The compatibility pass rounds outward to whole texels. Rounding
            // both neighbors can consume nearly two extra pixels in a slot.
            let cut = if exact {
                Rect { l: x, t: y, r: x + w + pad, b: y + h + pad }
            } else {
                Rect { l: x.floor(), t: y.floor(), r: (x + w).ceil() + pad, b: (y + h).ceil() + pad }
            };
            room.subtract(cut, pad)?;
        }
        Some(room)
    }
    fn subtract(&mut self, cut: Rect, pad: f64) -> Option<()> {
        let mut fragments = Vec::new();
        self.0.retain(|&r| {
            if cut.r <= r.l || r.r <= cut.l || cut.b <= r.t || r.b <= cut.t {
                return true;
            }
            for part in [
                Rect { r: cut.l, ..r },
                Rect { l: cut.r, ..r },
                Rect { b: cut.t, ..r },
                Rect { t: cut.b, ..r },
            ] {
                if part.width() > pad && part.height() > pad {
                    fragments.push(part);
                }
            }
            false
        });
        for rect in fragments {
            if self.0.iter().any(|r| r.contains(rect)) {
                continue;
            }
            self.0.retain(|r| !rect.contains(*r));
            self.0.push(rect);
        }
        // Fall back to the full-atlas packer via the UI on highly fragmented UVs.
        (self.0.len() <= 4096).then_some(())
    }
    pub(super) fn pack<'a>(
        &self,
        charts: impl ExactSizeIterator<Item = &'a Chart>,
        scale: f64,
        pad: f64,
        rotate: bool,
        anchor: Option<(f64, bool)>,
    ) -> Option<Vec<Placement>> {
        let mut space = Self(self.0.clone());
        let mut placed = Vec::with_capacity(charts.len());
        for chart in charts {
            let [width, height] = chart.size.map(|x| {
                let span = x * scale;
                if anchor.is_some() {
                    span.max(1.) + pad
                } else {
                    span.ceil().max(1.) + pad
                }
            });
            let mut best = None;
            for rect in &space.0 {
                for turn in [false, true] {
                    if turn && (!rotate || width == height) {
                        continue;
                    }
                    let (w, h) = if turn {
                        (height, width)
                    } else {
                        (width, height)
                    };
                    let (a, b) = (rect.width() - w, rect.height() - h);
                    if a < 0. || b < 0. {
                        continue;
                    }
                    // On a partial repack a small chart can steal another's
                    // only slot. Try each original home before shrinking.
                    let (x, y, cost) = if let Some((side, tighten)) = anchor {
                        let [u, v] = chart.min.map(|value| value * side);
                        let x = u.clamp(rect.l, rect.l + a);
                        let y = v.clamp(rect.t, rect.t + b);
                        (
                            if tighten { rect.l } else { x },
                            if tighten { rect.t } else { y },
                            (x - u).abs() + (y - v).abs() + if turn { pad } else { 0. },
                        )
                    } else {
                        (rect.l, rect.t, 0.)
                    };
                    let score = (cost, a.min(b), a.max(b), y, x, turn, w, h);
                    if best.is_none_or(|old| score < old) {
                        best = Some(score);
                    }
                }
            }
            let (_, _, _, y, x, turn, w, h) = best?;
            placed.push(Placement { x, y, turn });
            space.subtract(
                Rect {
                    l: x,
                    t: y,
                    r: x + w,
                    b: y + h,
                },
                pad,
            )?;
        }
        Some(placed)
    }
}

// Skyline placement cannot use cavities under an overhanging rectangle.
// Reuse the partial packer's empty-rectangle index for modest full layouts,
// trying the long-side order and an alternative biased toward bulkier charts.
// The skyline scale is a lower bound throughout. No change for equal fits.
pub(super) fn improve_skyline(
    charts: &[Chart],
    size: [f64; 2],
    pad: f64,
    rotate: bool,
    keep_size: bool,
    baseline: f64,
) -> Option<(f64, Vec<Placement>)> {
    if !(2..=256).contains(&charts.len()) || keep_size && baseline > 0. {
        return None;
    }
    let mut area = 0.;
    let mut border = 0.;
    for c in charts {
        area += c.size[0] * c.size[1];
        border += pad * (c.size[0] + c.size[1]);
    }
    // Sum of padded rectangle areas is a hard bound on usable scale:
    // sum((w*s+pad)*(h*s+pad)) <= (width-pad)*(height-pad).
    let capacity = (size[0] - pad) * (size[1] - pad) - pad * pad * charts.len() as f64;
    if capacity <= 0. {
        return None;
    }
    let bound = 2. * capacity / (border + (border * border + 4. * area * capacity).sqrt());
    let original = size[0].max(size[1]);
    if keep_size && bound < original * (1. - 1e-12) {
        return None;
    }
    let space = Space::reserve(&[], pad, size, false)?;
    let mut floor = baseline;
    let mut best = None;
    let mut order: Vec<_> = (0..charts.len()).collect();
    for bulky_first in [false, true] {
        if bulky_first {
            let score = |i: usize| {
                let [w, h] = charts[i].size;
                w + h + w.min(h)
            };
            order.sort_by(|&a, &b| score(b).total_cmp(&score(a)));
            if order.iter().copied().eq(0..charts.len()) {
                break;
            }
        }
        let mut ceiling = bound;
        for _ in 0..if keep_size { 1 } else { 10 } {
            if !keep_size && ceiling <= floor * 1.0001 {
                break;
            }
            let scale = if keep_size {
                original
            } else {
                (floor + ceiling) * 0.5
            };
            if let Some(placed) =
                space.pack(order.iter().map(|&i| &charts[i]), scale, pad, rotate, None)
            {
                let mut restored = vec![placed[0]; placed.len()];
                for (&index, p) in order.iter().zip(placed) {
                    restored[index] = p;
                }
                if keep_size {
                    return Some((scale, restored));
                }
                floor = scale;
                best = Some((scale, restored));
            } else {
                ceiling = scale;
            }
        }
    }
    best
}

// A carefully laid out sheet can beat both greedy packers. Preserve at
// least one separating axis per pair and tighten the same layout before
// trying to reorder it. The two dependency graphs run left-to-right and
// top-to-bottom, so a single pass per axis yields the shortest feasible span.
pub(super) fn compact_existing(
    charts: &[Chart],
    size: [f64; 2],
    pad: f64,
    keep_size: bool,
    baseline: f64,
) -> Option<(f64, Vec<Placement>)> {
    if !(2..=256).contains(&charts.len()) {
        return None;
    }
    let mut previous = vec![[Vec::new(), Vec::new()]; charts.len()];
    let mut upper = f64::INFINITY;
    let original = size[0].max(size[1]);
    for (i, a) in charts.iter().enumerate() {
        for k in 0..2 {
            if a.size[k] <= 0. {
                return None;
            }
            upper = upper.min((size[k] - 2. * pad) / a.size[k]);
        }
        for (j, b) in charts[..i].iter().enumerate() {
            let delta = [0, 1]
                .map(|k| (a.min[k] - b.min[k] - b.size[k]).max(b.min[k] - a.min[k] - a.size[k]));
            let axis = usize::from(delta[1] > delta[0]);
            if delta[axis] < 0. {
                return None;
            }
            if a.min[axis] > b.min[axis] {
                previous[i][axis].push(j);
            } else {
                previous[j][axis].push(i);
            }
        }
    }
    let order = [0, 1].map(|k| {
        let mut ids: Vec<_> = (0..charts.len()).collect();
        ids.sort_by(|&i, &j| charts[i].min[k].total_cmp(&charts[j].min[k]));
        ids
    });
    let fit = |scale: f64| -> Option<Vec<Placement>> {
        let mut points = vec![[0.; 2]; charts.len()];
        let mut ends = vec![0.; charts.len()];
        for k in 0..2 {
            for &i in &order[k] {
                let start = previous[i][k].iter().fold(pad, |a, &j| a.max(ends[j]));
                points[i][k] = start;
                ends[i] = start + (charts[i].size[k] * scale).ceil() + pad;
                if ends[i] > size[k] {
                    return None;
                }
            }
        }
        Some(
            points
                .into_iter()
                .map(|[x, y]| Placement { x, y, turn: false })
                .collect(),
        )
    };
    if keep_size {
        return fit(original).map(|positions| (original, positions));
    }
    let mut lower = baseline;
    let mut result = None;
    for _ in 0..16 {
        if upper <= lower * 1.00001 {
            break;
        }
        let scale = (upper + lower) * 0.5;
        if let Some(positions) = fit(scale) {
            lower = scale;
            result = Some((scale, positions));
        } else {
            upper = scale;
        }
    }
    result
}
