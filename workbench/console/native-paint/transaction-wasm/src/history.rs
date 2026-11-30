use crate::file_hash::digest_hex;
use crate::output;
use crate::transaction::{
    clear_stage, create_stage, path_exists, prepare_directory, remove_file, replace, sync_write,
    HostReader,
};
use flate2::{bufread::GzDecoder, write::GzEncoder, Compression};
use serde::{Deserialize, Serialize};
use serde_json::{json, value::RawValue};
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, BTreeSet};
use std::io::{Read, Write};
use std::slice::from_raw_parts;

const LIMIT: usize = 50;
const SNAPSHOTS: &str = "history-snapshots";

#[derive(Deserialize, Serialize)]
struct Entry {
    hash: String,
    label: String,
    detail: String,
}

#[derive(Deserialize, Serialize)]
struct Index {
    undo: Vec<Entry>,
    redo: Vec<Entry>,
}

#[derive(Serialize)]
struct IndexedHistory {
    version: u8,
    #[serde(flatten)]
    stacks: Index,
}

#[derive(Serialize)]
struct LegacyIndex<'a> {
    undo: Vec<&'a RawValue>,
    redo: Vec<&'a RawValue>,
}

#[derive(Clone, Copy, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
enum Direction {
    Undo,
    Redo,
}

fn valid_hash(hash: &str) -> bool {
    hash.len() == 64
        && hash
            .bytes()
            .all(|byte| matches!(byte, b'0'..=b'9' | b'a'..=b'f'))
}

fn indexed(index: Index) -> Option<Vec<u8>> {
    serde_json::to_vec(&IndexedHistory {
        version: 2,
        stacks: index,
    })
    .ok()
}

fn read_index(input: &[u8]) -> Option<Vec<u8>> {
    let fields: BTreeMap<String, &RawValue> = serde_json::from_slice(input).ok()?;
    let undo: Vec<&RawValue> = serde_json::from_str(fields.get("undo")?.get()).ok()?;
    let redo: Vec<&RawValue> = serde_json::from_str(fields.get("redo")?.get()).ok()?;
    if let Some(version) = fields.get("version") {
        if serde_json::from_str::<f64>(version.get()).ok()? != 2.0 {
            return None;
        }
        if undo.is_empty() && redo.is_empty() {
            let index: Index = serde_json::from_str(fields.get("snapshots")?.get()).ok()?;
            if [&index.undo, &index.redo].iter().any(|stack| {
                stack.len() > LIMIT || stack.iter().any(|entry| !valid_hash(&entry.hash))
            }) {
                return None;
            }
            return indexed(index);
        }
    }
    serde_json::to_vec(&LegacyIndex { undo, redo }).ok()
}

fn read_index_file() -> Option<Vec<u8>> {
    let Some(mut file) = HostReader::open("history.json").ok()? else {
        return indexed(Index {
            undo: Vec::new(),
            redo: Vec::new(),
        });
    };
    let mut bytes = Vec::new();
    file.read_to_end(&mut bytes).ok()?;
    read_index(&bytes)
}

fn trim(stack: &mut Vec<Entry>) {
    stack.drain(..stack.len().saturating_sub(LIMIT));
}

fn append(input: &[u8]) -> Option<Vec<u8>> {
    let (mut index, entry): (Index, Entry) = serde_json::from_slice(input).ok()?;
    index.undo.push(entry);
    trim(&mut index.undo);
    index.redo.clear();
    indexed(index)
}

fn target(input: &[u8]) -> Option<Vec<u8>> {
    let (direction, steps, undo, redo): (Direction, usize, usize, usize) =
        serde_json::from_slice(input).ok()?;
    if !(1..=LIMIT).contains(&steps) {
        return None;
    }
    let (count, label) = match direction {
        Direction::Undo => (undo, "撤销"),
        Direction::Redo => (redo, "重做"),
    };
    let result = if count == 0 && steps == 1 {
        json!(null)
    } else if steps > count {
        json!({"error":format!("当前只能{label} {count} 步")})
    } else {
        json!({"start":count.min(LIMIT)-steps})
    };
    serde_json::to_vec(&result).ok()
}

