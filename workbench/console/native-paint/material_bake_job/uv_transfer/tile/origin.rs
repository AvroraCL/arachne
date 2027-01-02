//! Record just the moved triangles, shared by all channels on one tile.
//! The old PNGs are already registered, so retain references, never copies.
use super::scope::{overlay, Scope, Selection};
use super::{decode, valid_sha256, Job, Result};
use crate::file_hash::digest_hex;
use base64::{engine::general_purpose::STANDARD, Engine};
use flate2::{write::ZlibEncoder, Compression};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::HashSet;
use std::io::{BufWriter, Write};

#[derive(Serialize, Deserialize)]
pub(super) struct Origin {
    pub from: String,
    pub at: String,
    pub assets: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    scope: Option<Scope>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    sheet: Option<Sheet>,
    // Reply only: the preceding image was verified and reused, not staged.
    #[serde(skip_deserializing)]
    restored: bool,
}

// Additional origin for a future pack of separately edited components.
// Do not use it for a partial projection: the current image is the only
// safe baseline for previously moved charts outside the new selection.
#[derive(Serialize, Deserialize)]
struct Sheet {
    from: String,
    assets: Vec<String>,
    scope: Scope,
}

fn encode(points: &[[f64; 2]]) -> Result<String> {
    let mut bytes = BufWriter::new(ZlibEncoder::new(Vec::new(), Compression::fast()));
    for p in points {
        for v in p {
            bytes.write_all(&(*v as f32).to_le_bytes())?;
        }
    }
    Ok(STANDARD.encode(bytes.into_inner()?.finish()?))
}

fn part_key(hash: &mut Sha256, node: usize, primitive: usize) {
    hash.update(b"tile-part-v1");
    hash.update((node as u64).to_le_bytes());
    hash.update((primitive as u64).to_le_bytes());
}

fn update(hash: &mut Sha256, corner: usize, points: &[[f64; 2]]) {
    hash.update((corner as u64).to_le_bytes());
    for p in points {
        for v in p {
            hash.update((*v as f32).to_le_bytes());
        }
    }
}

// Use stable node, primitive and local corner IDs to survive a material fork.
// Old records used material-wide offsets. Only accept those records when
// the complete legacy stream still matches, including all starting UVs.
pub(super) struct Moved {
    pub guard: Option<super::manual::Guard>,
    pub src: Vec<[f64; 2]>,
    pub dst: Vec<[f64; 2]>,
    selection: Option<Selection>,
    before: String,
    legacy_before: Option<String>,
    after: String,
}

pub(super) fn compact(job: &Job) -> Result<Moved> {
    let mut src = decode(&job.from)?;
    let mut dst = decode(&job.to)?;
    if src.len() != dst.len() {
        return Err("UV 对应表面数不匹配".into());
    }
    let guard = job
        .manual
        .then(|| {
            super::manual::Guard::new(
                &src,
                &dst,
                job.side,
                job.tangents,
                job.tile,
                job.destination.unwrap_or(job.tile),
                job.destination.is_some() && job.backgrounds.is_empty(),
            )
        })
        .transpose()?;
    let (mut before, mut after) = (Sha256::new(), Sha256::new());
    let keyed = !job.parts.is_empty();
    let mut legacy = (keyed
        && (job.origin.is_some() || job.groups.iter().any(|g| g.origin.is_some())))
    .then(Sha256::new);
    let all = [[0, 0, src.len()]];
    let parts = if keyed { job.parts.as_slice() } else { &all };
    let mut selection = Selection::new(job, &src, &dst);
    let mut seen = HashSet::new();
    let mut count = 0;
    let mut start = 0;
    for &[node, primitive, corners] in parts {
        if corners == 0
            || corners % 3 != 0
            || corners > src.len() - start
            || !seen.insert((node, primitive))
        {
            return Err("瓦片图元范围无效".into());
        }
        let end = start + corners;
        for i in (start..end).step_by(3) {
            if src[i..i + 3] == dst[i..i + 3] {
                continue;
            }
            if let Some(selection) = &mut selection {
                selection.include(i);
            }
            if job.remember {
                if keyed {
                    for hash in [&mut before, &mut after] {
                        part_key(hash, node, primitive);
                    }
                }
                if let Some(old) = legacy.as_mut() {
                    update(old, i, &src[i..i + 3]);
                }
                update(&mut before, i - start, &src[i..i + 3]);
                update(&mut after, i - start, &dst[i..i + 3]);
            }
            src.copy_within(i..i + 3, count);
            dst.copy_within(i..i + 3, count);
            count += 3;
        }
        start = end;
    }
    if start != src.len() {
        return Err("瓦片图元与 UV 面数不匹配".into());
    }
    if count == 0 {
        return Err("瓦片布局没有变化".into());
    }
    src.truncate(count);
    dst.truncate(count);
    src.shrink_to_fit();
    dst.shrink_to_fit();
    Ok(Moved {
        guard,
        selection,
        src,
        dst,
        before: digest_hex(before.finalize()),
        legacy_before: legacy.map(|old| digest_hex(old.finalize())),
        after: digest_hex(after.finalize()),
    })
}

