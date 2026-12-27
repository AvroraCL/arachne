//! Local packing fallback. A stationary island's bounding box can hide usable
//! space inside a cutout or between rounded edges. Mark touched cells, not
//! just cell centres, so that the full user margin survives coarse sampling.
use super::{Chart, Placement, Uv};

const SIDE: usize = 1024;
const MAX_STRIPS: usize = 2_000_000;

// Pixel span of the triangle intersected with a horizontal strip. The extrema
// are vertices in the strip or edge crossings at one of its two boundaries.
fn span(tri: [Uv; 3], top: f64, bottom: f64) -> [f64; 2] {
    let mut left = f64::INFINITY;
    let mut right = f64::NEG_INFINITY;
    let mut add = |x: f64| {
        left = left.min(x);
        right = right.max(x);
    };
    for i in 0..3 {
        let [x, y] = tri[i];
        if (top..=bottom).contains(&y) {
            add(x);
        }
        let [u, v] = tri[(i + 1) % 3];
        for edge in [top, bottom] {
            if (y < edge && v > edge) || (y > edge && v < edge) {
                add(x + (u - x) * ((edge - y) / (v - y)));
            }
        }
    }
    [left, right]
}

pub(super) struct Grid {
    events: Vec<i32>,
    cols: usize,
    rows: usize,
    step: Uv,
    pad: f64,
    ceiling: f64,
}

impl Grid {
    pub(super) fn new(
        charts: &[Chart],
        fixed: &[Chart],
        coords: &[Vec<Uv>],
        size: Uv,
        pad: f64,
    ) -> Option<Self> {
        // Limit each search pass to 16M grid cells independent of chart
        // count. For large selections use coarser cells, never smaller margins.
        let side = SIDE.min((16 * SIDE * SIDE / charts.len()).isqrt().max(1));
        let [dx, dy] = size.map(|s| (s / side as f64).ceil());
        let cols = ((size[0] - 2. * pad) / dx) as usize;
        let rows = ((size[1] - 2. * pad) / dy) as usize;
        let mut events = vec![0_i32; rows * (cols + 1)];
        let mut budget = MAX_STRIPS;
        for c in fixed {
            for &f in &c.faces {
                // The inner grid begins one margin in from the tile boundary.
                let tri = [0, 1, 2].map(|i| {
                    let [x, y] = coords[c.part][3 * f + i];
                    [x * size[0] - pad, y * size[1] - pad]
                });
                let [a, b, c] = tri.map(|p| p[1]);
                let first = ((a.min(b).min(c) - pad) / dy).floor() as usize;
                let last = (((a.max(b).max(c) + pad) / dy).ceil() as usize).min(rows);
                budget = budget.checked_sub(last.saturating_sub(first).max(1))?;
                for row in first..last {
                    let y = dy * row as f64;
                    let [left, right] = span(tri, y - pad, y + dy + pad);
                    let begin = ((left - pad) / dx).floor() as usize;
                    let end = (((right + pad) / dx).ceil() as usize).min(cols);
                    if begin < end {
                        let base = row * (cols + 1);
                        events[base + begin] += 1;
                        events[base + end] -= 1;
                    }
                }
            }
        }
        Some(Self {
            events,
            cols,
            rows,
            step: [dx, dy],
            pad,
            ceiling: size[0].max(size[1]),
        })
    }

    // Signed row events let us unreserve exactly one chart during refinement.
    // Keep other charts and their margins in the grid throughout each query.
    fn mark(&mut self, chart: &Chart, pos: &Placement, scale: f64, sign: i32) {
        let [dx, dy] = self.step;
        let [mut w, mut h] = chart.size.map(|a| a * scale);
        if pos.turn {
            std::mem::swap(&mut w, &mut h);
        }
        let first = ((pos.y - 2. * self.pad) / dy).floor() as usize;
        let last = (((pos.y + h) / dy).ceil() as usize).min(self.rows);
        let begin = ((pos.x - 2. * self.pad) / dx).floor() as usize;
        let end = (((pos.x + w) / dx).ceil() as usize).min(self.cols);
        for row in first..last {
            let base = row * (self.cols + 1);
            self.events[base + begin] += sign;
            self.events[base + end] -= sign;
        }
    }

