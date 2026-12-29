use super::{
    fields::{cross, dot},
    Point, Result,
};
use serde::Deserialize;
use serde_json::{json, Value};
#[derive(Deserialize)]
pub(super) struct Path {
    points: Vec<Point>,
    #[serde(default)]
    bezier: bool,
    #[serde(default)]
    count: usize,
    #[serde(default)]
    profile: Option<Profile>,
    #[serde(default)]
    budget: usize,
}
#[derive(Deserialize)]
struct Profile {
    width: f64,
    height: f64,
    sides: usize,
    rectangle: bool,
    roll: f64,
}
fn sub(a: Point, b: Point) -> Point {
    std::array::from_fn(|i| a[i] - b[i])
}
fn unit(a: Point) -> Result<Point> {
    let len = dot(a, a).sqrt();
    if len < 1e-9 || !len.is_finite() {
        return Err("曲线存在重合点或折返");
    }
    Ok(a.map(|v| v / len))
}
fn resample(points: &[Point], count: usize) -> Result<Vec<Point>> {
    let mut distance = vec![0.];
    for pair in points.windows(2) {
        let delta = sub(pair[0], pair[1]);
        let len = dot(delta, delta).sqrt();
        if len < 1e-9 {
            return Err("请移除相邻的重复控制点");
        }
        distance.push(distance.last().unwrap() + len);
    }
    if count == 0 {
        return Ok(points.to_vec());
    }
    let total = *distance.last().unwrap();
    let mut cursor = 1;
    Ok((0..count)
        .map(|i| {
            let s = i as f64 / (count - 1) as f64 * total;
            while cursor + 1 < points.len() && s > distance[cursor] {
                cursor += 1;
            }
            let a = cursor - 1;
            let t = (s - distance[a]) / (distance[cursor] - distance[a]);
            std::array::from_fn(|k| points[a][k] * (1. - t) + points[cursor][k] * t)
        })
        .collect())
}
pub(super) fn evaluate(
    Path {
        mut points,
        bezier,
        count,
        profile,
        budget,
    }: Path,
) -> Result<Value> {
    if !(2..=65536).contains(&points.len())
        || count == 1
        || count > 65536
        || points.iter().flatten().any(|x| x.abs() > 1e7)
    {
        return Err("曲线点数或坐标超出范围");
    }
    if bezier {
        let [a, b, c, d] = points[..] else {
            return Err("三次贝塞尔曲线需要 4 个控制点");
        };
        points = (0..=256)
            .map(|i| {
                let t = i as f64 / 256.;
                let s = 1. - t;
                std::array::from_fn(|k| {
                    s * s * s * a[k]
                        + 3. * s * s * t * b[k]
                        + 3. * s * t * t * c[k]
                        + t * t * t * d[k]
                })
            })
            .collect();
    }
    let points = resample(&points, count)?;
    let mut frames = Vec::new();
    let mut previous: Option<(Point, Point)> = None;
    let mut rings = Vec::new();
    for (i, &p) in points.iter().enumerate() {
        let t = unit(sub(
            points[(i + 1).min(points.len() - 1)],
            points[i.saturating_sub(1)],
        ))?;
        // Parallel transport avoids a roll discontinuity when the path crosses vertical.
        let x = if let Some((old, x)) = previous {
            let k = cross(old, t);
            let d = 1. + dot(old, t);
            if d < 1e-9 {
                return Err("曲线在相邻采样点折返");
            }
            let a = cross(k, x);
            let b = cross(k, a);
            unit(std::array::from_fn(|j| x[j] + a[j] + b[j] / d))?
        } else {
            unit(cross(
                if t[2].abs() < 0.99 {
                    [0., 0., 1.]
                } else {
                    [0., 1., 0.]
                },
                t,
            ))?
        };
        previous = Some((t, x));
        let y = unit(cross(t, x))?;
        frames.push([p, x, y, t]);
        if let Some(ref profile) = profile {
            let Profile {
                width,
                height,
                sides,
                rectangle,
                roll,
            } = *profile;
            let n = if rectangle { 4 } else { sides };
            if !(3..=256).contains(&n)
                || width <= 0.
                || height <= 0.
                || points.len() > budget.min(2_000_000) / n
            {
                return Err("曲线截面无效或超过网格预算");
            }
            let (s, c) = roll.to_radians().sin_cos();
            let ring: Vec<Point> = (0..n)
                .map(|j| {
                    let (a, b) = if rectangle {
                        [(-1., -1.), (1., -1.), (1., 1.), (-1., 1.)][j]
                    } else {
                        let (sn, cs) = (std::f64::consts::TAU * j as f64 / n as f64).sin_cos();
                        (cs, sn)
                    };
                    let u = width * a * 0.5;
                    let v = height * b * 0.5;
                    std::array::from_fn(|k| p[k] + (c * u - s * v) * x[k] + (s * u + c * v) * y[k])
                })
                .collect();
            rings.push(ring);
        }
    }
    Ok(json!({"frames":frames,"rings":rings}))
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn uniform_sampling_and_frames() {
        let path = Path {
            points: vec![[0., 0., 0.], [0., 0., 1.], [0., 0., 10.]],
            count: 6,
            bezier: false,
            profile: None,
            budget: 0,
        };
        let p = evaluate(path).unwrap();
        assert_eq!(p["frames"][2][0][2], 4.);
        assert!(resample(&[[0.; 3]; 2], 4).is_err());
    }
}