#[derive(Deserialize)]
pub(super) struct Group {
    pub indices: Vec<usize>,
    pub origin: Option<Origin>,
    #[serde(skip)]
    pending: Option<Sheet>,
}

fn broaden(
    selection: &Selection,
    scope: &Scope,
    from: &str,
    moved: &Moved,
) -> Result<Option<String>> {
    let Some(offsets) = selection.offsets(scope) else {
        return Ok(None);
    };
    let mut source = moved.src.clone();
    if overlay(&mut source, &decode(from)?, &offsets).is_none() {
        return Ok(None);
    }
    Ok(Some(encode(&source)?))
}

impl Origin {
    fn advance(&mut self, moved: &Moved, pending: &mut Option<Sheet>) -> Result<bool> {
        let exact = self.at == moved.before || moved.legacy_before.as_ref() == Some(&self.at);
        let sheet = self.sheet.take();
        let verified = moved
            .selection
            .as_ref()
            .zip(self.scope.as_ref())
            .filter(|(s, prior)| s.matches(prior, &self.at));
        if let Some((s, prior)) = verified {
            let sheet = sheet.filter(|x| {
                x.assets.len() == self.assets.len()
                    && x.assets.iter().all(|id| valid_sha256(id))
                    && s.matches(&x.scope, &self.at)
            });
            if let Some(supplement) = sheet.as_ref() {
                if let Some(from) = broaden(s, &supplement.scope, &supplement.from, moved)? {
                    self.assets.clone_from(&supplement.assets);
                    self.from = from;
                    self.scope = s.record(&moved.after);
                    self.at.clone_from(&moved.after);
                    return Ok(true);
                }
            }
            let projected = if exact {
                None
            } else {
                broaden(s, prior, &self.from, moved)?
            };
            if sheet.is_some() || (!exact && projected.is_none()) {
                let (scope, from, assets) = sheet
                    .as_ref()
                    .map(|o| (&o.scope, &o.from, &o.assets))
                    .unwrap_or((prior, &self.from, &self.assets));
                if let Some((scope, uv)) = s.union(scope, from, &moved.src, &moved.after) {
                    let from = encode(&uv)?;
                    if from.len() <= 2 << 20 {
                        *pending = Some(Sheet {
                            scope,
                            from,
                            assets: assets.clone(),
                        });
                    }
                }
            }
            if let Some(from) = projected {
                self.from = from;
            } else if !exact {
                return Ok(false);
            }
        } else if !exact {
            return Ok(false);
        }
        self.scope = verified.and_then(|(s, _)| s.record(&moved.after));
        self.sheet = pending.take();
        self.at.clone_from(&moved.after);
        Ok(true)
    }
}

pub(super) fn groups(job: &mut Job, moved: &Moved) -> Result<Vec<Group>> {
    let mut groups = std::mem::take(&mut job.groups);
    if groups.is_empty() {
        groups.push(Group {
            indices: (0..job.assets.len()).collect(),
            origin: job.origin.take(),
            pending: None,
        });
    }
    let mut claimed = HashSet::new();
    for group in &mut groups {
        if group.indices.is_empty()
            || group
                .indices
                .iter()
                .any(|&i| i >= job.assets.len() || !claimed.insert(i))
        {
            return Err("瓦片素材分组无效".into());
        }
        if !job.remember {
            group.origin = None;
            continue;
        }
        if let Some(prior) = group.origin.as_mut() {
            if !prior.advance(moved, &mut group.pending)? {
                group.origin = None;
            } else if prior.assets.len() != group.indices.len()
                || prior.assets.iter().any(|id| !valid_sha256(id))
            {
                return Err("瓦片原图登记无效".into());
            }
        }
    }
    if claimed.len() != job.assets.len() {
        return Err("瓦片素材分组缺失".into());
    }
    Ok(groups)
}

