//! Large animated/HDR drafts often differ by a few numbers between saves.
//! Gzip already supports concatenated members. Reuse their compressed bytes in
//! the native worker but write a complete, independently recoverable snapshot.
//! Files and undo/redo never depend on this cache or an earlier snapshot.
use sha2::{Digest, Sha256};
use std::cell::RefCell;
use std::collections::HashMap;
use std::sync::Arc;
use std::thread;

const MIB: usize = 1024 * 1024;
const CHUNK: usize = 2 * MIB;
const CAP: usize = 32 * MIB;
const WINDOW: std::ops::RangeInclusive<usize> = 4 * MIB..=128 * MIB;
type Compressor = fn(&[u8]) -> Option<Vec<u8>>;
type Hash = [u8; 32];
type Cache = HashMap<Hash, Arc<[u8]>>;

thread_local! {
    static PREVIOUS: RefCell<Cache> = RefCell::new(Cache::new());
}

struct Block<'a> {
    input: &'a [u8],
    key: Hash,
    gzip: Option<Arc<[u8]>>,
}

// Align again at the start of very large fields. Changing 0.1 to 0.025
// before the sky must not shift every subsequent block by two bytes.
fn blocks(input: &[u8]) -> Vec<Block<'_>> {
    let mut offsets = vec![0, input.len()];
    for marker in [
        br#""hdr":""#.as_slice(),
        br#""animation":{"#,
        br#""tracks":["#,
    ] {
        if let Some(index) = memchr::memmem::find(input, marker) {
            offsets.push(index + marker.len());
        }
    }
    // An edited opacity, layer name or transform can also shift every
    // packed brush block. Keep the first anchor and resync about once per
    // MiB, never per stroke, so a long brush session has bounded overhead.
    let mut next = 0;
    for index in memchr::memmem::find_iter(input, br#""strokeBlock":"H4sI"#) {
        if index >= next {
            offsets.push(index);
            next = index + MIB;
        }
    }
    offsets.sort_unstable();
    let mut blocks: Vec<_> = offsets
        .windows(2)
        .flat_map(|w| input[w[0]..w[1]].chunks(CHUNK))
        .map(|input| Block {
            input,
            key: [0; 32],
            gzip: None,
        })
        .collect();
    let fingerprint = |block: &mut Block<'_>| {
        block.key = Sha256::digest(block.input).into();
        Some(())
    };
    if parallel(&mut blocks, fingerprint).is_none() {
        for block in &mut blocks {
            fingerprint(block);
        }
    }
    blocks
}

// Match only the same member position, never search the other blocks.
// Unchanged ranges borrow the working document; there is no decoded cache.
pub(super) fn members(input: &[u8]) -> impl Iterator<Item = Option<(&[u8], Arc<[u8]>)>> {
    let mut hints = Vec::new();
    if WINDOW.contains(&input.len()) {
        PREVIOUS.with(|cache| {
            let cache = cache.borrow();
            if !cache.is_empty() {
                hints.extend(blocks(input).into_iter().map(|block| {
                    cache
                        .get(&block.key)
                        .map(|bytes| (block.input, bytes.clone()))
                }));
            }
        });
    }
    hints.into_iter()
}

// Stripe large ranges across a bounded set of workers. A large sky and
// a sparse clip compress at very different speeds. The block list itself
// never moves, so the bytes and the cache eviction order stay unchanged.
fn parallel<T: Send>(items: &mut [T], apply: impl Fn(&mut T) -> Option<()> + Sync) -> Option<()> {
    let count = if items.len() < 4 {
        1
    } else {
        thread::available_parallelism().map_or(1, |n| n.get().min(4))
    };
    if count == 1 {
        return items.iter_mut().try_for_each(apply);
    }
    let mut batches: Vec<Vec<_>> = (0..count).map(|_| Vec::new()).collect();
    for (i, item) in items.iter_mut().enumerate() {
        batches[i % count].push(item);
    }
    thread::scope(|scope| {
        let mut jobs = Vec::new();
        let mut batches = batches.into_iter();
        let first = batches.next()?;
        let run = &apply;
        for batch in batches {
            jobs.push(
                thread::Builder::new()
                    .spawn_scoped(scope, move || batch.into_iter().try_for_each(run))
                    .ok()?,
            );
        }
        first.into_iter().try_for_each(run)?;
        for job in jobs {
            job.join().ok()??;
        }
        Some(())
    })
}

fn encode(input: &[u8], cache: &mut Cache, gzip: Compressor) -> Option<Vec<Arc<[u8]>>> {
    let mut blocks = blocks(input);
    let mut missing = Vec::new();
    for b in &mut blocks {
        if let Some(bytes) = cache.get(&b.key) {
            b.gzip = Some(bytes.clone());
        } else {
            missing.push(b);
        }
    }
    cache.clear();
    parallel(&mut missing, |block| {
        block.gzip = Some(gzip(block.input)?.into());
        Some(())
    })?;
    let mut output = Vec::with_capacity(blocks.len());
    let mut budget = CAP;
    for b in blocks {
        let bytes = b.gzip?;
        output.push(bytes.clone());
        if bytes.len() <= budget && b.input.len() >= 64 * 1024 && !cache.contains_key(&b.key) {
            budget -= bytes.len();
            cache.insert(b.key, bytes);
        }
    }
    Some(output)
}

/// All members are self-contained. Keep the packed buffers in order until
/// the staging file is written instead of allocating a second full snapshot.
pub(super) enum Packed {
    Single(Vec<u8>),
    Members(Vec<Arc<[u8]>>),
}

