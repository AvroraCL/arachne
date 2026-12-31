//! Shared glTF/FBX bake. Preserve the workbench's Y-up conversion,
//! quaternion order and arithmetic when reducing a parent transform.
use super::{mul, point, Clip, ForwardPlayback, Matrix, V};
use serde::Deserialize;
use serde_json::Value;
use std::collections::HashMap;

type Quat = [f64; 4];
// Cofactors of a 3x4 affine matrix. Preserve the fourth homogeneous
// component until after projecting the head, as in Three.js Matrix4.
fn inverse([[a, b, c, x], [d, e, f, y], [g, h, i, z]]: Matrix) -> Result<(Matrix, f64), String> {
    let (l, m, n) = (e * i - f * h, c * h - b * i, b * f - c * e);
    let det = a * l + d * m + g * n;
    if !det.is_finite() || det == 0. {
        return Err("骨骼父矩阵不可逆".into());
    }
    let inv = det.recip();
    let rows = [
        [
            l,
            m,
            n,
            x * f * h - c * y * h - x * e * i + b * y * i + c * e * z - b * f * z,
        ],
        [
            f * g - d * i,
            a * i - c * g,
            c * d - a * f,
            c * y * g - x * f * g + x * d * i - a * y * i - c * d * z + a * f * z,
        ],
        [
            d * h - e * g,
            b * g - a * h,
            a * e - b * d,
            x * e * g - b * y * g - x * d * h + a * y * h + b * d * z - a * e * z,
        ],
    ];
    Ok((
        rows.map(|row| row.map(|v| v * inv)),
        (b * f * g - c * e * g + c * d * h - a * f * h - b * d * i + a * e * i) * inv,
    ))
}

fn rotation(m: Matrix) -> Quat {
    let t = m[0][0] + m[1][1] + m[2][2];
    if t > 0. {
        let s = 0.5 / (1. + t).sqrt();
        return [
            (m[2][1] - m[1][2]) * s,
            (m[0][2] - m[2][0]) * s,
            (m[1][0] - m[0][1]) * s,
            0.25 / s,
        ];
    }
    let i = if m[0][0] > m[1][1] && m[0][0] > m[2][2] {
        0
    } else if m[1][1] > m[2][2] {
        1
    } else {
        2
    };
    let (j, k) = ((i + 1) % 3, (i + 2) % 3);
    let s = 2. * (1. + m[i][i] - m[j.min(k)][j.min(k)] - m[j.max(k)][j.max(k)]).sqrt();
    let mut q = [0.; 4];
    q[i] = 0.25 * s;
    q[j] = (m[i][j] + m[j][i]) / s;
    q[k] = (m[i][k] + m[k][i]) / s;
    q[3] = (m[k][j] - m[j][k]) / s;
    q
}

fn bone(local: Matrix, w: f64, head: V) -> (V, Quat) {
    let moved = point(local, head);
    let [a, b, d] = std::array::from_fn(|i| moved[i] * w.recip() - head[i]);
    let (s, c) = std::f64::consts::FRAC_PI_4.sin_cos();
    let (ty, tz) = (2. * s * d, -2. * s * b);
    let pos = [a, b + c * ty + s * tz, d + c * tz - s * ty];
    // Conjugate by the rotation from Z-up to Y-up.
    let [x, y, z, w] = rotation(local);
    let (x, y, z, w) = (-s * w + c * x, c * y + s * z, c * z - s * y, c * w + s * x);
    (
        pos,
        [x * c + w * s, y * c + z * s, z * c - y * s, w * c - x * s],
    )
}

fn object(v: [f64; 9]) -> (V, Quat, V) {
    let [x, y, z, a, b, c, u, v, w] = v;
    let [(sa, ca), (sb, cb), (sc, cc)] = [a, c, -b].map(|d| (d.to_radians() / 2.).sin_cos());
    (
        [x, z, -y],
        [
            sa * cb * cc + ca * sb * sc,
            ca * sb * cc + sa * cb * sc,
            ca * cb * sc - sa * sb * cc,
            ca * cb * cc - sa * sb * sc,
        ],
        [u, w, v],
    )
}

fn append_joint(
    out: &mut Vec<f64>,
    m: Matrix,
    parent: Option<Matrix>,
    head: V,
) -> Result<(), String> {
    let (local, w) = if let Some(parent) = parent {
        let (inv, w) = inverse(parent)?;
        (mul(inv, m), w)
    } else {
        (m, 1.)
    };
    let (pos, q) = bone(local, w, head);
    out.extend(pos);
    out.extend(q);
    Ok(())
}

fn append_object(out: &mut Vec<f64>, values: [f64; 9]) {
    let (pos, q, scale) = object(values);
    out.extend(pos);
    out.extend(q);
    out.extend(scale);
}

