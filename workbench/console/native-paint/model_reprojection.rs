//! Match in primitive-local coordinates. A new triangle is safe only when
//! covered by one old triangle. Do not smear across UV seams or nearby shells.
use super::Result;
use crate::mesh_vectors::{difference, dot, Point};
use crate::registered_glb::{RegisteredGlb, ValidPrimitive};
use base64::{engine::general_purpose::STANDARD, Engine};
use flate2::{write::ZlibEncoder, Compression};
use serde::Serialize;
use std::{collections::HashMap, io::Write};

type UV = [f64; 2];
struct Face {
    p: [Point; 3],
    uv: [UV; 3],
}
impl Face {
    fn project(&self, p: Point) -> Option<UV> {
        let [a, b, c] = self.p;
        let (u, v, q) = (difference(b, a), difference(c, a), difference(p, a));
        let (uu, uv, vv) = (dot(u, u), dot(u, v), dot(v, v));
        let d = uu * vv - uv * uv;
        if d <= 1e-16 * uu * vv {
            return None;
        }
        let x = (dot(q, u) * vv - dot(q, v) * uv) / d;
        let y = (dot(q, v) * uu - dot(q, u) * uv) / d;
        let e: Point = std::array::from_fn(|k| q[k] - x * u[k] - y * v[k]);
        if x.min(y).min(1. - x - y) < -1e-6 || dot(e, e) > 1e-12 * uu.max(vv) {
            return None;
        }
        Some([0, 1].map(|k| (1. - x - y) * self.uv[0][k] + x * self.uv[1][k] + y * self.uv[2][k]))
    }
}
fn faces(part: &ValidPrimitive<'_>) -> Result<Vec<Face>> {
    let uv = part.uv.as_ref().ok_or("待迁移网格缺少 UV")?;
    part.triangle_indices()
        .into_iter()
        .map(|ids| {
            let p = ids.map(|i| part.positions.vector(i as usize));
            let uv = ids.map(|i| uv.vector(i as usize));
            if uv.iter().flatten().any(|v| !(-1e-6..=1.000001).contains(v)) {
                return Err("涂装迁移仅适用于 0–1 UV".into());
            }
            Ok(Face { p, uv })
        })
        .collect()
}

#[derive(Default)]
struct Acc {
    from: Vec<u8>,
    to: Vec<u8>,
    missed: usize,
    removed: usize,
    examples: Vec<[usize; 3]>,
}
fn encode(bytes: &[u8]) -> Result<String> {
    let mut z = ZlibEncoder::new(Vec::new(), Compression::fast());
    z.write_all(bytes)?;
    Ok(STANDARD.encode(z.finish()?))
}
#[derive(Serialize)]
pub(super) struct Transfer {
    material: String,
    from: String,
    to: String,
    matched: usize,
    missed: usize,
    removed: usize,
    examples: Vec<[usize; 3]>,
}
// Spatial bins along the widest axis, with a bounded fallback for large faces.
fn match_faces(
    old: &[Face],
    new: &[Face],
    node: usize,
    primitive: usize,
    acc: &mut Acc,
) -> Result<()> {
    let bounds = [0, 1, 2].map(|k| {
        old.iter()
            .flat_map(|f| f.p)
            .fold((f64::INFINITY, f64::NEG_INFINITY), |(a, b), p| {
                (a.min(p[k]), b.max(p[k]))
            })
    });
    let axis = (0..3)
        .max_by(|&a, &b| (bounds[a].1 - bounds[a].0).total_cmp(&(bounds[b].1 - bounds[b].0)))
        .unwrap();
    let (lo, hi) = bounds[axis];
    let n = (old.len() as f64).sqrt().ceil().clamp(1., 1024.) as usize;
    let bin = |v: f64| (((v - lo) / (hi - lo) * n as f64) as usize).min(n - 1);
    let mut bins = vec![Vec::new(); n];
    let mut wide = Vec::new();
    let mut used = vec![false; old.len()];
    for (i, f) in old.iter().enumerate() {
        let ids = f.p.map(|p| bin(p[axis]));
        let (a, b) = (*ids.iter().min().unwrap(), *ids.iter().max().unwrap());
        if b - a > 16 {
            wide.push(i)
        } else {
            for row in &mut bins[a..=b] {
                row.push(i)
            }
        }
    }
    for (index, f) in new.iter().enumerate() {
        let mid = f.p.iter().map(|p| p[axis]).sum::<f64>() / 3.;
        let mut candidates = bins[bin(mid)].iter().chain(&wide).filter_map(|&i| {
            let [Some(a), Some(b), Some(c)] = f.p.map(|p| old[i].project(p)) else {
                return None;
            };
            Some((i, [a, b, c]))
        });
        let hit = candidates.next().filter(|_| candidates.next().is_none());
        if let Some((i, src)) = hit {
            used[i] = true;
            if acc.from.len() + 24 > 128 << 20 {
                return Err("UV 对应表超过 128 MiB".into());
            }
            for (buf, points) in [(&mut acc.from, src), (&mut acc.to, f.uv)] {
                for v in points.into_iter().flatten() {
                    buf.extend((v as f32).to_le_bytes())
                }
            }
        } else {
            acc.missed += 1;
            if acc.examples.len() < 8 {
                acc.examples.push([node, primitive, index]);
            }
        }
    }
    acc.removed += used.into_iter().filter(|x| !*x).count();
    Ok(())
}

pub(super) fn plan(
    old: &RegisteredGlb<'_>,
    new: &RegisteredGlb<'_>,
    materials: &[String],
) -> Result<Vec<Transfer>> {
    let mut changes = HashMap::<String, Acc>::new();
    for (a, b) in old.plan.primitives.iter().zip(&new.plan.primitives) {
        let name = old.material_label(a.material);
        if !materials.iter().any(|m| m == name) {
            continue;
        }
        let acc = changes.entry(name.into()).or_default();
        match_faces(
            &faces(&old.primitive(a)?)?,
            &faces(&new.primitive(b)?)?,
            b.node,
            b.primitive,
            acc,
        )?;
    }
    let mut out = Vec::new();
    for (material, a) in changes {
        if a.from.is_empty() {
            return Err(format!("「{material}」没有可安全迁移的面，未替换模型").into());
        }
        out.push(Transfer {
            material,
            matched: a.from.len() / 24,
            missed: a.missed,
            removed: a.removed,
            examples: a.examples,
            from: encode(&a.from)?,
            to: encode(&a.to)?,
        });
    }
    out.sort_by(|a, b| a.material.cmp(&b.material));
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn split_face_projects_but_offset_and_duplicate_shells_do_not() {
        let face = |z| Face {
            p: [[0., 0., z], [1., 0., z], [0., 1., z]],
            uv: [[0., 0.], [1., 0.], [0., 1.]],
        };
        let mut half = face(0.);
        half.p[1][0] = 0.5;
        let mut a = Acc::default();
        match_faces(&[face(0.)], &[half, face(0.1)], 1, 0, &mut a).unwrap();
        assert_eq!(a.examples, vec![[1, 0, 1]]);
        assert_eq!(a.from[8..12], 0.5f32.to_le_bytes());
        match_faces(&[face(0.), face(0.)], &[face(0.)], 2, 0, &mut a).unwrap();
        assert_eq!(a.missed, 2);
    }
}
