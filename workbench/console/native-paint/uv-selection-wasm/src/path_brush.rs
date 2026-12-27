//! Arc-length stamping. Sources are keyed by stamp number, never by pointer
//! event frequency or preview redraws. Outputs are [x,y,radians,size,tint,rough,height].
use serde::Deserialize;
use std::f64::consts::TAU;

#[derive(Deserialize)]
struct Path {
    points: Vec<[f64; 2]>,
    step: f64,
    diameter: Option<f64>,
    shape: Option<String>,
    spread: Option<f64>,
    gravity: Option<f64>,

    angle: f64,
    #[serde(default)]
    seed: u32,
    #[serde(default)]
    nodes: Vec<Node>,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
enum Signal {
    Random,
    Wave,
    Ramp,
    Alternating,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
enum Target {
    Angle,
    Size,
    Tint,
    Roughness,
    Height,
}
#[derive(Deserialize)]
struct Node {
    source: Signal,
    target: Target,
    gain: f64,
    period: f64,
}

fn valid_nodes(nodes: &[Node]) -> bool {
    nodes.len() <= 16
        && nodes
            .iter()
            .all(|n| n.gain.abs() <= 1. && (1.0..=4096.).contains(&n.period))
}

pub(super) fn valid_links(value: &serde_json::Value) -> bool {
    value.as_array().is_some_and(|nodes| nodes.len() <= 16)
        && Vec::<Node>::deserialize(value).is_ok_and(|nodes| valid_nodes(&nodes))
}

fn random(mut n: u32) -> f64 {
    n ^= n >> 16;
    n = n.wrapping_mul(0x7feb352d);
    n ^= n >> 15;
    n = n.wrapping_mul(0x846ca68b);
    (n ^ (n >> 16)) as f64 / u32::MAX as f64
}
pub fn plan(bytes: &[u8]) -> Result<Vec<[f64; 7]>, &'static str> {
    const INVALID: &str = "路径笔刷参数无效";
    let p: Path = serde_json::from_slice(bytes).map_err(|_| INVALID)?;
    if !(1..=32768).contains(&p.points.len())
        || !(1.0..=8192.).contains(&p.step)
        || p.angle.abs() > 360.
        || !valid_nodes(&p.nodes)
        || p.points.iter().flatten().any(|x| x.abs() > 65536.)
    {
        return Err(INVALID);
    }
    let len = |s: &[[f64; 2]]| (s[1][0] - s[0][0]).hypot(s[1][1] - s[0][1]);
    let length: f64 = p.points.windows(2).map(len).sum();
    if length / p.step >= 8192. {
        return Err("路径印章过多，请增大间距");
    }
    let mut result = Vec::new();
    let stamp = |[x, y]: [f64; 2], heading: f64, i: usize| {
        let mut out = [
            x,
            y,
            (if matches!(p.shape.as_deref(), Some("flow" | "rain" | "mud")) {
                0.
            } else {
                heading
            }) + p.angle.to_radians(),
            1.,
            0.,
            0.45,
            0.8,
        ];
        for (k, n) in p.nodes.iter().enumerate() {
            let t = match n.source {
                Signal::Random => {
                    random(p.seed ^ (i as u32) ^ ((k as u32 + 1).wrapping_mul(0x9e3779b9)))
                }
                Signal::Wave => 0.5 - 0.5 * (TAU * i as f64 / n.period).cos(),
                Signal::Ramp => i as f64 * p.step / length.max(1.),
                Signal::Alternating => (i % 2) as f64,
            };
            let v = (t * 2. - 1.) * n.gain;
            match n.target {
                Target::Angle => out[2] += v * TAU / 2.,
                Target::Size => out[3] *= 1. + v,
                Target::Tint => out[4] += if n.gain < 0. { 1. - t } else { t } * n.gain.abs(),
                Target::Roughness => out[5] += v * 0.5,
                Target::Height => out[6] += v * 0.5,
            }
        }
        out[3] = out[3].clamp(0.1, 2.);
        for v in &mut out[4..] {
            *v = v.clamp(0., 1.);
        }
        out
    };
    let mut distance = 0.;
    for s in p.points.windows(2) {
        let d = len(s);
        if d < 1e-8 {
            continue;
        }
        let [dx, dy] = [s[1][0] - s[0][0], s[1][1] - s[0][1]];
        while (result.len() as f64) * p.step <= distance + d {
            let t = (result.len() as f64 * p.step - distance) / d;
            result.push(stamp(
                [s[0][0] + t * dx, s[0][1] + t * dy],
                dy.atan2(dx),
                result.len(),
            ));
        }
        distance += d;
    }
    if result.is_empty() {
        result.push(stamp(p.points[0], 0., 0))
    }
    match p.shape.as_deref() {
        Some(kind @ ("rain" | "mud" | "flow")) => particles(&p, kind, &result),
        _ => Ok(result),
    }
}

// Screen-space gravity is independent of stroke direction. Project these dabs
// once with the existing visibility pass, including the tails outside the path.
fn particles(p: &Path, kind: &str, origins: &[[f64; 7]]) -> Result<Vec<[f64; 7]>, &'static str> {
    let d = p.diameter.unwrap_or_default();
    let g = p.gravity.unwrap_or(100.) / 100.;
    let spread = p.spread.unwrap_or(100.) / 100.;
    if !(0.01..=8192.).contains(&d) || !(0.0..=4.).contains(&g) || !(0.0..=4.).contains(&spread) {
        return Err("粒子参数无效");
    }
    let mut out = Vec::new();
    for (i, origin) in origins.iter().enumerate() {
        let [x, y, a, scale, ..] = *origin;
        let (sin, cos) = a.sin_cos();
        let rand = |j: u32| random(p.seed ^ ((i as u32 + 1) * 1024 + j).wrapping_mul(0x9e3779b9));
        let mut dab = |u: f64, v: f64, w: f64| {
            let mut s = *origin;
            s[0] = x + d * scale * (u * cos - v * sin);
            s[1] = y + d * scale * (v * cos + u * sin);
            s[3] = w * scale;
            out.push(s);
        };
        if kind == "mud" {
            dab(0., 0., 0.24 + rand(0) * 0.36);
            for j in 1..=24 {
                let (vx, vy) = (TAU * rand(j * 3)).sin_cos();
                let t = rand(j * 3 + 1).powi(2);
                dab(
                    vx * t * spread,
                    vy * t * spread + 0.6 * g * t * t,
                    (0.04 + rand(j * 3 + 2) * 0.16) * (1. - 0.67 * t),
                );
            }
        } else {
            let rain = kind == "rain";
            let length = g * (0.18 + rand(1).powi(2) * if rain { 1.4 } else { 2.6 });
            let width = if rain { 0.045 } else { 0.14 } * (0.75 + rand(2) * 0.5);
            let offset = spread * (rand(3) - 0.5);
            let phase = rand(4) * TAU;
            let steps = (length / (width * 0.32)).ceil().max(1.) as u32;
            for j in 0..=steps {
                let t = j as f64 / steps as f64;
                let v = length * t;
                let u = offset
                    + spread
                        * if rain {
                            0.022 * v * phase.cos()
                        } else {
                            0.072 * ((phase + v * 3.).sin() - phase.sin())
                        };
                let w = if j == steps {
                    1.65
                } else {
                    0.65 + 0.35 * (TAU * t).cos().abs()
                };
                dab(u, v, w * width);
            }
        }
        if out.len() > 32768 {
            return Err("粒子过多，请增大间距或缩短路径");
        }
    }
    Ok(out)
}
