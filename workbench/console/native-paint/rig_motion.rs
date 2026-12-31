//! Sample glTF clocks in world space, remove bind transforms, then convert
//! parent-relative rigid transforms into Arachne's Z-up pivot convention.
use super::*;
use crate::glb_binary::Rows;
use crate::glb_scene::{transform, Node};
use crate::mesh_vectors::{cross, dot};

struct Curve<'a> {
    node: usize,
    path: String,
    times: Vec<f64>,
    output: Rows<'a>,
    step: bool,
    cubic: bool,
    width: usize,
}
impl Curve<'_> {
    fn at(&self, time: f64) -> Vec<f64> {
        let last = self.times.len() - 1;
        let a = self
            .times
            .partition_point(|&x| x <= time + 1e-7)
            .saturating_sub(1);
        let b = (a + 1).min(last);
        let read = |i: usize| match self.path.as_str() {
            "rotation" => self.output.vector::<4>(i).to_vec(),
            "weights" => (0..self.width)
                .map(|k| self.output.vector::<1>(i * self.width + k)[0])
                .collect(),
            _ => self.output.vector::<3>(i).to_vec(),
        };
        let key = |i| if self.cubic { 3 * i + 1 } else { i };
        let left = read(key(a));
        if self.step || a == b || time <= self.times[a] {
            return left;
        }
        let mut right = read(key(b));
        let t = ((time - self.times[a]) / (self.times[b] - self.times[a])).clamp(0., 1.);
        if self.cubic {
            // The middle row is the key. Tangents use units per second.
            let out = read(key(a) + 1);
            let input = read(key(b) - 1);
            let dt = self.times[b] - self.times[a];
            let s = 1. - t;
            return (0..left.len())
                .map(|i| {
                    (1. + 2. * t) * s * s * left[i]
                        + (1. + 2. * s) * t * t * right[i]
                        + dt * t * s * (s * out[i] - t * input[i])
                })
                .collect();
        }
        let (mut l, mut r) = (1. - t, t);
        if self.path == "rotation" {
            let mut cosine = left.iter().zip(&right).map(|(x, y)| x * y).sum::<f64>();
            if cosine < 0. {
                cosine = -cosine;
                for v in &mut right {
                    *v = -*v
                }
            }
            if cosine < 0.9995 {
                let angle = cosine.acos();
                l = (l * angle).sin() / angle.sin();
                r = (r * angle).sin() / angle.sin();
            }
        }
        left.iter().zip(right).map(|(x, y)| l * x + r * y).collect()
    }
}
fn curves<'a>(model: &RegisteredGlb<'a>, anim: &Value, rig: &Rig) -> Result<Vec<Curve<'a>>> {
    let mut curves = Vec::new();
    for ch in list(&anim["channels"])? {
        let node = index(&ch["target"]["node"])?;
        if node >= rig.names.len() {
            return Err(BAD.into());
        }
        let path = ch["target"]["path"].as_str().ok_or(BAD)?;
        let sampler = &anim["samplers"][index(&ch["sampler"])?];
        let times = model.read(index(&sampler["input"])?, "SCALAR", 1)?;
        let times: Vec<_> = (0..times.shape.count)
            .map(|i| times.vector::<1>(i)[0])
            .collect();
        if times[0] < 0. || times.windows(2).any(|p| p[0] >= p[1]) {
            return Err("动画时间必须递增".into());
        }
        let (step, cubic) = match sampler["interpolation"].as_str().unwrap_or("LINEAR") {
            "STEP" => (true, false),
            "LINEAR" => (false, false),
            "CUBICSPLINE" => (false, true),
            _ => return Err("请先将角色动作烘焙为线性或阶梯关键帧".into()),
        };
        let (kind, n, width) = match path {
            "rotation" => ("VEC4", 4, 1),
            "translation" | "scale" => ("VEC3", 3, 1),
            "weights" => (
                "SCALAR",
                1,
                rig.shapes.iter().filter(|s| s.node == node).count(),
            ),
            _ => return Err(BAD.into()),
        };
        let output = model.read(index(&sampler["output"])?, kind, n)?;
        if output.shape.count != times.len() * width * if cubic { 3 } else { 1 } {
            return Err(BAD.into());
        }
        curves.push(Curve {
            node,
            path: path.into(),
            times,
            output,
            step,
            cubic,
            width,
        });
    }
    Ok(curves)
}

