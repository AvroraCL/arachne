//! Arc-length stamping. Sources are keyed by stamp number, never by pointer
//! event frequency or preview redraws. Outputs are [x,y,radians,size,tint,rough,height].
use serde::Deserialize;
use std::f64::consts::TAU;

#[derive(Deserialize)]
struct Path {
    points: Vec<[f64; 2]>,
    step: f64,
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
        || p.nodes.len() > 16
        || p.nodes
            .iter()
            .any(|n| n.gain.abs() > 1. || !(1.0..=4096.).contains(&n.period))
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
        let mut out = [x, y, heading + p.angle.to_radians(), 1., 0., 0.45, 0.8];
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
    Ok(result)
}
