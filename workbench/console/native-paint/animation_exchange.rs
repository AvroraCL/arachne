//! Shared glTF/FBX bake. Preserve the workbench's Y-up conversion,
//! quaternion order and arithmetic when reducing a parent transform.
use super::{mul, point, Clip, Matrix, PackedPlayback, V};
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

impl PackedPlayback {
    fn bake(&mut self, clip: &Clip, frames: std::ops::Range<u32>) -> Result<Vec<u8>, String> {
        enum Source {
            Bone(usize),
            Object(usize),
            Shape(usize),
        }
        let bad = "动画烘焙数据异常";
        let bones: HashMap<_, _> = clip
            .bones
            .iter()
            .enumerate()
            .map(|(i, b)| (b.id.as_str(), i))
            .collect();
        let mut names = Vec::new();
        let mut sources = Vec::new();
        for &(index, offset) in &self.tracks {
            let t = &clip.tracks[index];
            let source = match t.kind.as_str() {
                "bone" => Source::Bone(*bones.get(t.target.as_str()).ok_or(bad)?),
                "object" => Source::Object(offset),
                "shape" => Source::Shape(offset),
                _ => continue,
            };
            names.push((t.kind.as_str(), t.target.as_str()));
            sources.push(source);
        }
        for (i, &(_, keyed)) in self.joints.iter().enumerate() {
            if !keyed {
                names.push(("bone", clip.bones[i].id.as_str()));
                sources.push(Source::Bone(i));
            }
        }
        if names.len() * frames.len() > 500000 {
            return Err("烘焙帧数过多，请缩短帧范围".into());
        }
        let mut channels: Vec<Vec<f64>> = sources
            .iter()
            .map(|s| {
                let stride = match s {
                    Source::Bone(_) => 7,
                    Source::Shape(_) => 1,
                    Source::Object(_) => 10,
                };
                Vec::with_capacity(frames.len() * stride)
            })
            .collect();
        for frame in frames {
            self.evaluate(clip, frame as f64, clip.camera_at(frame as f64));
            for (source, out) in sources.iter().zip(channels.iter_mut()) {
                match *source {
                    Source::Bone(i) => {
                        let parent = self.parents[i].map(|j| self.matrices[j]);
                        append_joint(out, self.matrices[i], parent, clip.bones[i].head)?;
                    }
                    Source::Shape(i) => out.push(self.values[i]),
                    Source::Object(i) => {
                        append_object(out, std::array::from_fn(|j| self.values[i + j]))
                    }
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
        Self::prepare(clip)?.bake_window(start, count)
    }

    pub(in crate::animation) fn bake_window(&self, start: u32, count: u32) -> Result<Vec<u8>, String> {
        if !(1..=128).contains(&count)
            || start < self.start
            || start > self.end
            || count - 1 > self.end - start
        {
            return Err("烘焙帧范围无效".into());
        }
        PackedPlayback::prepare(self, false)
            .ok_or("动画烘焙数据异常")?
            .bake(self, start..start + count)
    }
}