const Z: Matrix = [
    [1., 0., 0., 0.],
    [0., 0., -1., 0.],
    [0., 1., 0., 0.],
    [0., 0., 0., 1.],
];
const Y: Matrix = [
    [1., 0., 0., 0.],
    [0., 0., 1., 0.],
    [0., -1., 0., 0.],
    [0., 0., 0., 1.],
];
fn pose(local: Matrix, h: [f64; 3]) -> Result<[f64; 6]> {
    let m = multiply(Z, multiply(local, Y));
    let [a, b, c] = [0, 1, 2].map(|i| [m[i][0], m[i][1], m[i][2]]);
    if [a, b, c].iter().any(|&v| (dot(v, v) - 1.).abs() > 1e-4)
        || (dot(cross(a, b), c) - 1.).abs() > 1e-4
    {
        return Err("骨骼包含缩放或剪切，请先应用缩放再导入".into());
    }
    let [x, y, z] = [0, 1, 2].map(|i| dot([a, b, c][i], h) + m[i][3] - h[i]);
    let ry = (-c[0]).clamp(-1., 1.).asin();
    let (rx, rz) = if c[0].abs() < 0.9999999 {
        (c[1].atan2(c[2]), b[0].atan2(a[0]))
    } else {
        (0., (-a[1]).atan2(b[1]))
    };
    Ok([x, y, z, rx.to_degrees(), ry.to_degrees(), rz.to_degrees()])
}
fn push(track: &mut Value, frame: usize, mut values: Vec<f64>) -> Result<()> {
    let keys = track["keys"].as_array_mut().ok_or(BAD)?;
    if let Some(prev) = keys.last() {
        for (k, v) in values.iter_mut().enumerate().skip(3) {
            let old = prev["values"][k].as_f64().ok_or(BAD)?;
            *v += 360. * ((old - *v) / 360.).round();
        }
    }
    keys.push(json!({"frame":frame,"values":values,"interpolation":"linear"}));
    Ok(())
}
pub(super) fn bake(model: &RegisteredGlb<'_>, src: &Value, rig: Rig) -> Result<Value> {
    let bones = rig.bindings(model)?;
    let mut tracks: Vec<_> = bones
        .iter()
        .map(|b| json!({"kind":"bone","target":b["id"],"keys":[]}))
        .collect();
    tracks.extend(
        rig.shapes
            .iter()
            .map(|s| json!({"kind":"shape","target":s.doc["id"],"keys":[]})),
    );
    if tracks.is_empty() {
        return Err(BAD.into());
    }
    let animations = src["animations"]
        .as_array()
        .map(Vec::as_slice)
        .unwrap_or_default();
    let mut clips = Vec::new();
    let mut first = 1;
    let mut fps = 0usize;
    let mut takes = Vec::new();
    for anim in animations {
        let curves = curves(model, anim, &rig)?;
        for c in &curves {
            for pair in c.times.windows(2) {
                fps = fps.max((1. / (pair[1] - pair[0])).round().min(120.) as usize);
            }
        }
        takes.push(curves);
    }
    if fps < 8 {
        fps = 24
    }
    if takes.is_empty() {
        takes.push(vec![])
    }
    let heads: HashMap<_, _> = rig
        .bones
        .keys()
        .map(|&id| Ok((id, rig.head(id)?)))
        .collect::<Result<_>>()?;
    for (take, curves) in takes.into_iter().enumerate() {
        let end_time = curves
            .iter()
            .map(|c| *c.times.last().unwrap())
            .fold(0., f64::max);
        if end_time * fps as f64 > 100000. {
            return Err("动作时长超限".into());
        }
        let end = first + (end_time * fps as f64).round() as usize;
        if end > 100000 || end * tracks.len() > crate::capacity::KEYS {
            return Err("角色关键帧超出工程容量".into());
        }
        if let Some(anim) = animations.get(take) {
            let name = anim["name"]
                .as_str()
                .filter(|s| !s.trim().is_empty())
                .map(str::to_owned)
                .unwrap_or_else(|| format!("动作 {}", take + 1));
            clips.push(json!({"name":name,"start":first,"end":end}));
        }
        let mut nodes: Vec<Node> = serde_json::from_value(src["nodes"].clone())?;
        let mut world = rig.world.clone();
        let mut matrices = vec![IDENTITY; world.len()];
        for frame in first..=end {
            let time = if frame == end {
                end_time
            } else {
                (frame - first) as f64 / fps as f64
            };
            let mut weights = HashMap::new();
            for c in &curves {
                let v = c.at(time);
                match c.path.as_str() {
                    "translation" => nodes[c.node].translation = Some([v[0], v[1], v[2]]),
                    "rotation" => nodes[c.node].rotation = Some([v[0], v[1], v[2], v[3]]),
                    "scale" => nodes[c.node].scale = Some([v[0], v[1], v[2]]),
                    _ => {
                        weights.insert(c.node, v);
                    }
                }
            }
            let mut slot = 0;
            for n in &model.plan.nodes {
                let i = n.id;
                world[i] = multiply(
                    if n.parent < 0 {
                        IDENTITY
                    } else {
                        world[n.parent as usize]
                    },
                    transform(&nodes[i])?,
                );
                if let Some(b) = rig.bones.get(&i) {
                    matrices[i] = multiply(world[i], b.inverse.ok_or(BAD)?);
                    let local = if let Some(parent) = b.parent {
                        solve(matrices[parent], matrices[i]).ok_or(BAD)?
                    } else {
                        matrices[i]
                    };
                    push(&mut tracks[slot], frame, pose(local, heads[&i])?.to_vec())?;
                    slot += 1;
                }
            }
            for s in &rig.shapes {
                let val = weights.get(&s.node).map_or(s.rest, |w| w[s.slot]);
                push(&mut tracks[slot], frame, vec![val])?;
                slot += 1;
            }
        }
        first = end + 1;
    }
    let end = if animations.is_empty() {
        120
    } else {
        first - 1
    };
    // Move the baked keys and weights into the document. Passing the arrays
    // through json! would recursively serialize every Value a second time.
    let mut clip = json!({"bones":null,"shapes":null,"tracks":null,"clips":null,"start":1,"end":end,"fps":fps});
    clip["bones"] = Value::Array(bones);
    clip["shapes"] = Value::Array(rig.shapes.into_iter().map(|s| s.doc).collect());
    clip["tracks"] = Value::Array(tracks);
    clip["clips"] = Value::Array(clips);
    Ok(clip)
}
