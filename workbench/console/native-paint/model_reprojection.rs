//! Match in primitive-local coordinates. Crossing former edges requires a
//! complete, unambiguous planar patch with one continuous affine UV map.
#[path = "model_reprojection/patch.rs"]
mod patch;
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
    fn bary(&self, p: Point) -> Option<UV> {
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
        if dot(e, e) > 1e-12 * uu.max(vv) {
            return None;
        }
        Some([x, y])
    }
    fn sample(&self, [x, y]: UV) -> UV {
        [0, 1].map(|k| (1. - x - y) * self.uv[0][k] + x * self.uv[1][k] + y * self.uv[2][k])
    }
    fn project(&self, p: Point) -> Option<UV> {
        let [x, y] = self.bary(p)?;
        (x.min(y).min(1. - x - y) >= -1e-6).then(|| self.sample([x, y]))
    }
    fn contains(&self, p: Point) -> bool {
        (0..3).all(|k| {
            let [a, b, c] = self.p.map(|v| v[k]);
            p[k] >= a.min(b).min(c) - 1e-6 && p[k] <= a.max(b).max(c) + 1e-6
        })
    }
}
fn faces(part: &ValidPrimitive<'_>, tiled: bool) -> Result<Vec<Face>> {
    let uv = part.uv.as_ref().ok_or("待迁移网格缺少 UV")?;
    part.triangle_indices()
        .into_iter()
        .map(|ids| {
            let p = ids.map(|i| part.positions.vector(i as usize));
            let uv = ids.map(|i| uv.vector(i as usize));
            if tiled {
                if uv.iter().any(|&[u, v]| {
                    !(-1e-6..=10.000001).contains(&u)
                        || !(-99.000001..=1.000001).contains(&v)
                        || u > 9.000001 && v < -98.000001
                }) {
                    return Err("UV 超出 UDIM 1001–1999 范围".into());
                }
            } else if uv.iter().flatten().any(|v| !(-1e-6..=1.000001).contains(v)) {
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
    tiled: bool,
    from: String,
    to: String,
    matched: usize,
    missed: usize,
    removed: usize,
    examples: Vec<[usize; 3]>,
}
// Non-manifold edges do not define a unique neighboring surface.
fn neighbors(old: &[Face]) -> Vec<[Option<usize>; 3]> {
    let mut edges = HashMap::new();
    let mut links = vec![[None; 3]; old.len()];
    for (i, f) in old.iter().enumerate() {
        for k in 0..3 {
            let mut edge = [f.p[k], f.p[(k + 1) % 3]]
                .map(|p| p.map(|x| if x == 0. { 0 } else { x.to_bits() }));
            edge.sort_unstable();
            edges.entry(edge).or_insert_with(Vec::new).push((i, k));
        }
    }
    for pair in edges.values() {
        if let &[(i, a), (j, b)] = pair.as_slice() {
            links[i][a] = Some(j);
            links[j][b] = Some(i);
        }
    }
    links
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
    let mut adjacency = None;
    for (index, f) in new.iter().enumerate() {
        let mid = f.p.iter().map(|p| p[axis]).sum::<f64>() / 3.;
        let center = std::array::from_fn(|k| f.p.iter().map(|p| p[k]).sum::<f64>() / 3.);
        let nearby = || {
            bins[bin(mid)]
                .iter()
                .chain(&wide)
                .copied()
                .filter(|&i| old[i].contains(center))
        };
        let mut candidates = nearby().filter_map(|i| {
            let [Some(a), Some(b), Some(c)] = f.p.map(|p| old[i].project(p)) else {
                return None;
            };
            Some((i, [a, b, c]))
        });
        let first = candidates.next();
        let src = if let Some((i, src)) = first {
            if candidates.next().is_some() {
                None
            } else {
                used[i] = true;
                Some(src)
            }
        } else if nearby().any(|i| old[i].project(center).is_some()) {
            // Scan only the local interval, including sheets that do not
            // cover the centroid. Each intersecting triangle is counted once.
            let ids = f.p.map(|p| bin(p[axis]));
            let (a, b) = (*ids.iter().min().unwrap(), *ids.iter().max().unwrap());
            let local = bins[a..=b].iter().flatten().chain(&wide).copied();
            patch::recover(
                f,
                old,
                adjacency.get_or_insert_with(|| neighbors(old)),
                local,
                &mut used,
            )
        } else {
            None
        };
        if let Some(src) = src {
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
            &faces(&old.primitive(a)?, false)?,
            &faces(&new.primitive(b)?, false)?,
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
            tiled: false,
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
    fn flipped_diagonal_requires_continuous_uv() {
        let face = |uv: [UV; 3]| Face {
            p: uv.map(|[x, y]| [x, y, 0.]),
            uv,
        };
        let mut old = [
            face([[0., 0.], [1., 0.], [1., 1.]]),
            face([[0., 0.], [1., 1.], [0., 1.]]),
        ];
        let new = [
            face([[0., 0.], [1., 0.], [0., 1.]]),
            face([[1., 0.], [1., 1.], [0., 1.]]),
        ];
        let mut a = Acc::default();
        match_faces(&old, &new, 0, 0, &mut a).unwrap();
        assert_eq!((a.missed, a.removed, a.from.len()), (0, 0, 48));
        assert_eq!(a.from, a.to);
        old[1].uv[2][0] = 0.3;
        match_faces(&old, &new, 0, 0, &mut a).unwrap();
        assert_eq!(a.missed, 2);
    }
    fn planar(uv: [UV; 3]) -> Face {
        Face {
            p: uv.map(|[x, y]| [x, y, 0.]),
            uv,
        }
    }

    #[test]
    fn retriangulation_clips_partial_faces_and_detects_off_center_overlap() {
        let [a, b, c, d, o] = [[0., 0.], [1., 0.], [1., 1.], [0., 1.], [0.4, 0.3]];
        let mut fan = vec![
            planar([a, b, o]),
            planar([b, c, o]),
            planar([c, d, o]),
            planar([d, a, o]),
        ];
        let targets = [planar([a, b, d]), planar([b, c, d])];
        let mut acc = Acc::default();
        match_faces(&fan, &targets, 0, 0, &mut acc).unwrap();
        assert_eq!((acc.missed, acc.removed), (0, 0));
        assert_eq!(acc.from, acc.to);

        // The second sheet is nowhere near either centroid. It must
        // invalidate only the face it overlaps, even for a simple flip.
        fan.push(planar([[0.8, 0.8], [0.9, 0.8], [0.8, 0.9]]));
        for old in [
            &fan[..],
            &[planar([a, b, c]), planar([a, c, d]), planar(fan[4].uv)][..],
        ] {
            let mut acc = Acc::default();
            match_faces(old, &targets, 2, 0, &mut acc).unwrap();
            assert_eq!(acc.examples, vec![[2, 0, 1]]);
        }
        let mut acc = Acc::default();
        match_faces(&fan[..3], &targets, 2, 0, &mut acc).unwrap();
        assert_eq!(acc.examples, vec![[2, 0, 0]]);
    }

    #[test]
    fn new_vertices_inside_a_planar_patch_receive_interpolated_uvs() {
        let old = [
            planar([[0., 0.], [1., 0.], [1., 1.]]),
            planar([[0., 0.], [1., 1.], [0., 1.]]),
        ];
        let mut target = planar([[0.25, 0.25], [0.75, 0.25], [0.25, 0.75]]);
        target.uv = [[0., 0.], [1., 0.], [0., 1.]];
        let mut acc = Acc::default();
        match_faces(&old, &[target], 0, 0, &mut acc).unwrap();
        assert_eq!((acc.missed, acc.removed), (0, 0));
        assert_eq!(
            acc.from,
            [0.25f32, 0.25, 0.75, 0.25, 0.25, 0.75]
                .map(f32::to_le_bytes)
                .concat()
        );
    }

    #[test]
    fn unsubdivide_recovers_exact_source_corners_even_for_reversed_winding() {
        let [a, b, c, ab, bc, ca] = [
            [0., 0.],
            [1., 0.],
            [0., 1.],
            [0.5, 0.],
            [0.5, 0.5],
            [0., 0.5],
        ];
        let old = [[a, ab, ca], [ab, b, bc], [ca, bc, c], [ca, ab, bc]].map(planar);
        let mut new = planar([c, b, a]);
        new.uv = [a, b, c];
        let mut acc = Acc::default();
        match_faces(&old, &[new], 0, 0, &mut acc).unwrap();
        assert_eq!((acc.missed, acc.removed), (0, 0));
        assert_eq!(
            acc.from,
            [0f32, 1., 1., 0., 0., 0.].map(f32::to_le_bytes).concat()
        );
        assert_ne!(acc.from, acc.to);
    }

    #[test]
    fn unsubdivide_refuses_seams_warps_gaps_extra_shells_and_nonplanar_fans() {
        let [a, b, c, o] = [[0., 0.], [1., 0.], [0., 1.], [0.25, 0.25]];
        let fan = || vec![planar([a, b, o]), planar([b, c, o]), planar([c, a, o])];
        let check = |old: &[Face], missed: usize| {
            let mut acc = Acc::default();
            match_faces(old, &[planar([a, b, c])], 1, 2, &mut acc).unwrap();
            assert_eq!(acc.missed, missed);
            if missed > 0 {
                assert_eq!(acc.removed, old.len());
                assert!(acc.from.is_empty());
            }
        };
        check(&fan(), 0);
        let mut seam = fan();
        seam[0].uv[2][0] += 0.0000001;
        check(&seam, 1);
        let mut warped = fan();
        for t in &mut warped {
            t.uv[2][0] += 0.1
        }
        check(&warped, 1);
        check(&fan()[1..], 1);
        let mut elevated = fan();
        for t in &mut elevated {
            t.p[2][2] = 0.001
        }
        check(&elevated, 1);
        let mut overlapping = fan();
        overlapping.push(planar([[0.1, 0.05], [0.2, 0.05], [0.15, 0.1]]));
        check(&overlapping, 1);
        let mut nonmanifold = fan();
        let mut extra = planar([a, o, b]);
        extra.p[2][2] = 1.;
        nonmanifold.push(extra);
        check(&nonmanifold, 1);
    }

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

// Keep UDIM assets, masks and layer stacks in their original coordinate space.
// Project their UVs onto a staged copy only. Never flatten tiles to a 0..1 map.
pub(super) fn retain_tiles(
    old: &RegisteredGlb<'_>,
    input: crate::registered_glb::RegistrationSource<'_>,
    materials: &[String],
    output: &std::path::Path,
) -> Result<Vec<Transfer>> {
    use serde_json::{json, Value};
    let new = &input.model;
    if new.plan.primitives.len() != old.plan.primitives.len() {
        return Err("UDIM 网格数量已变化".into());
    }
    let mut doc: Value = serde_json::from_slice(new.metadata)?;
    let base = input.binary.size();
    let mut extra = Vec::new();
    let mut counts = HashMap::<String, (usize, usize)>::new();
    let mut seen = std::collections::HashSet::new();
    for (a, b) in old.plan.primitives.iter().zip(&new.plan.primitives) {
        let name = old.material_label(a.material);
        if !materials.iter().any(|m| m == name) {
            continue;
        }
        if (a.mesh, a.primitive, a.node) != (b.mesh, b.primitive, b.node) {
            return Err("UDIM 物体或图元顺序已变化".into());
        }
        if !seen.insert((b.mesh, b.primitive)) {
            continue;
        }
        let source = old.primitive(a)?;
        let target = new.primitive(b)?;
        let mut part = Acc::default();
        let from = faces(&source, true)?;
        let to = faces(&target, true)?;
        // Unchanged position and index rows give direct correspondence,
        // including intentional coincident shells.
        let direct = source.positions.shape.count == target.positions.shape.count
            && source.vertex_order().eq(target.vertex_order())
            && from.iter().zip(&to).all(|(l, r)| l.p == r.p);
        let mut values: Vec<UV> = (0..target.positions.shape.count)
            .map(|i| target.uv.as_ref().unwrap().vector(i))
            .collect();
        if direct {
            for (i, v) in values.iter_mut().enumerate() {
                *v = source.uv.as_ref().unwrap().vector(i)
            }
        } else {
            match_faces(&from, &to, b.node, b.primitive, &mut part)?;
            if part.missed > 0 {
                return Err(format!(
                    "「{name}」有 {} 个 UDIM 面无法唯一匹配，未更新。请检查物体 / 图元 / 面 {:?}",
                    part.missed, part.examples
                )
                .into());
            }
            let mut visited = vec![false; values.len()];
            for (i, bytes) in target.vertex_order().zip(part.from.chunks_exact(8)) {
                let uv =
                    [0, 4].map(|k| f32::from_le_bytes(bytes[k..k + 4].try_into().unwrap()) as f64);
                if visited[i] && (0..2).any(|j| (values[i][j] - uv[j]).abs() > 1e-6) {
                    return Err(
                        format!("「{name}」新网格合并了 UDIM 接缝，请先拆分接缝顶点").into(),
                    );
                }
                values[i] = uv;
                visited[i] = true;
            }
        }
        let count = counts.entry(name.into()).or_default();
        count.0 += to.len();
        count.1 += part.removed;
        if values
            .iter()
            .enumerate()
            .all(|(i, v)| *v == target.uv.as_ref().unwrap().vector(i))
        {
            continue;
        }
        let views = doc["bufferViews"].as_array_mut().ok_or("缺少缓冲区视图")?;
        let view = views.len();
        views.push(json!({"buffer":0,"byteOffset":base+extra.len(),"byteLength":values.len()*8,"target":34962}));
        let accessors = doc["accessors"].as_array_mut().ok_or("缺少属性")?;
        let id = accessors.len();
        accessors.push(
            json!({"bufferView":view,"componentType":5126,"count":values.len(),"type":"VEC2"}),
        );
        let attrs = &mut doc["meshes"][b.mesh]["primitives"][b.primitive]["attributes"];
        attrs["TEXCOORD_0"] = json!(id);
        // Tangents are defined relative to UV0. Rebuild them at render time.
        attrs
            .as_object_mut()
            .ok_or("网格属性无效")?
            .remove("TANGENT");
        for v in values.into_iter().flatten() {
            extra.extend((v as f32).to_le_bytes())
        }
    }
    doc["buffers"][0]["byteLength"] = json!(base + extra.len());
    input
        .binary
        .write_extended(output, &serde_json::to_vec(&doc)?, extra.len(), |w| {
            w.write_all(&extra)?;
            Ok(())
        })?;
    let mut results = counts
        .into_iter()
        .map(|(material, (matched, removed))| Transfer {
            material,
            tiled: true,
            matched,
            removed,
            missed: 0,
            examples: vec![],
            from: String::new(),
            to: String::new(),
        })
        .collect::<Vec<_>>();
    results.sort_by(|a, b| a.material.cmp(&b.material));
    Ok(results)
}
