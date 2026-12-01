use crate::compact_json::compact_json;
use crate::file_hash::digest_hex;
use crate::history_change::{changed_glb, describe, Adjustments, Change};
use crate::output;
use crate::transaction::{
    clear_stage, create_stage, path_exists, prepare_directory, remove_file, replace, sync_write,
    HostReader,
};
use crate::workspace_paths::Layout;
use flate2::{bufread::GzDecoder, write::GzEncoder, Compression};
use indexmap::IndexMap;
use serde::{Deserialize, Deserializer, Serialize};
use serde_json::{json, value::RawValue};
use sha2::{Digest, Sha256};
use std::collections::BTreeSet;
use std::io::{Read, Write};
use std::slice::from_raw_parts;

const LIMIT: usize = 50;
const SNAPSHOTS: &str = "history-snapshots";

#[derive(Deserialize, Serialize)]
struct Entry {
    hash: String,
    label: String,
    #[serde(deserialize_with = "read_detail")]
    detail: Box<RawValue>,
}

fn read_detail<'de, D: Deserializer<'de>>(input: D) -> Result<Box<RawValue>, D::Error> {
    let raw = Box::<RawValue>::deserialize(input)?;
    if !raw.get().starts_with('"') {
        return Err(serde::de::Error::custom("invalid history detail"));
    }
    Ok(raw)
}

#[derive(Default, Deserialize, Serialize)]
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

struct LegacyIndex<'a> {
    undo: Vec<&'a RawValue>,
    redo: Vec<&'a RawValue>,
}

enum History<'a> {
    Indexed(Index),
    Legacy(LegacyIndex<'a>),
}

type Document<'a> = IndexMap<String, &'a RawValue>;

#[derive(Deserialize)]
struct Options {
    layout: Layout,
    adjustments: Adjustments,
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

fn read_index(input: &[u8]) -> Option<History<'_>> {
    if input.is_empty() {
        return Some(History::Indexed(Index::default()));
    }
    let fields: Document<'_> = serde_json::from_slice(input).ok()?;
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
            return Some(History::Indexed(index));
        }
    }
    Some(History::Legacy(LegacyIndex { undo, redo }))
}

fn read_index_file() -> Option<Vec<u8>> {
    let mut bytes = Vec::new();
    if let Some(mut file) = HostReader::open("history.json").ok()? {
        file.read_to_end(&mut bytes).ok()?;
        serde_json::from_slice::<&RawValue>(&bytes).ok()?;
        // Inline legacy snapshots can be indented. Compare the same JSON tokens
        // without interpreting the contents of strings or brush checkpoints.
        compact_json(&mut bytes);
    }
    Some(bytes)
}

fn trim(stack: &mut Vec<Entry>) {
    stack.drain(..stack.len().saturating_sub(LIMIT));
}

fn document_id(document: &Document<'_>) -> Option<String> {
    serde_json::from_str(document.get("id")?.get()).ok()
}

fn entry(
    snapshot: &RawValue,
    neighbor: &RawValue,
    options: &Options,
    reverse: bool,
) -> Option<Entry> {
    let (before, after) = if reverse {
        (neighbor, snapshot)
    } else {
        (snapshot, neighbor)
    };
    let Change { label, detail } = describe(before, after, &options.adjustments).ok()?;
    Some(Entry {
        hash: save_snapshot(snapshot, &options.layout)?,
        label,
        detail,
    })
}

fn migrate(history: History<'_>, current: &RawValue, options: &Options) -> Option<Index> {
    let history = match history {
        History::Indexed(index) => return Some(index),
        History::Legacy(history) => history,
    };
    let id = document_id(&serde_json::from_str(current.get()).ok()?)?;
    let stack = |states: &[&RawValue], reverse| -> Option<Vec<Entry>> {
        let states = &states[states.len().saturating_sub(LIMIT)..];
        states
            .iter()
            .enumerate()
            .map(|(i, &state)| {
                if document_id(&serde_json::from_str(state.get()).ok()?)? != id {
                    return None;
                }
                entry(
                    state,
                    states.get(i + 1).copied().unwrap_or(current),
                    options,
                    reverse,
                )
            })
            .collect()
    };
    Some(Index {
        undo: stack(&history.undo, false)?,
        redo: stack(&history.redo, true)?,
    })
}