impl Packed {
    pub(super) fn buffers(&self) -> impl Iterator<Item = &[u8]> {
        let (one, many) = match self {
            Self::Single(bytes) => (Some(bytes.as_slice()), &[][..]),
            Self::Members(parts) => (None, parts.as_slice()),
        };
        one.into_iter().chain(many.iter().map(AsRef::as_ref))
    }
}

pub(super) fn compress(input: &[u8], gzip: Compressor) -> Option<Packed> {
    // Keep the original streaming cost for small documents and limit peak
    // memory for exceptional sizes. A failed worker allocation is recoverable.
    if WINDOW.contains(&input.len()) {
        if let Some(output) = PREVIOUS.with(|cache| encode(input, &mut cache.borrow_mut(), gzip)) {
            return Some(Packed::Members(output));
        }
    }
    gzip(input).map(Packed::Single)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Read;
    #[test]
    fn packed_strokes_survive_layer_edits_and_codec_switches() {
        let mut cache = Cache::new();
        let ink = "ABCD".repeat(MIB / 4);
        let mut previous = None;
        for (opacity, codec) in [
            ("1", super::super::packed_gzip as Compressor),
            ("0.897", super::super::gzip as Compressor),
        ] {
            let data = format!(
                r#"{{"opacity":{opacity},"strokes":[{{"strokeBlock":"H4sI{ink}"}},{{"strokeBlock":"H4sI{ink}"}}]}}"#
            );
            let output = encode(data.as_bytes(), &mut cache, codec).unwrap().concat();
            let key = blocks(data.as_bytes())[1].key;
            let chunk = cache.get(&key).unwrap();
            if let Some(old) = previous {
                assert!(Arc::ptr_eq(&old, chunk));
            }
            previous = Some(chunk.clone());
            let mut standalone = Vec::new();
            flate2::read::MultiGzDecoder::new(output.as_slice())
                .read_to_end(&mut standalone)
                .unwrap();
            assert_eq!(standalone, data.as_bytes());
        }
        // Hundreds of small stamps must not generate hundreds of members.
        let tiny = r#"{"strokeBlock":"H4sI1234"},"#.repeat(4096);
        assert_eq!(blocks(tiny.as_bytes()).len(), 2);
    }

    #[test]
    fn both_paths_stage_a_standalone_ordered_stream() {
        for size in [64, 9 * MIB] {
            let data: Vec<_> = (0..size).map(|i| ((i / MIB) * 17 + i % 99) as u8).collect();
            let packed = compress(&data, super::super::gzip).unwrap();
            let parts: Vec<_> = packed.buffers().collect();
            assert_eq!(parts.len(), size.div_ceil(CHUNK));
            let mut restored = Vec::new();
            flate2::read::MultiGzDecoder::new(parts.concat().as_slice())
                .read_to_end(&mut restored)
                .unwrap();
            assert_eq!(data, restored);
        }
    }

    #[test]
    fn undo_reuses_only_intact_members_and_validates_the_whole_snapshot() {
        use super::super::{decompress, packed_gzip};
        let stroke = format!(r#"{{"strokeBlock":"H4sI{}"}}"#, "AG3y".repeat(MIB / 4));
        let saved = format!(r#"{{"opacity":0.8,"strokes":[{stroke},{stroke},{stroke},{stroke}]}}"#);
        let current = saved.replacen("0.8", "0.623", 1);
        let hash = crate::file_hash::digest_hex(Sha256::digest(saved.as_bytes()));
        let mut packed = compress(saved.as_bytes(), packed_gzip)
            .unwrap()
            .buffers()
            .collect::<Vec<_>>()
            .concat();
        let hints: Vec<_> = members(current.as_bytes()).collect();
        assert!(hints[0].is_none());
        assert!(hints[1..].iter().all(Option::is_some));
        assert_eq!(
            decompress(&hash, &packed, current.as_bytes()).unwrap(),
            saved.as_bytes()
        );
        assert!(decompress(&"a".repeat(64), &packed, current.as_bytes()).is_none());
        let legacy = packed_gzip(saved.as_bytes()).unwrap();
        assert_eq!(
            decompress(&hash, &legacy, current.as_bytes()).unwrap(),
            saved.as_bytes()
        );
        let last = packed.len() - 8;
        packed[last] ^= 1;
        assert!(decompress(&hash, &packed, current.as_bytes()).is_none());
    }

    #[test]
    fn members_survive_length_changes_eviction_and_damage() {
        let mut cache = Cache::new();
        let sky = "aQrf".repeat(1_100_000);
        let track = "1.2,3.4,5.6,".repeat(405_000);
        let mut previous = None;
        for value in ["0.1", "0.025"] {
            let data =
                format!(r#"{{"fog":{value},"hdr":"{sky}","animation":{{"tracks":[{track}0]}}}}"#);
            let output = encode(data.as_bytes(), &mut cache, super::super::gzip)
                .unwrap()
                .concat();
            let key: Hash = Sha256::digest(&sky.as_bytes()[CHUNK..CHUNK * 2]).into();
            let block = cache.get(&key).unwrap().clone();
            if let Some(old) = previous {
                assert!(Arc::ptr_eq(&old, &block));
            }
            previous = Some(block);
            let hash = crate::file_hash::digest_hex(Sha256::digest(data.as_bytes()));
            assert_eq!(
                super::super::decompress(&hash, &output, &[]).unwrap(),
                data.as_bytes()
            );
            let mut standalone = Vec::new();
            flate2::read::MultiGzDecoder::new(output.as_slice())
                .read_to_end(&mut standalone)
                .unwrap();
            assert_eq!(standalone, data.as_bytes());
            assert!(super::super::decompress(&hash, &output[..output.len() - 5], &[]).is_none());
            assert!(cache.values().map(|b| b.len()).sum::<usize>() <= CAP);
        }
    }
}
