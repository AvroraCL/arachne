// Compact instance transforms. Realization happens once, at the mesh boundary.
use serde::{Deserialize, Serialize};

#[derive(Deserialize)]
#[serde(tag = "type", rename_all = "camelCase", deny_unknown_fields)]
enum Node {
    Line {
        count: usize,
        x: f64,
        y: f64,
        z: f64,
    },
    Ring {
        count: usize,
        radius: f64,
    },
    Scatter {
        count: usize,
        seed: u32,
    },
    Transform {
        x: f64,
        y: f64,
        z: f64,
        angle: f64,
        scale: f64,
    },
    Randomize {
        seed: u32,
        angle: f64,
        scale: f64,
    },
}
#[derive(Deserialize)]
pub(super) struct Request {
    nodes: Vec<Node>,
    budget: usize,
    #[serde(default)]
    pub(super) triangles: Vec<[[f64; 3]; 3]>,
}
pub(super) fn random(seed: &mut u32) -> f64 {
    *seed = seed.wrapping_mul(1664525).wrapping_add(1013904223);
    f64::from(*seed) / 4294967296.
}
fn surface(tris: &[[[f64; 3]; 3]]) -> Result<Vec<f64>, &'static str> {
    let mut area = 0.;
    let mut cdf = Vec::with_capacity(tris.len());
    for &[a, b, c] in tris {
        let cross =
            |i: usize, j: usize| (b[i] - a[i]) * (c[j] - a[j]) - (b[j] - a[j]) * (c[i] - a[i]);
        area += cross(0, 1).hypot(cross(1, 2)).hypot(cross(2, 0));
        cdf.push(area);
    }
    if !area.is_finite() || area <= 0. {
        return Err("散布表面没有有效面积");
    }
    Ok(cdf)
}
pub(super) fn evaluate(
    Request {
        nodes,
        budget,
        triangles,
    }: Request,
) -> Result<Vec<[f64; 5]>, &'static str> {
    if nodes.is_empty() || nodes.len() > 128 {
        return Err("请使用 1 至 128 个几何节点");
    }
    let mut instances = vec![[0., 0., 0., 0., 1.]];
    for node in nodes {
        let count = match node {
            Node::Line { count, .. } | Node::Ring { count, .. } | Node::Scatter { count, .. } => {
                count
            }
            _ => 1,
        };
        if count == 0 || count > budget.min(1_000_000) / instances.len() {
            return Err("实例数量超出可用面数或内存预算");
        }
        let cdf = if matches!(node, Node::Scatter { .. }) {
            surface(&triangles)?
        } else {
            Vec::new()
        };
        let mut rng = match node {
            Node::Scatter { seed, .. } | Node::Randomize { seed, .. } => seed,
            _ => 0,
        };
        let mut output = Vec::with_capacity(instances.len() * count);
        for &[x, y, z, turn, size] in &instances {
            for i in 0..count {
                let (mut dx, mut dy, mut dz, mut rot, mut factor) = (0., 0., 0., 0., 1.);
                match node {
                    Node::Line { x, y, z, .. } => {
                        let step = i as f64 / 1000.;
                        (dx, dy, dz) = (step * x, step * z, -step * y);
                    }
                    Node::Ring { radius, .. } => {
                        rot = std::f64::consts::TAU * i as f64 / count as f64;
                        dx = radius * rot.cos() / 1000.;
                        dz = -radius * rot.sin() / 1000.;
                    }
                    Node::Transform {
                        x,
                        y,
                        z,
                        angle,
                        scale,
                    } => {
                        (dx, dy, dz, rot, factor) =
                            (x / 1000., z / 1000., -y / 1000., angle.to_radians(), scale);
                    }
                    Node::Randomize { angle, scale, .. } => {
                        if !(0.0..1.0).contains(&scale) {
                            return Err("随机缩放变化应小于 1");
                        }
                        rot = (random(&mut rng) * 2. - 1.) * angle.to_radians();
                        factor = 1. + (random(&mut rng) * 2. - 1.) * scale;
                    }
                    Node::Scatter { .. } => {
                        let r = random(&mut rng) * cdf[cdf.len() - 1];
                        let [a, b, c] =
                            triangles[cdf.partition_point(|&w| w <= r).min(cdf.len() - 1)];
                        let u = random(&mut rng).sqrt();
                        let v = random(&mut rng);
                        let point = |k: usize| a[k] * (1. - u) + u * ((1. - v) * b[k] + v * c[k]);
                        (dx, dy, dz) = (point(0), point(1), point(2));
                    }
                }
                let (s, c) = rot.sin_cos();
                let m = [
                    (x * c + z * s) * factor + dx,
                    y * factor + dy,
                    (z * c - x * s) * factor + dz,
                    turn + rot,
                    size * factor,
                ];
                if m[4] <= 0. || m.iter().any(|v| !v.is_finite() || v.abs() > 1e7) {
                    return Err("变换数值无效");
                }
                output.push(m);
            }
        }
        instances = output;
    }
    Ok(instances)
}
#[derive(Serialize)]
#[serde(untagged)]
enum Reply {
    Instances(Vec<[f64; 5]>),
    Error { error: &'static str },
}
pub(super) fn process(bytes: &[u8]) -> impl Serialize {
    match serde_json::from_slice(bytes)
        .map_err(|_| "几何节点参数无效")
        .and_then(evaluate)
    {
        Ok(rows) => Reply::Instances(rows),
        Err(error) => Reply::Error { error },
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn instance_reply_retains_rows_and_invalid_requests_return_an_error_object() {
        let request = br#"{"nodes":[{"type":"line","count":2,"x":250,"y":0,"z":500}],"budget":2}"#;
        let reply = serde_json::to_vec(&process(request)).unwrap();
        assert_eq!(
            serde_json::from_slice::<serde_json::Value>(&reply).unwrap(),
            json!([[0., 0., 0., 0., 1.], [0.25, 0.5, 0., 0., 1.]])
        );
        let invalid = process(br#"{"nodes":[],"budget":1}"#);
        assert!(serde_json::to_value(invalid).unwrap()["error"].is_string());
    }
}
