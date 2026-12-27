//! Match in primitive-local coordinates. Crossing former edges requires a
//! complete, unambiguous planar patch with one continuous affine UV map.
#[path = "model_reprojection/destination.rs"]
mod destination;
#[path = "model_reprojection/patch.rs"]
mod patch;
#[path = "model_reprojection/spatial.rs"]
mod spatial;
use super::Result;
use crate::mesh_vectors::{cross, difference, dot, Point};
use crate::registered_glb::{RegisteredGlb, ValidPrimitive};
use crate::registration_surface::valid_udim_triangle;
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
    // The projection epsilon absorbs small rounding errors on an edge.
    // Do not let it bridge a real gap to a separate thin panel.
    fn off_plane(&self, other: &Self) -> bool {
        let [a, b, c] = self.p;
        let (u, v) = (difference(b, a), difference(c, a));
        let n = cross(u, v);
        let eps = 32. * f64::EPSILON * (dot(u, u) * dot(v, v) * dot(u, u).max(dot(v, v))).sqrt();
        let distances = other.p.map(|p| dot(difference(p, a), n));
        distances.iter().all(|&d| d > eps) || distances.iter().all(|&d| d < -eps)
    }
    fn project_face(&self, f: &Face) -> Option<[UV; 3]> {
        if self.p == f.p && self.bary(f.p[0]).is_some() {
            return Some(self.uv);
        }
        let [a, b, c] = f.p;
        let uv = [self.project(a)?, self.project(b)?, self.project(c)?];
        (!self.off_plane(f)).then_some(uv)
    }
}
fn faces(part: &ValidPrimitive<'_>, tiled: bool) -> Result<Vec<Face>> {
    let uv = part.uv.as_ref().ok_or("待迁移网格缺少 UV")?;
    part.triangle_indices()
        .into_iter()
        .enumerate()
        .map(|(face, ids)| {
            let p = ids.map(|i| part.positions.vector(i as usize));
            let uv = ids.map(|i| uv.vector(i as usize));
            if tiled {
                if !valid_udim_triangle(uv) {
                    return Err(format!("三角面 #{face} 的 UV 超出 UDIM 1001–1999 范围").into());
                }
            } else if uv.iter().flatten().any(|v| !(-1e-6..=1.000001).contains(v)) {
                return Err("涂装迁移仅适用于 0–1 UV".into());
            }
            Ok(Face { p, uv })
        })
        .collect()
}

// A tiled transfer writes the original UVs onto the replacement. It only
// needs destination geometry to establish correspondence. No UV guesses
// are published: every referenced corner must match or the update stops.
fn tile_destination(part: &ValidPrimitive<'_>) -> Result<Vec<Face>> {
    if part.uv.is_some() {
        return faces(part, true);
    }
    Ok(part
        .triangle_indices()
        .into_iter()
        .map(|ids| Face {
            p: ids.map(|i| part.positions.vector(i as usize)),
            uv: [[0.; 2]; 3], // ignored: retain_tiles consumes only Acc::from
        })
        .collect())
}

const MAX_EXAMPLES: usize = 8;

#[derive(Default)]
struct Acc {
    from: Vec<u8>,
    to: Vec<u8>,
    missed: usize,
    removed: usize,
    examples: Vec<[usize; 3]>,
    reasons: Vec<&'static str>,
    priority: [u8; MAX_EXAMPLES],
    origins: Vec<destination::Run>,
}
impl Acc {
    fn push(
        &mut self,
        node: usize,
        primitive: usize,
        index: usize,
        src: [UV; 3],
        target: [UV; 3],
    ) -> Result<()> {
        if self.from.len() + 24 > 128 << 20 {
            return Err("UV 对应表超过 128 MiB".into());
        }
        if index == 0
            || self
                .origins
                .last()
                .is_none_or(|r| r.location(self.from.len() / 24) != [node, primitive, index])
        {
            self.origins.push(destination::Run::new(
                self.from.len() / 24,
                node,
                primitive,
                index,
            ));
        }
        for (buf, points) in [(&mut self.from, src), (&mut self.to, target)] {
            for v in points.into_iter().flatten() {
                buf.extend((v as f32).to_le_bytes())
            }
        }
        Ok(())
    }