fn travel(input: &[u8]) -> Option<Vec<u8>> {
    let (mut index, direction, start, mut hash): (Index, Direction, usize, String) =
        serde_json::from_slice(input).ok()?;
    let (from, to) = match direction {
        Direction::Undo => (&mut index.undo, &mut index.redo),
        Direction::Redo => (&mut index.redo, &mut index.undo),
    };
    if start >= from.len() || !valid_hash(&hash) {
        return None;
    }
    for mut entry in from.drain(start..).rev() {
        std::mem::swap(&mut entry.hash, &mut hash);
        to.push(entry);
    }
    trim(to);
    indexed(index)
}

fn listing(input: &[u8]) -> Option<Vec<u8>> {
    let index: Index = serde_json::from_slice(input).ok()?;
    let entries = |stack: &[Entry]| -> Vec<_> {
        stack.iter().rev().enumerate().map(|(offset, entry)| {
            json!({"steps":offset+1,"label":entry.label,"detail":entry.detail})
        }).collect()
    };
    serde_json::to_vec(
        &json!({"undoCount":index.undo.len(),"redoCount":index.redo.len(),
        "undo":entries(&index.undo),"redo":entries(&index.redo)}),
    )
    .ok()
}

fn prune(input: &[u8]) -> Option<Vec<u8>> {
    let (index, names): (Index, Vec<String>) = serde_json::from_slice(input).ok()?;
    let retained: BTreeSet<_> = index
        .undo
        .iter()
        .chain(&index.redo)
        .map(|entry| entry.hash.as_str())
        .collect();
    for name in names {
        if name
            .strip_suffix(".json.gz")
            .is_some_and(|hash| valid_hash(hash) && !retained.contains(hash))
        {
            remove_file(&format!("{SNAPSHOTS}/{name}")).ok()?;
        }
    }
    Some(b"null".to_vec())
}

fn compress(input: &[u8]) -> Option<Vec<u8>> {
    let mut codec = GzEncoder::new(Vec::new(), Compression::new(3));
    codec.write_all(input).ok()?;
    codec.finish().ok()
}

fn decompress(hash: &str, mut gzip: &[u8]) -> Option<Vec<u8>> {
    let mut json = Vec::new();
    while !gzip.is_empty() {
        GzDecoder::new(&mut gzip).read_to_end(&mut json).ok()?;
        gzip = &gzip[gzip.iter().take_while(|&&byte| byte == 0).count()..];
    }
    (digest_hex(Sha256::digest(&json)) == hash).then_some(json)
}

fn snapshot_file(hash: &str) -> String {
    format!("{SNAPSHOTS}/{hash}.json.gz")
}

fn save_snapshot(input: &[u8]) -> Option<Vec<u8>> {
    let hash = digest_hex(Sha256::digest(input));
    let file = snapshot_file(&hash);
    if path_exists(&file) {
        return Some(hash.into_bytes());
    }
    let bytes = compress(input)?;
    prepare_directory(SNAPSHOTS).ok()?;
    let stage = create_stage().ok()?;
    let temporary = format!("{stage}/snapshot.json.gz");
    let result = sync_write(&temporary, &bytes).and_then(|()| replace(&temporary, &file));
    clear_stage(&stage, result.is_err());
    result.ok()?;
    Some(hash.into_bytes())
}

fn load_snapshot(input: &[u8]) -> Option<Vec<u8>> {
    let hash = std::str::from_utf8(input).ok()?.trim();
    if !valid_hash(hash) {
        return None;
    }
    let mut file = HostReader::open(&snapshot_file(hash)).ok()??;
    let mut bytes = Vec::new();
    file.read_to_end(&mut bytes).ok()?;
    decompress(hash, &bytes)
}

/// # Safety
/// `input` must be readable for `length` initialized bytes.
#[no_mangle]
pub unsafe extern "C" fn history_call(operation: u32, input: *const u8, length: usize) -> u64 {
    let bytes = unsafe { from_raw_parts(input, length) };
    output(match operation {
        0 => read_index_file(),
        1 => append(bytes),
        2 => target(bytes),
        3 => travel(bytes),
        4 => listing(bytes),
        5 => prune(bytes),
        6 => save_snapshot(bytes),
        7 => load_snapshot(bytes),
        _ => None,
    })
}