fn append(history: History<'_>, bytes: &[u8]) -> Option<Vec<u8>> {
    let (options, before, after): (Options, &RawValue, &RawValue) =
        serde_json::from_slice(bytes).ok()?;
    let mut index = migrate(history, before, &options)?;
    index.undo.push(entry(before, after, &options, false)?);
    trim(&mut index.undo);
    index.redo.clear();
    indexed(index)
}

#[derive(Serialize)]
struct ListedEntry<'a> {
    steps: usize,
    label: &'a str,
    detail: &'a RawValue,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Listing<'a> {
    undo_count: usize,
    redo_count: usize,
    undo: Vec<ListedEntry<'a>>,
    redo: Vec<ListedEntry<'a>>,
}

fn recent(stack: &[Entry]) -> Vec<ListedEntry<'_>> {
    stack
        .iter()
        .rev()
        .enumerate()
        .map(|(offset, entry)| ListedEntry {
            steps: offset + 1,
            label: &entry.label,
            detail: &entry.detail,
        })
        .collect()
}

fn legacy_changes(
    states: &[&RawValue],
    current: &RawValue,
    undo: bool,
    adjustments: &Adjustments,
) -> Option<Vec<Change>> {
    states
        .iter()
        .rev()
        .take(LIMIT)
        .scan(current, |neighbor, &state| {
            let (before, after) = if undo {
                (state, *neighbor)
            } else {
                (*neighbor, state)
            };
            *neighbor = state;
            Some(describe(before, after, adjustments).ok())
        })
        .collect()
}

fn listing(history: History<'_>, bytes: &[u8]) -> Option<Vec<u8>> {
    let legacy = match history {
        History::Indexed(index) => {
            return serde_json::to_vec(&Listing {
                undo_count: index.undo.len(),
                redo_count: index.redo.len(),
                undo: recent(&index.undo),
                redo: recent(&index.redo),
            })
            .ok()
        }
        History::Legacy(legacy) => legacy,
    };
    let Some((current, adjustments)) =
        serde_json::from_slice::<Option<(&RawValue, Adjustments)>>(bytes).ok()?
    else {
        return Some(b"null".to_vec());
    };
    fn entries(changes: &[Change]) -> Vec<ListedEntry<'_>> {
        changes
            .iter()
            .enumerate()
            .map(|(i, change)| ListedEntry {
                steps: i + 1,
                label: &change.label,
                detail: &change.detail,
            })
            .collect()
    }
    let undo = legacy_changes(&legacy.undo, current, true, &adjustments)?;
    let redo = legacy_changes(&legacy.redo, current, false, &adjustments)?;
    serde_json::to_vec(&Listing {
        undo_count: legacy.undo.len(),
        redo_count: legacy.redo.len(),
        undo: entries(&undo),
        redo: entries(&redo),
    })
    .ok()
}

fn history_error(message: impl Serialize) -> Option<Vec<u8>> {
    serde_json::to_vec(&json!({"error":message})).ok()
}

