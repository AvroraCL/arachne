//! Compose compatible historical UV operations before building large pixel maps.
//! Never modify the project or discard an intervening paint/mask boundary.
#[path = "history_pages.rs"]
mod pages;
use super::{LayoutChange, Result, LIMIT};
use base64::{engine::general_purpose::STANDARD, read::DecoderReader, Engine};
use flate2::read::ZlibDecoder;
use std::io::Read;

fn trailer(data: &str) -> Option<[u8; 4]> {
    let bytes = data.as_bytes();
    let suffix = STANDARD
        .decode(&bytes[bytes.len().saturating_sub(12)..])
        .ok()?;
    suffix.last_chunk().copied()
}

fn candidate(a: &str, b: &str) -> bool {
    a == b || trailer(a).is_some_and(|end| Some(end) == trailer(b))
}

// A matching zlib checksum alone is not evidence of identical coordinates.
// Stream in whole triangles to avoid allocating a second dense geometry copy.
fn equal_size(a: &str, b: &str) -> Result<Option<u64>> {
    const BLOCK: u64 = 48 * 1024;
    let stream = |s| ZlibDecoder::new(DecoderReader::new(s, &STANDARD));
    let identical = a == b;
    let mut left = stream(a.as_bytes());
    let mut right = stream(b.as_bytes());
    let mut size = 0;
    let mut x = Vec::new();
    let mut y = Vec::new();
    loop {
        x.clear();
        left.by_ref().take(BLOCK).read_to_end(&mut x)?;
        if !identical {
            y.clear();
            right.by_ref().take(BLOCK).read_to_end(&mut y)?;
            if x != y {
                return Ok(None);
            }
        }
        size += x.len() as u64;
        if size == 0 || size > LIMIT || x.len() % 24 != 0 {
            return Err("UV 对应表长度无效".into());
        }
        if x.chunks_exact(4)
            .any(|p| !f32::from_le_bytes(p.try_into().unwrap()).is_finite())
        {
            return Err("UV 对应表坐标无效".into());
        }
        if x.len() < BLOCK as usize {
            return Ok(Some(size));
        }
    }
}

fn shared_corners(a: &str, b: &str) -> Result<Option<u64>> {
    if !candidate(a, b) {
        return Ok(None);
    }
    equal_size(a, b)
}

pub(super) fn reduce(changes: Vec<LayoutChange>) -> Result<Vec<LayoutChange>> {
    let mut kept: Vec<LayoutChange> = Vec::with_capacity(changes.len());
    for mut current in changes {
        if shared_corners(&current.from, &current.to)?.is_some() {
            continue;
        }
        let Some(last) = kept.last_mut() else {
            kept.push(current);
            continue;
        };
        if last.layers != current.layers {
            // Preserve both edit boundaries. Reuse the same encoding only
            // when proved identical so images can use the direct lookup.
            if last.to != current.from && shared_corners(&last.to, &current.from)?.is_some() {
                current.from.clone_from(&last.to);
            }
            kept.push(current);
            continue;
        }
        let Some(middle) = shared_corners(&last.to, &current.from)? else {
            if pages::continuous(last, &current)? {
                last.to = current.to;
            } else {
                kept.push(current);
            }
            continue;
        };
        // No stroke count, mask or layer changed in the intermediate layout.
        // Check both end sizes before discarding any intermediate geometry.
        if let Some(endpoints) = shared_corners(&last.from, &current.to)? {
            if endpoints != middle {
                return Err("UV 对应表面数不匹配".into());
            }
            kept.pop();
        } else {
            if equal_size(&last.from, &last.from)? != Some(middle)
                || equal_size(&current.to, &current.to)? != Some(middle)
            {
                return Err("UV 对应表面数不匹配".into());
            }
            last.to = current.to;
        }
    }
    // Only the single surviving boundary can be removed unconditionally.
    // Older compositions may still need their intermediate projections.
    if kept.len() == 1 && pages::primary_restored(&kept[0])? {
        kept.clear();
    }
    Ok(kept)
}

#[cfg(test)]
mod tests {
    use super::*;
    use flate2::{write::ZlibEncoder, Compression};
    use serde_json::json;
    use std::io::Write;
    fn pack(x: f32, count: usize, level: u32) -> String {
        let mut writer = ZlibEncoder::new(Vec::new(), Compression::new(level));
        writer
            .write_all(&x.to_le_bytes().repeat(count * 6))
            .unwrap();
        STANDARD.encode(writer.finish().unwrap())
    }
    fn change(from: &str, to: &str, paint: usize) -> LayoutChange {
        serde_json::from_value(json!({"from":from,"to":to,"layers":[{"id":"ink","mask":null,"strokes":0,"paint":paint}]})).unwrap()
    }
    #[test]
    fn mixed_codecs_at_exact_block_boundary_and_distinct_layers() {
        let a = pack(0., 2048, 0);
        let b = pack(0.7, 2048, 1);
        let c = pack(0.7, 2048, 9);
        let d = pack(0., 2048, 9);
        assert!(reduce(vec![change(&a, &b, 1), change(&c, &d, 1)])
            .unwrap()
            .is_empty());
        assert_eq!(
            reduce(vec![change(&a, &b, 1), change(&c, &d, 2)])
                .unwrap()
                .len(),
            2
        );
        assert!(reduce(vec![change(&a, &d, 1)]).unwrap().is_empty());
    }
    #[test]
    fn compress_only_continuous_runs_between_matching_boundaries() {
        let a = pack(0., 33, 0);
        let b = pack(0.7, 33, 1);
        let b2 = pack(0.7, 33, 9);
        let c = pack(0.3, 33, 9);
        let merged = reduce(vec![change(&a, &b, 1), change(&b2, &c, 1)]).unwrap();
        assert_eq!(merged.len(), 1);
        assert_eq!(merged[0].from, a);
        assert_eq!(merged[0].to, c);
        let separate = reduce(vec![change(&a, &b, 1), change(&b2, &c, 2)]).unwrap();
        assert_eq!(separate.len(), 2);
        assert_eq!(separate[0].to, separate[1].from);
        assert_eq!(separate[1].layers[0].paint, 2);
        let disconnected = reduce(vec![change(&a, &b, 1), change(&a, &c, 1)]).unwrap();
        assert_eq!(disconnected.len(), 2);
        let wrong = pack(0.7, 34, 9);
        assert!(reduce(vec![change(&a, &wrong, 1), change(&wrong, &c, 1)]).is_err());
        assert!(reduce(vec![change(&a, &b, 1), change(&b2, &wrong, 1)]).is_err());
    }
    #[test]
    fn equal_checksums_never_substitute_for_matching_coordinates() {
        // +1, -1, -1, +1 gives zero change in both Adler sums.
        let a = pack(f32::from_le_bytes([1, 0, 0, 1]), 1, 0);
        let b = pack(f32::from_le_bytes([0, 1, 1, 0]), 1, 0);
        assert_ne!(a, b);
        assert!(candidate(&a, &b));
        assert_eq!(reduce(vec![change(&a, &b, 0)]).unwrap().len(), 1);
    }
    #[test]
    fn endpoints_cannot_hide_invalid_intermediate_uvs() {
        let a = pack(0., 1, 0);
        for b in [pack(0.7, 2, 0), pack(f32::NAN, 1, 0), pack(0., 0, 0)] {
            assert!(reduce(vec![change(&a, &b, 0), change(&b, &a, 0)]).is_err());
        }
    }
}