impl ForwardPlayback {
    fn bake(
        &mut self,
        clip: &Clip,
        frames: std::ops::Range<u32>,
        names: &[(String, String)],
        channels: &mut [Vec<f64>],
    ) -> Result<(), String> {
        enum Source {
            Bone(usize),
            Object(usize),
            Shape(usize),
        }
        let mut offsets = HashMap::new();
        for &(index, offset) in &self.tracks {
            let t = &clip.tracks[index];
            if t.kind == "object" || t.kind == "shape" {
                offsets.insert((t.kind.as_str(), t.target.as_str()), offset);
            }
        }
        for (i, bone) in clip.bones.iter().enumerate() {
            offsets.insert(("bone", bone.id.as_str()), i);
        }
        let mut sources = Vec::with_capacity(names.len());
        for (kind, id) in names {
            let &index = offsets
                .get(&(kind.as_str(), id.as_str()))
                .ok_or("动画烘焙数据异常")?;
            sources.push(match kind.as_str() {
                "bone" => Source::Bone(index),
                "shape" => Source::Shape(index),
                _ => Source::Object(index),
            });
        }
        for frame in frames {
            self.evaluate(clip, frame as f64);
            for (source, out) in sources.iter().zip(channels.iter_mut()) {
                match *source {
                    Source::Bone(i) => {
                        let parent = self.joints[i].0.map(|j| self.matrices[j]);
                        append_joint(out, self.matrices[i], parent, clip.bones[i].head)?;
                    }
                    Source::Shape(i) => out.push(self.values[i]),
                    Source::Object(i) => {
                        append_object(out, std::array::from_fn(|j| self.values[i + j]))
                    }
                }
            }
        }
        Ok(())
    }
}

#[derive(Deserialize)]
struct Batch<T> {
    clip: T,
    start: u32,
    count: u32,
}

impl Clip {
    // The first eight bytes identify a binary reply and its JSON header.
    // Channel-major f64 arrays follow it to avoid per-frame JS objects.
    pub(crate) fn bake_motion(input: &[u8]) -> Result<Vec<u8>, String> {
        let Batch { clip, start, count } =
            serde_json::from_slice::<Batch<Self>>(input).map_err(|_| {
                if serde_json::from_slice::<Batch<Value>>(input).is_ok() {
                    "动画数据格式无效"
                } else {
                    "无效的烘焙批次"
                }
            })?;
        let clip = Self::prepare(clip)?;
        if !(1..=128).contains(&count) || start < clip.start || start + count - 1 > clip.end {
            return Err("烘焙帧范围无效".into());
        }
        let bones: HashMap<_, _> = clip.bones.iter().map(|b| (b.id.as_str(), b)).collect();
        let mut names = Vec::new();
        let mut channels: Vec<Vec<f64>> = Vec::new();
        let bad = "动画烘焙数据异常";
        for frame in start..start + count {
            let sample = clip.sample(frame as f64);
            let pose = sample.as_array().ok_or(bad)?;
            let mut matrices = HashMap::with_capacity(bones.len());
            for p in pose.iter().filter(|v| v["kind"] == "bone") {
                let m: Matrix = serde_json::from_value(p["matrix"].clone()).map_err(|_| bad)?;
                matrices.insert(p["target"].as_str().ok_or(bad)?, m);
            }
            let mut index = 0;
            for p in pose {
                let kind = p["kind"].as_str().ok_or(bad)?;
                if !matches!(kind, "bone" | "object" | "shape") {
                    continue;
                }
                let id = p["target"].as_str().ok_or(bad)?;
                if frame == start {
                    if (index + 1) * count as usize > 500000 {
                        return Err("烘焙帧数过多，请缩短帧范围".into());
                    }
                    names.push((kind.to_owned(), id.to_owned()));
                    channels.push(Vec::with_capacity(
                        count as usize
                            * match kind {
                                "bone" => 7,
                                "shape" => 1,
                                _ => 10,
                            },
                    ));
                }
                let name = names.get(index).ok_or(bad)?;
                if name.0 != kind || name.1 != id {
                    return Err(bad.into());
                }
                let out = &mut channels[index];
                index += 1;
                match kind {
                    "shape" => out.push(p["values"][0].as_f64().ok_or(bad)?),
                    "bone" => {
                        let b = bones.get(id).ok_or(bad)?;
                        let m = matrices[id];
                        let parent = if b.parent.is_empty() {
                            None
                        } else {
                            Some(*matrices.get(b.parent.as_str()).ok_or(bad)?)
                        };
                        append_joint(out, m, parent, b.head)?;
                    }
                    _ => append_object(
                        out,
                        serde_json::from_value(p["values"].clone()).map_err(|_| bad)?,
                    ),
                }
            }
            if index != channels.len() {
                return Err(bad.into());
            }
            // Reuse the first frame's channel order through this immutable
            // batch. IK, strips, drivers and camera cuts stay on clip.sample.
            if frame == start && count > 1 {
                if let Some(mut plan) = ForwardPlayback::prepare(&clip, &sample) {
                    plan.bake(&clip, start + 1..start + count, &names, &mut channels)?;
                    break;
                }
            }
        }
        let header = serde_json::to_vec(&names).map_err(|_| bad)?;
        let mut bytes = b"TRS1".to_vec();
        bytes.extend((header.len() as u32).to_le_bytes());
        bytes.extend(header);
        bytes.resize(bytes.len().next_multiple_of(8), 0);
        for n in channels.into_iter().flatten() {
            if !n.is_finite() {
                return Err(bad.into());
            }
            bytes.extend(n.to_le_bytes());
        }
        Ok(bytes)
    }
}