fn restore(history: History<'_>, bytes: &[u8]) -> Option<Vec<u8>> {
    let (options, current, direction, steps): (Options, &RawValue, &RawValue, &RawValue) =
        serde_json::from_slice(bytes).ok()?;
    let direction = serde_json::from_str::<Direction>(direction.get());
    let steps = serde_json::from_str::<usize>(steps.get());
    let (Ok(direction), Ok(steps @ 1..=LIMIT)) = (direction, steps) else {
        return history_error("历史操作需要 1–50 个完整步骤");
    };
    let (undo, redo) = match &history {
        History::Indexed(index) => (index.undo.len(), index.redo.len()),
        History::Legacy(index) => (index.undo.len(), index.redo.len()),
    };
    let (count, label) = match direction {
        Direction::Undo => (undo, "撤销"),
        Direction::Redo => (redo, "重做"),
    };
    if count == 0 && steps == 1 {
        return Some(b"null".to_vec());
    }
    if steps > count {
        return history_error(format!("当前只能{label} {count} 步"));
    }
    let start = count.min(LIMIT).checked_sub(steps)?;
    let mut index = migrate(history, current, &options)?;
    let (from, to) = match direction {
        Direction::Undo => (&mut index.undo, &mut index.redo),
        Direction::Redo => (&mut index.redo, &mut index.undo),
    };
    let snapshot = load_snapshot(&from.get(start)?.hash)?;
    let mut restored: Document<'_> = serde_json::from_slice(&snapshot).ok()?;
    let current_doc: Document<'_> = serde_json::from_str(current.get()).ok()?;
    if document_id(&restored)? != document_id(&current_doc)? {
        return None;
    }
    let previous_source = restored.get("source").copied();
    let current_source = current_doc.get("source").copied()?;
    let mapped;
    let source = if changed_glb(previous_source, Some(current_source)).ok()? {
        mapped = options.layout.map_raw_source(previous_source?, false)?;
        mapped.as_ref()
    } else {
        current_source
    };
    restored.insert("source".into(), source);
    let mut hash = save_snapshot(current, &options.layout)?;
    for mut entry in from.drain(start..).rev() {
        std::mem::swap(&mut entry.hash, &mut hash);
        to.push(entry);
    }
    trim(to);
    #[derive(Serialize)]
    struct Restored<'a> {
        restored: Document<'a>,
        index: IndexedHistory,
    }
    serde_json::to_vec(&Restored {
        restored,
        index: IndexedHistory {
            version: 2,
            stacks: index,
        },
    })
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

fn save_snapshot(document: &RawValue, layout: &Layout) -> Option<String> {
    let mut content: Document<'_> = serde_json::from_str(document.get()).ok()?;
    let source = layout.map_raw_source(content.get("source")?, true)?;
    content.insert("source".into(), &source);
    content.retain(|key, _| !matches!(key.as_str(), "revision" | "updated" | "strokeSaveReceipts"));
    let input = serde_json::to_vec(&content).ok()?;
    let hash = digest_hex(Sha256::digest(&input));
    let file = snapshot_file(&hash);
    if path_exists(&file) {
        return Some(hash);
    }
    let bytes = compress(&input)?;
    prepare_directory(SNAPSHOTS).ok()?;
    let stage = create_stage().ok()?;
    let temporary = format!("{stage}/snapshot.json.gz");
    let result = sync_write(&temporary, &bytes).and_then(|()| replace(&temporary, &file));
    clear_stage(&stage, result.is_err());
    result.ok()?;
    Some(hash)
}

fn load_snapshot(hash: &str) -> Option<Vec<u8>> {
    if !valid_hash(hash) {
        return None;
    }
    let mut file = HostReader::open(&snapshot_file(hash)).ok()??;
    let mut bytes = Vec::new();
    file.read_to_end(&mut bytes).ok()?;
    decompress(hash, &bytes)
}

fn request(operation: u32, bytes: &[u8]) -> Option<Vec<u8>> {
    if operation == 3 {
        return prune(bytes);
    }
    let record = read_index_file()?;
    let history = read_index(&record)?;
    match operation {
        0 => append(history, bytes),
        1 => listing(history, bytes),
        2 => restore(history, bytes),
        _ => None,
    }
}

/// # Safety
/// `input` must be readable for `length` initialized bytes.
#[no_mangle]
pub unsafe extern "C" fn history_call(operation: u32, input: *const u8, length: usize) -> u64 {
    output(request(operation, unsafe { from_raw_parts(input, length) }))
}
