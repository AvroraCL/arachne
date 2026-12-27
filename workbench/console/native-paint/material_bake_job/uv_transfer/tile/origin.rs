//! Record just the moved triangles, shared by all channels on one tile.
//! The old PNGs are already registered, so retain references, never copies.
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

fn update(hash: &mut Sha256, corner: usize, points: &[[f64; 2]]) {
    hash.update((corner as u64).to_le_bytes());
    for p in points {
        for v in p {
            hash.update((*v as f32).to_le_bytes());
        }
    }
}

// Both encoded UV streams contain every triangle in material order. Include
// triangle offsets so equal-looking islands cannot reuse each other's ink.
// If any moved triangle or its starting UV differs, use the current images.
pub(super) struct Moved {
    pub guard: Option<super::manual::Guard>,
    pub src: Vec<[f64; 2]>,
    pub dst: Vec<[f64; 2]>,
    before: String,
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
        .then(|| super::manual::Guard::new(&src, &dst, job.side, job.tangents, job.tile))
        .transpose()?;
    let (mut before, mut after) = (Sha256::new(), Sha256::new());
    let mut count = 0;
    for i in (0..src.len()).step_by(3) {
        if src[i..i + 3] == dst[i..i + 3] {
            continue;
        }
        if job.remember {
            update(&mut before, i, &src[i..i + 3]);
            update(&mut after, i, &dst[i..i + 3]);
        }
        src.copy_within(i..i + 3, count);
        dst.copy_within(i..i + 3, count);
        count += 3;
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
        src,
        dst,
        before: digest_hex(before.finalize()),
        after: digest_hex(after.finalize()),
    })
}

#[derive(Deserialize)]
pub(super) struct Group {
    pub indices: Vec<usize>,
    pub origin: Option<Origin>,
}

pub(super) fn groups(job: &mut Job, moved: &Moved) -> Result<Vec<Group>> {
    let mut groups = std::mem::take(&mut job.groups);
    if groups.is_empty() {
        groups.push(Group {
            indices: (0..job.assets.len()).collect(),
            origin: job.origin.take(),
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
        match group.origin.as_mut() {
            Some(prior) if prior.at == moved.before => {
                if prior.assets.len() != group.indices.len()
                    || prior.assets.iter().any(|id| !valid_sha256(id))
                {
                    return Err("瓦片原图登记无效".into());
                }
                prior.at.clone_from(&moved.after);
            }
            _ => group.origin = None,
        }
    }
    if claimed.len() != job.assets.len() {
        return Err("瓦片素材分组缺失".into());
    }
    Ok(groups)
}

impl Group {
    pub fn record(self, job: &Job, moved: &Moved) -> Result<Origin> {
        if let Some(prior) = self.origin {
            return Ok(prior);
        }
        Ok(Origin {
            from: encode(&moved.src)?,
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
            margin: 3,
            root: Default::default(),
            assets: vec!["b".repeat(64)],
            remember: true,
            from: encode(&uv.concat()).unwrap(),
            to: encode(&next.concat()).unwrap(),
            origin,
            groups: vec![],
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
    fn each_channel_has_one_owner() {
        for indices in [vec![0], vec![0, 0], vec![0, 2], vec![]] {
            let mut request = job(&[B, B], &[C, B], None);
            request.assets.push("c".repeat(64));
            request.groups.push(Group {
                indices,
                origin: None,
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
