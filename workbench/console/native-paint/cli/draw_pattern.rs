//! Compile repeating artwork to a single ordinary UV mask, shared by draw and studio.
use super::{bands, Bounds, Point, Result};
use serde::Deserialize;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Array {
    count: usize,
    step: Point,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Grid {
    rect: Bounds,
    columns: usize,
    rows: usize,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(super) struct Clock {
    twelve_deg: f64,
    clockwise_sign: i8,
}

#[derive(Deserialize)]
#[serde(untagged, deny_unknown_fields)]
pub(super) enum Ticks {
    Line {
        from: Point,
        to: Point,
        count: usize,
        length: f64,
    },
    Arc {
        center: Point,
        inner: f64,
        outer: f64,
        start: f64,
        end: f64,
        count: usize,
        clock: Option<Clock>,
    },
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Wave {
    rect: Bounds,
    cycles: f64,
    #[serde(default)]
    phase: f64,
}

type Rings = Vec<Vec<Point>>;

fn rect([x, y, r, b]: Bounds) -> Result<[f64; 4]> {
    if !super::valid_bounds([x, y, r, b]) {
        return Err("需要有效的局部 rect 范围".into());
    }
    Ok([x, y, r, b])
}

impl Array {
    pub(super) fn repeat(self, source: Rings, [w, h]: Point) -> Result<Rings> {
        let [dx, dy] = self.step;
        if !(2..=64).contains(&self.count)
            || dx.hypot(dy) == 0.
            || source.len() * self.count > 64
            || source.iter().map(Vec::len).sum::<usize>() * self.count > 2048
        {
            return Err("阵列需要非零 step，2–64 次，最多 64 个轮廓、2048 个点".into());
        }
        let mut result = Vec::new();
        for i in 0..self.count {
            let n = i as f64;
            for ring in &source {
                result.push(
                    ring.iter()
                        .map(|[x, y]| [x + n * dx * w, y + n * dy * h])
                        .collect(),
                );
            }
        }
        Ok(result)
    }
}

pub(super) fn pattern(
    ticks: Option<Ticks>,
    grid: Option<Grid>,
    wave: Option<Wave>,
    width: f64,
    map: impl Fn(Point) -> Point,
) -> Result<Rings> {
    if width <= 0. {
        return Err("刻度、网格和波形需要 width".into());
    }
    let mut rings = vec![];
    let mut line = |a, b| -> Result<()> {
        rings.extend(bands(&[map(a), map(b)], width)?);
        Ok(())
    };
    match (ticks, grid, wave) {
        (
            Some(Ticks::Line {
                from: [x, y],
                to: [u, v],
                count,
                length,
            }),
            None,
            None,
        ) => {
            let (dx, dy) = (u - x, v - y);
            let span = dx.hypot(dy);
            if !(2..=64).contains(&count) || span == 0. || length == 0. {
                return Err("直线刻度需要不同的起止点、2–64 条及非零 length".into());
            }
            for i in 0..count {
                let t = i as f64 / (count - 1) as f64;
                let (a, b) = (x + t * dx, y + t * dy);
                line([a, b], [a - length * dy / span, b + length * dx / span])?;
            }
        }
        (
            Some(Ticks::Arc {
                center: [x, y],
                inner,
                outer,
                start,
                end,
                count,
                clock,
            }),
            None,
            None,
        ) => {
            let clock = clock.unwrap_or(Clock {
                twelve_deg: -90.,
                clockwise_sign: 1,
            });
            let arc = end - start;
            if !(1..=64).contains(&count)
                || inner < 0.
                || inner >= outer
                || arc.abs() > 360.
                || (count > 1 && arc == 0.)
                || !matches!(clock.clockwise_sign, -1 | 1)
            {
                return Err("径向刻度需要 1–64 条，0 ≤ inner < outer，角度跨度不超过 360°".into());
            }
            // A full circle must not emit the first mark twice.
            let intervals = if arc.abs() == 360. {
                count
            } else {
                (count - 1).max(1)
            };
            for i in 0..count {
                let degrees = start + arc * i as f64 / intervals as f64;
                let (sin, cos) = (clock.twelve_deg + f64::from(clock.clockwise_sign) * degrees)
                    .to_radians()
                    .sin_cos();
                line(
                    [x + inner * cos, y + inner * sin],
                    [x + outer * cos, y + outer * sin],
                )?;
            }
        }
        (
            None,
            Some(Grid {
                rect: box_,
                columns,
                rows,
            }),
            None,
        ) => {
            let [x, y, u, v] = rect(box_)?;
            if !(1..=61).contains(&columns) || !(1..=61).contains(&rows) || columns + rows > 62 {
                return Err("网格行列均须为正数，合计最多 62".into());
            }
            for i in 0..=columns {
                let a = x + (u - x) * i as f64 / columns as f64;
                line([a, y], [a, v])?;
            }
            for j in 0..=rows {
                let b = y + (v - y) * j as f64 / rows as f64;
                line([x, b], [u, b])?;
            }
        }
        (
            None,
            None,
            Some(Wave {
                rect: box_,
                cycles,
                phase,
            }),
        ) => {
            let [x, y, u, v] = rect(box_)?;
            if cycles <= 0. || cycles > 8. {
                return Err("正弦波 cycles 应在 (0,8]".into());
            }
            let mut ring = Vec::with_capacity(242);
            for i in 0..=120 {
                let t = i as f64 / 120.;
                let [a, b] = map([
                    x + (u - x) * t,
                    (v + y) * 0.5
                        - (v - y)
                            * 0.5
                            * (std::f64::consts::TAU * cycles * t + phase.to_radians()).sin(),
                ]);
                ring.push([a, b - width / 2.]);
            }
            ring.extend(
                (0..=120)
                    .rev()
                    .map(|i| [ring[i][0], ring[i][1] + width])
                    .collect::<Vec<_>>(),
            );
            rings.push(ring);
        }
        _ => return Err("ticks、grid 和 waveform 只能选一项".into()),
    }
    if rings.iter().flatten().flatten().any(|x| !x.is_finite()) {
        return Err("图形坐标无效".into());
    }
    Ok(rings)
}