impl Group {
    // Restoring the last component to its starting coordinates reuses the
    // previous PNG. Other components in that image may still be resized.
    // Rebuild their exact part-local keys so subsequent resets can recover
    // the *first* image too. No new UV history if everything is restored.
    pub fn residual(
        self,
        job: &Job,
        moved: &Moved,
        layout: &mut Option<Vec<[f64; 2]>>,
    ) -> Result<Option<Origin>> {
        let (Some(sheet), Some(selection)) =
            (self.origin.and_then(|o| o.sheet), moved.selection.as_ref())
        else {
            return Ok(None);
        };
        if layout.is_none() {
            *layout = Some(decode(&job.to)?);
        }
        let target = layout.as_deref().unwrap();
        let mut original = decode(&sheet.from)?;
        let mut retained = selection.cleared();
        let mut hash = Sha256::new();
        let (mut start, mut part, mut cursor, mut kept) = (0, 0, 0, 0);
        // The sheet was constructed by Selection::union from validated
        // material ranges in this very transaction.
        for [a, b] in sheet.scope.runs {
            if a >= b || b > target.len() || b - a > original.len() - cursor {
                return Err("瓦片复位范围无效".into());
            }
            for i in (a..b).step_by(3) {
                let current = &target[i..i + 3];
                if current != &original[cursor..cursor + 3] {
                    while i >= start + job.parts[part][2] {
                        start += job.parts[part][2];
                        part += 1;
                    }
                    let [node, primitive, _] = job.parts[part];
                    part_key(&mut hash, node, primitive);
                    update(&mut hash, i - start, current);
                    retained.include(i);
                    original.copy_within(cursor..cursor + 3, kept);
                    kept += 3;
                }
                cursor += 3;
            }
        }
        if kept == 0 {
            return Ok(None);
        }
        let at = digest_hex(hash.finalize());
        Ok(Some(Origin {
            from: encode(&original[..kept])?,
            scope: retained.record(&at),
            at,
            assets: sheet.assets,
            sheet: None,
            restored: true,
        }))
    }