    // Keep the original first failure (also used by hard stops). Within
    // the same fixed receipt budget, prefer a new object, then primitive,
    // then a new cause on that primitive over adjacent identical failures.
    fn miss(&mut self, at: [usize; 3], reason: &'static str) {
        self.missed += 1;
        let mut rank = 3;
        for (prev, &hint) in self.examples.iter().zip(&self.reasons) {
            if prev[0] != at[0] {
                continue;
            }
            if prev[1] != at[1] {
                rank = rank.min(2);
            } else if hint != reason {
                rank = 1;
            } else {
                rank = 0;
                break;
            }
        }
        let n = self.examples.len();
        let slot = self.priority[..n].partition_point(|&p| p >= rank);
        if slot == MAX_EXAMPLES {
            return;
        }
        if n == MAX_EXAMPLES {
            self.examples.pop();
            self.reasons.pop();
        }
        self.priority[slot..].rotate_right(1);
        self.priority[slot] = rank;
        self.examples.insert(slot, at);
        self.reasons.insert(slot, reason);
    }
}
#[derive(Serialize)]
struct Check {
    object: String,
    reason: &'static str,
}
// Parse only names, and only on a failed match. Material summaries without
// exceptions keep the original receipt and avoid a second metadata scan.
#[derive(serde::Deserialize, Default)]
struct Labels {
    nodes: Vec<Label>,
}
#[derive(serde::Deserialize)]
struct Label {
    name: Option<String>,
}
impl Labels {
    fn read(model: &RegisteredGlb<'_>) -> Self {
        serde_json::from_slice(model.metadata).unwrap_or_default()
    }
    fn name(&self, node: usize) -> String {
        self.nodes
            .get(node)
            .and_then(|n| n.name.as_deref())
            .filter(|n| !n.is_empty())
            .map(|s| s.chars().filter(|c| !c.is_control()).take(200).collect())
            .unwrap_or_else(|| format!("物体 #{node}"))
    }
    fn first_issue(&self, acc: &Acc) -> String {
        let Some(&[node, primitive, face]) = acc.examples.first() else {
            return String::new();
        };
        format!(
            "。{}，图元 #{primitive}，三角面 #{face}：{}",
            self.name(node),
            acc.reasons[0]
        )
    }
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
    #[serde(skip_serializing_if = "Vec::is_empty")]
    checks: Vec<Check>,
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

fn match_faces(
    old: &[Face],
    new: &[Face],
    node: usize,
    primitive: usize,
    acc: &mut Acc,
) -> Result<()> {
    let tree = spatial::Index::new(old);
    let mut used = vec![false; old.len()];
    let mut adjacency = None;
    for (index, f) in new.iter().enumerate() {
        // Count partial sheets too. A unique triangle covering all three
        // corners can still hide another surface away from the centroid.
        let mut hits = tree.query(f).filter_map(|i| {
            if let Some(uv) = old[i].project_face(f) {
                Some((i, Some(uv)))
            } else {
                patch::intersection(f, &old[i]).map(|_| (i, None))
            }
        });
        let src = match (hits.next(), hits.next()) {
            (Some((i, Some(uv))), None) => {
                used[i] = true;
                Ok(uv)
            }
            (Some((_, None)), Some((_, None))) => patch::recover(
                f,
                old,
                adjacency.get_or_insert_with(|| neighbors(old)),
                tree.query(f),
                &mut used,
            ),
            (None, _) => Err("无对应旧面，请检查新增、移位或悬空的面"),
            (Some((_, None)), None) => Err(patch::GAP),
            _ => Err(patch::OVERLAP),
        };
        match src {
            Ok(src) => acc.push(node, primitive, index, src, f.uv)?,
            Err(reason) => acc.miss([node, primitive, index], reason),
        }
    }
    acc.removed += used.into_iter().filter(|x| !*x).count();
    Ok(())
}

// An order recovery has already checked every corner. Position edits
// bind paint by the preserved UVs, not by proximity to the original mesh.
// UV edits still require the ordinary unambiguous surface projection.
fn collect_faces(
    old: &[Face],
    new: &[Face],
    node: usize,
    primitive: usize,
    direct_uv: bool,
    acc: &mut Acc,
) -> Result<()> {
    if direct_uv {
        for (index, (src, dst)) in old.iter().zip(new).enumerate() {
            acc.push(node, primitive, index, src.uv, dst.uv)?;
        }
        Ok(())
    } else {
        match_faces(old, new, node, primitive, acc)
    }
}

// A second material can need an update while this one is periodic and
// completely untouched. Verify its exact binding before bypassing the 0–1
// projection and its potentially large pair of compressed identity tables.
fn same_surface(a: &ValidPrimitive<'_>, b: &ValidPrimitive<'_>) -> bool {
    let (Some(left), Some(right)) = (&a.uv, &b.uv) else {
        return false;
    };
    let n = a.positions.shape.count;
    n == b.positions.shape.count
        && (0..n).all(|i| {
            left.vector::<2>(i) == right.vector::<2>(i)
                && a.positions.vector::<3>(i) == b.positions.vector::<3>(i)
        })
        && a.vertex_order().eq(b.vertex_order())
}

pub(super) fn plan(
    old: &RegisteredGlb<'_>,
    new: &RegisteredGlb<'_>,
    materials: &[String],
    preview: bool,
    restored_order: bool,
) -> Result<Vec<Transfer>> {
    let mut changes = std::collections::BTreeMap::<String, Vec<_>>::new();
    for (a, b) in old.plan.primitives.iter().zip(&new.plan.primitives) {
        let name = old.material_label(a.material);
        if materials.iter().any(|m| m == name) {
            changes.entry(name.into()).or_default().push((a, b));
        }
    }
    let mut out = Vec::new();
    let labels = std::cell::LazyCell::new(|| Labels::read(new));
    for (material, parts) in changes {
        let mut unchanged = true;
        let mut matched = 0;
        for &(left, right) in &parts {
            let src = old.primitive(left)?;
            let dst = new.primitive(right)?;
            if !same_surface(&src, &dst) && !(restored_order && super::reorder::same_uv(&src, &dst))
            {
                unchanged = false;
                break;
            }
            matched += src.triangle_count();
        }
        if unchanged && matched > 0 {
            out.push(Transfer {
                material,
                tiled: false,
                matched,
                missed: 0,
                removed: 0,
                examples: vec![],
                checks: vec![],
                from: String::new(),
                to: String::new(),
            });
            continue;
        }
        let mut a = Acc::default();
        for (left, right) in parts {
            let src = old.primitive(left)?;
            let dst = new.primitive(right)?;
            collect_faces(
                &faces(&src, false)?,
                &faces(&dst, false)?,
                right.node,
                right.primitive,
                restored_order && super::reorder::same_uv(&src, &dst),
                &mut a,
            )?;
            if restored_order && a.missed > 0 {
                return Err(format!(
                    "「{material}」无法唯一匹配，请恢复原物体顺序后再更新{}",
                    labels.first_issue(&a)
                )
                .into());
            }
        }
        if a.from.is_empty() {
            return Err(format!(
                "「{material}」没有可安全迁移的面，未替换模型{}",
                labels.first_issue(&a)
            )
            .into());
        }
        if let Some(problem) = destination::validate(&a.from, &a.to) {
            return Err(problem.report(&material, &a.origins, &labels).into());
        }
        // Preflight still performs full correspondence and conflict checks.
        // The workbench consumes the encoded tables only on a confirmed edit.
        let (from, to) = if preview || a.from == a.to {
            (String::new(), String::new())
        } else {
            (encode(&a.from)?, encode(&a.to)?)
        };
        out.push(Transfer {
            material,
            tiled: false,
            matched: a.from.len() / 24,
            missed: a.missed,
            removed: a.removed,
            checks: a
                .examples
                .iter()
                .zip(a.reasons)
                .map(|(ids, reason)| Check {
                    object: labels.name(ids[0]),
                    reason,
                })
                .collect(),
            examples: a.examples,
            from,
            to,
        });
    }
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
    fn direct_projection_rejects_off_center_partial_cover_and_disjoint_thin_sheets() {
        let base = || planar([[0., 0.], [1., 0.], [0., 1.]]);
        let mut cover = planar([[0.02, 0.02], [0.1, 0.02], [0.02, 0.1]]);
        cover.uv = [[0.8, 0.8], [1., 0.8], [0.8, 1.]];
        let mut raised = base();
        for p in &mut raised.p {
            p[2] = 5e-7
        }
        let mut acc = Acc::default();
        match_faces(&[base(), cover], &[base(), raised], 1, 0, &mut acc).unwrap();
        assert_eq!(acc.examples, vec![[1, 0, 0], [1, 0, 1]]);
        assert_eq!(acc.removed, 2);
        assert!(acc.from.is_empty());
    }

    #[test]
    fn sample_different_objects_primitives_and_causes_before_more_of_the_same() {
        let mut acc = Acc::default();
        for i in 0..100 {
            acc.miss([5, 0, i], patch::OVERLAP);
        }
        acc.miss([5, 0, 100], patch::GAP);
        acc.miss([5, 1, 0], patch::OVERLAP);
        for i in 0..100 {
            acc.miss([10, 0, i], patch::OVERLAP);
        }
        assert_eq!(acc.missed, 202);
        assert_eq!(acc.examples.len(), MAX_EXAMPLES);
        assert_eq!(
            acc.examples[..5],
            [[5, 0, 0], [10, 0, 0], [5, 1, 0], [5, 0, 100], [5, 0, 1]]
        );
        assert_eq!(acc.reasons[3], patch::GAP);
        for i in 11..50 {
            acc.miss([i, 1, 0], patch::GAP);
        }
        assert_eq!(acc.examples.len(), MAX_EXAMPLES);
        assert_eq!(acc.examples[0], [5, 0, 0]);
        assert_eq!(acc.examples[MAX_EXAMPLES - 1], [16, 1, 0]);
        assert_eq!(acc.reasons[MAX_EXAMPLES - 1], patch::GAP);
    }

    #[test]
    fn diagnostics_stay_bounded_and_hard_stops_name_the_first_face() {
        let old = planar([[0., 0.], [1., 0.], [0., 1.]]);
        let new: Vec<_> = (0..12)
            .map(|_| planar([[2., 2.], [3., 2.], [2., 3.]]))
            .collect();
        let mut acc = Acc::default();
        match_faces(&[old], &new, 0, 2, &mut acc).unwrap();
        assert_eq!(
            (acc.missed, acc.examples.len(), acc.reasons.len()),
            (12, 8, 8)
        );
        let labels = Labels {
            nodes: vec![Label {
                name: Some("Housing".to_string()),
            }],
        };
        let message = labels.first_issue(&acc);
        assert!(message.contains("Housing，图元 #2，三角面 #0"));
        assert!(message.contains("悬空"));
        assert!(!message.contains("["));
    }

    #[test]
    fn tilted_nearby_sheets_keep_their_own_uv() {
        let layer = |offset: f64| {
            let mut t = planar([[0., 0.], [1., 0.], [0., 1.]]);
            for p in &mut t.p {
                p[2] = p[0] + p[1] + offset;
            }
            if offset > 0. {
                t.uv.reverse();
            }
            t
        };
        let mut acc = Acc::default();
        match_faces(
            &[layer(0.), layer(0.0000002)],
            &[layer(0.0000002), layer(0.), layer(0.0000004)],
            2,
            0,
            &mut acc,
        )
        .unwrap();
        assert_eq!((acc.removed, acc.examples), (0, vec![[2, 0, 2]]));
        assert_eq!(acc.from, acc.to);
    }

    #[test]
    fn spatial_search_visits_long_strips_only_once_and_keeps_non_center_overlaps() {
        let mut old: Vec<_> = (0..128)
            .map(|i| {
                let x = i as f64 / 128.;
                planar([[x, 0.], [x + 1. / 128., 0.], [x, 1.]])
            })
            .collect();
        old.push(planar([[0.98, 0.01], [0.99, 0.01], [0.98, 0.02]]));
        let tree = spatial::Index::new(&old);
        for (i, f) in old[..128].iter().enumerate() {
            let selected: Vec<_> = tree.query(f).collect();
            assert!(selected.contains(&i));
            assert!(selected.len() <= 2);
        }
        let all = planar([[0., 0.], [1., 0.], [0., 1.]]);
        let mut ids: Vec<_> = tree.query(&all).collect();
        ids.sort_unstable();
        assert_eq!(ids, (0..old.len()).collect::<Vec<_>>());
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
    restored_order: bool,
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
        let issue = |side: &str, error: Box<dyn std::error::Error>| {
            format!(
                "「{name}」{side}模型 {} 图元 #{}：{error}",
                Labels::read(old).name(b.node),
                b.primitive
            )
        };
        let from = faces(&source, true).map_err(|e| issue("原", e))?;
        let to = tile_destination(&target).map_err(|e| issue("新", e))?;
        // Unchanged position and index rows give direct correspondence,
        // including intentional coincident shells.
        let direct = source.positions.shape.count == target.positions.shape.count
            && source.vertex_order().eq(target.vertex_order())
            && from.iter().zip(&to).all(|(l, r)| l.p == r.p);
        let initial = if direct { &source.uv } else { &target.uv };
        let mut values: Vec<UV> = (0..target.positions.shape.count)
            .map(|i| initial.as_ref().map_or([0.; 2], |uv| uv.vector(i)))
            .collect();
        if !direct {
            collect_faces(
                &from,
                &to,
                b.node,
                b.primitive,
                restored_order && super::reorder::same_uv(&source, &target),
                &mut part,
            )?;
            if part.missed > 0 {
                return Err(format!(
                    "「{name}」有 {} 个 UDIM 面无法唯一匹配，未更新{}",
                    part.missed,
                    Labels::read(old).first_issue(&part)
                )
                .into());
            }
            let mut visited = vec![false; values.len()];
            for (corner, (i, bytes)) in target
                .vertex_order()
                .zip(part.from.chunks_exact(8))
                .enumerate()
            {
                let uv =
                    [0, 4].map(|k| f32::from_le_bytes(bytes[k..k + 4].try_into().unwrap()) as f64);
                if visited[i] && (0..2).any(|j| (values[i][j] - uv[j]).abs() > 1e-6) {
                    return Err(
                        format!("「{name}」新网格合并了 UDIM 接缝，请先拆分接缝顶点。{}，图元 #{}，三角面 #{}",Labels::read(old).name(b.node),b.primitive,corner/3).into(),
                    );
                }
                values[i] = uv;
                visited[i] = true;
            }
        }
        let count = counts.entry(name.into()).or_default();
        count.0 += to.len();
        count.1 += part.removed;
        if target
            .uv
            .as_ref()
            .is_some_and(|uv| values.iter().enumerate().all(|(i, v)| *v == uv.vector(i)))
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
            checks: vec![],
            from: String::new(),
            to: String::new(),
        })
        .collect::<Vec<_>>();
    results.sort_by(|a, b| a.material.cmp(&b.material));
    Ok(results)
}