    pub(super) fn fit(
        &mut self,
        charts: &[Chart],
        rotate: bool,
        incumbent: f64,
    ) -> Option<(f64, Vec<Placement>)> {
        let mut scale = self.ceiling;
        let mut result = Vec::with_capacity(charts.len());
        let mut reserved = Vec::new();
        for (i, chart) in charts.iter().enumerate() {
            let Some((limit, pos)) = largest(
                &self.events,
                self.cols,
                self.step,
                self.pad,
                rotate,
                chart.size,
            ) else {
                break;
            };
            scale = scale.min(limit);
            if scale <= incumbent {
                break;
            }
            if i + 1 < charts.len() {
                self.mark(chart, &pos, scale, 1);
                reserved.push(scale);
            }
            result.push(pos);
        }
        for (i, scale) in reserved.into_iter().enumerate() {
            self.mark(&charts[i], &result[i], scale, -1);
        }
        (result.len() == charts.len()).then_some((scale, result))
    }

    // The common scale constrains even tiny neighbours when one long strip
    // cannot fit. Grow each chart independently only if there is actual room.
    // No chart loses density relative to the best uniform solution.
    pub(super) fn recover(
        mut self,
        charts: &[Chart],
        placements: &mut [Placement],
        rotate: bool,
        base: f64,
    ) -> Vec<f64> {
        for (chart, pos) in charts.iter().zip(placements.iter()) {
            self.mark(chart, pos, base, 1);
        }
        let mut scales = vec![base; charts.len()];
        for (i, (chart, pos)) in charts.iter().zip(placements.iter_mut()).enumerate() {
            self.mark(chart, pos, base, -1);
            if let Some((scale, candidate)) = largest(
                &self.events,
                self.cols,
                self.step,
                self.pad,
                rotate,
                chart.size,
            ) {
                if scale > base * 1.001 {
                    scales[i] = scale.min(self.ceiling);
                    *pos = candidate;
                }
            }
            self.mark(chart, pos, scales[i], 1);
        }
        scales
    }
}

fn largest(
    events: &[i32],
    cols: usize,
    [dx, dy]: Uv,
    pad: f64,
    rotate: bool,
    [w, h]: Uv,
) -> Option<(f64, Placement)> {
    if !(w > 0. && h > 0.) {
        return None;
    }
    // Prefix-sum the row events and sweep maximal empty rectangles with a
    // monotone histogram. O(cells + strips), without generating a bitmap per
    // candidate placement. The final column is a sentinel of height zero.
    let mut heights = vec![0_usize; cols + 1];
    let mut stack: Vec<(usize, usize)> = Vec::with_capacity(cols + 1);
    let mut best = None;
    for (row, line) in events.chunks_exact(cols + 1).enumerate() {
        let mut occupied = 0;
        stack.clear();
        for (x, &delta) in line.iter().enumerate() {
            occupied += delta;
            heights[x] = if occupied == 0 && x < cols {
                heights[x] + 1
            } else {
                0
            };
            let mut left = x;
            while let Some(&(start, height)) = stack.last() {
                if height <= heights[x] {
                    break;
                }
                stack.pop();
                left = start;
                let width_px = (x - start) as f64 * dx;
                let height_px = height as f64 * dy;
                let straight = (width_px / w).min(height_px / h);
                let turned = if rotate {
                    (width_px / h).min(height_px / w)
                } else {
                    0.
                };
                let scale = straight.max(turned);
                if best.as_ref().is_none_or(|&(old, _)| scale > old) {
                    let pos = Placement {
                        x: pad + start as f64 * dx,
                        y: pad + (row + 1 - height) as f64 * dy,
                        turn: turned > straight,
                    };
                    best = Some((scale, pos));
                }
            }
            if heights[x] > 0 && stack.last().is_none_or(|&(_, h)| h < heights[x]) {
                stack.push((left, heights[x]));
            }
        }
    }
    best
}