    pub fn record(self, job: &Job, moved: &Moved) -> Result<Origin> {
        if let Some(prior) = self.origin {
            return Ok(prior);
        }
        Ok(Origin {
            from: encode(&moved.src)?,
            sheet: self.pending,
            restored: false,
            scope: moved
                .selection
                .as_ref()
                .and_then(|s| s.record(&moved.after)),
            at: moved.after.clone(),
            assets: self
                .indices
                .iter()
                .map(|&i| job.assets[i].clone())
                .collect(),
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn lookup(mut job: Job) -> Result<(Option<super::super::Lookup>, Option<Origin>)> {
        let moved = compact(&job)?;
        let group = groups(&mut job, &moved)?.remove(0);
        Ok((
            super::super::lookup(&job, &moved, group.origin.as_ref())?,
            Some(group.record(&job, &moved)?),
        ))
    }
    type Face = [[f64; 2]; 3];
    const A: Face = [[1.125, -0.25], [1.375, -0.25], [1.25, -0.5]];
    const B: Face = [[1.625, -0.25], [1.875, -0.25], [1.75, -0.5]];
    const C: Face = [[1.25, -0.5], [1.5, -0.5], [1.375, -0.75]];
    fn job(uv: &[Face], next: &[Face], origin: Option<Origin>) -> Job {
        Job {
            side: 512,
            tile: 1012,
            destination: None,
            backgrounds: vec![],
            margin: 3,
            root: Default::default(),
            assets: vec!["b".repeat(64)],
            remember: true,
            from: encode(&uv.concat()).unwrap(),
            to: encode(&next.concat()).unwrap(),
            origin,
            groups: vec![],
            parts: vec![],
            manual: false,
            tangents: false,
        }
    }
    fn prior() -> Origin {
        let mut first = job(&[A, B], &[B, B], None);
        first.assets[0] = "a".repeat(64);
        let origin = lookup(first).unwrap().1.unwrap();
        assert_eq!(decode(&origin.from).unwrap(), A);
        origin
    }
    #[test]
    fn original_pixels_when_reversed_and_current_pixels_for_other_faces() {
        let (map, origin) = lookup(job(&[B, B], &[A, B], Some(prior()))).unwrap();
        assert!(map.is_none());
        assert_eq!(origin.unwrap().assets[0], "a".repeat(64));
        for (start, end) in [([B, B], [B, C]), ([C, B], [A, B]), ([B, B], [C, A])] {
            let request = job(&start, &end, Some(prior()));
            assert_eq!(lookup(request).unwrap().1.unwrap().assets, ["b".repeat(64)]);
        }
    }
    #[test]
    fn detached_part_keeps_history_but_another_object_or_local_face_cannot_borrow_it() {
        for (node, slot, matched) in [(3, 1, true), (2, 1, false), (3, 0, false)] {
            let mut first = job(&[A, B], &[A, C], None);
            first.assets[0] = "a".repeat(64);
            first.parts = vec![[2, 1, 3], [3, 1, 3]];
            let previous = lookup(first).unwrap().1;
            let mut detached = job(&[C], &[B], previous);
            detached.parts = vec![[node, slot, 3]];
            let (map, origin) = lookup(detached).unwrap();
            assert_eq!(map.is_none(), matched);
            assert_eq!(
                origin.unwrap().assets[0],
                if matched { "a" } else { "b" }.repeat(64)
            );
        }
        let mut current = job(&[B, B], &[A, B], Some(prior()));
        current.parts = vec![[5, 0, 6]];
        assert!(lookup(current).unwrap().0.is_none());
    }
    #[test]
    fn expanding_selection_keeps_original_uvs_for_interleaved_faces() {
        let parts = vec![[7, 1, 9], [8, 0, 6]];
        let mut first = job(&[A, B, A, B, A], &[A, C, A, C, A], None);
        first.parts = parts.clone();
        first.assets[0] = "a".repeat(64);
        let original = lookup(first).unwrap().1;
        let mut next = job(&[A, C, A, C, A], &[B, A, A, A, C], original);
        next.parts = parts.clone();
        let record = lookup(next).unwrap().1.unwrap();
        assert_eq!(record.assets, ["a".repeat(64)]);
        assert_eq!(decode(&record.from).unwrap(), [A, B, B, A].concat());
        let mut restore = job(&[B, A, A, A, C], &[A, B, C, B, A], Some(record));
        restore.parts = parts;
        let record = lookup(restore).unwrap().1.unwrap();
        assert_eq!(record.assets, ["a".repeat(64)]);
        assert_eq!(decode(&record.from).unwrap(), [A, B, A, B, A].concat());
    }

    #[test]
    fn expanding_selection_requires_verified_scope_and_all_previous_faces() {
        for scenario in [
            "disjoint",
            "partial",
            "other part",
            "changed",
            "legacy",
            "damaged",
        ] {
            let mut first = job(&[A, B, A], &[C, B, C], None);
            first.parts = vec![[7, 1, 9]];
            first.assets[0] = "a".repeat(64);
            let mut origin = lookup(first).unwrap().1.unwrap();
            let mut src = [C, B, C];
            let mut dst = [A, C, A];
            let mut parts = vec![[7, 1, 9]];
            match scenario {
                "disjoint" => dst = [C, C, C],
                "partial" => dst[0] = C,
                "other part" => parts[0][1] = 0,
                "changed" => src[1] = A,
                "legacy" => origin.scope = None,
                "damaged" => origin.at = "e".repeat(64),
                _ => unreachable!(),
            }
            let mut next = job(&src, &dst, Some(origin));
            next.parts = parts;
            let record = lookup(next).unwrap().1.unwrap();
            assert_eq!(record.assets, ["b".repeat(64)], "{scenario}");
        }
    }

    #[test]
    fn only_moves_wholly_inside_the_same_other_page_can_be_skipped() {
        let primary = |face: Face| face.map(|[u, v]| [u - 1., v + 1.]);
        let crossing = [[0.9, 0.6], [1.1, 0.6], [0.9, 0.8]];
        for (other, allowed) in [
            (primary(C), true),
            (A, false),
            (A.map(|[u, v]| [u, v + 1.]), false),
            (crossing, false),
        ] {
            let mut first = job(&[A, primary(A), B], &[C, primary(A), B], None);
            first.parts = vec![[7, 1, 9]];
            first.assets[0] = "a".repeat(64);
            let prior = lookup(first).unwrap().1;
            let mut next = job(&[C, other, B], &[B, other, A], prior);
            next.parts = vec![[7, 1, 9]];
            let record = lookup(next).unwrap().1.unwrap();
            assert_eq!(record.assets[0], if allowed { "a" } else { "b" }.repeat(64));
        }
    }

    #[test]
    fn separate_edits_preserve_neighbors_until_every_chart_is_selected() {
        let run = |from: [Face; 3], to: [Face; 3], id: &str, prior| {
            let mut request = job(&from[..], &to[..], prior);
            request.assets = vec![id.repeat(64)];
            request.parts = vec![[7, 1, 9]];
            lookup(request).unwrap().1.unwrap()
        };
        let first = run([A, B, A], [C, B, A], "a", None);
        let second = run([C, B, A], [C, A, A], "b", Some(first));
        assert_eq!(second.assets, ["b".repeat(64)]);
        let third = run([C, A, A], [C, A, B], "c", Some(second));
        assert_eq!(third.assets, ["c".repeat(64)]);
        let sheet = third.sheet.as_ref().unwrap();
        assert_eq!(sheet.assets, ["a".repeat(64)]);
        assert_eq!(decode(&sheet.from).unwrap(), [A, B, A].concat());
        let full = run([C, A, B], [A, B, C], "d", Some(third));
        assert!(full.sheet.is_none());
        assert_eq!(full.assets, ["a".repeat(64)]);
        assert_eq!(decode(&full.from).unwrap(), [A, B, A].concat());
    }

    #[test]
    fn partial_reset_leaves_the_first_component_available() {
        let step = |src: [Face; 2], dst: [Face; 2], id: &str, origin| {
            let mut work = job(&src, &dst, origin);
            work.parts = vec![[5, 1, 3], [8, 2, 3]];
            work.assets = vec![id.repeat(64)];
            work
        };
        let first = lookup(step([A, B], [A, C], "a", None)).unwrap().1;
        let second = lookup(step([A, C], [B, C], "b", first)).unwrap().1;
        let mut reset = step([B, C], [A, C], "c", second);
        let moved = compact(&reset).unwrap();
        let group = groups(&mut reset, &moved).unwrap().remove(0);
        assert_eq!(group.origin.as_ref().unwrap().assets, ["b".repeat(64)]);
        let residual = group.residual(&reset, &moved, &mut None).unwrap().unwrap();
        assert!(residual.restored);
        assert_eq!(decode(&residual.from).unwrap(), B);
        let (projection, record) = lookup(step([A, C], [A, B], "b", Some(residual))).unwrap();
        assert!(projection.is_none());
        assert_eq!(record.unwrap().assets, ["a".repeat(64)]);
    }

    #[test]
    fn malformed_part_ranges_are_rejected() {
        for parts in [
            vec![[2, 1, 3]],
            vec![[2, 1, 7]],
            vec![[1, 0, 3], [1, 0, 3]],
            vec![[0, 0, usize::MAX]],
        ] {
            let mut request = job(&[A, B], &[B, B], None);
            request.parts = parts;
            assert!(compact(&request).is_err());
        }
    }
    #[test]
    fn each_channel_has_one_owner() {
        for indices in [vec![0], vec![0, 0], vec![0, 2], vec![]] {
            let mut request = job(&[B, B], &[C, B], None);
            request.assets.push("c".repeat(64));
            request.groups.push(Group {
                indices,
                origin: None,
                pending: None,
            });
            let moved = compact(&request).unwrap();
            assert!(groups(&mut request, &moved).is_err());
        }
    }
    #[test]
    fn repeated_layout_matches_direct_sample_and_refuses_bad_record() {
        let actual = lookup(job(&[B, B], &[C, B], Some(prior())))
            .unwrap()
            .0
            .unwrap();
        let expected = lookup(job(&[A, B], &[C, B], None)).unwrap().0.unwrap();
        assert_eq!(actual.cells, expected.cells);
        let mut record = prior();
        record.from = encode(&[A, B].concat()).unwrap();
        assert!(lookup(job(&[B, B], &[C, B], Some(record))).is_err());
    }
}
