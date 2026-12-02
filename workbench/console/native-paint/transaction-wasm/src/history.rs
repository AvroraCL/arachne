use crate::compact_json::compact_json;
use crate::validate_project;
use crate::file_hash::digest_hex;
use crate::history_change::{changed_glb, describe, Adjustments, Change};
use crate::transaction::{
    append_operation, clear_stage, create_stage, path_exists, prepare_directory, remove_file,
    recover, replace, save, sync_write, take_host_error, Failure, HostReader,
};
use crate::workspace_paths::Layout;
use flate2::{bufread::GzDecoder, write::GzEncoder, Compression};
use indexmap::IndexMap;
use serde::{Deserialize, Deserializer, Serialize};
use serde_json::{json, value::RawValue};
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, BTreeSet};
use std::io::{Read, Write};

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
    indexed(append_index(history, before, after, &options)?)
}

fn append_index(
    history: History<'_>,
    before: &RawValue,
    after: &RawValue,
    options: &Options,
) -> Option<Index> {
    let mut index = migrate(history, before, options)?;
    index.undo.push(entry(before, after, options, false)?);
    trim(&mut index.undo);
    index.redo.clear();
    Some(index)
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

fn revision(document: &Document<'_>) -> Option<u64> {
    let raw = document.get("revision")?.get();
    // Legacy projects can serialize whole revisions as e.g. 3.0.
    serde_json::from_str(raw).ok().or_else(|| {
        let value: f64 = serde_json::from_str(raw).ok()?;
        (value.fract() == 0.0 && (0.0..=9_007_199_254_740_991.0).contains(&value))
            .then_some(value as u64)
    })
}

fn next_revision(current: &Document<'_>) -> Option<Box<RawValue>> {
    let revision = revision(current)?.checked_add(1)?;
    serde_json::value::to_raw_value(&revision).ok()
}

fn publish_revision(
    layout: &Layout,
    document: Document<'_>,
    index: &Index,
    operation: BTreeMap<&str, &RawValue>,
) -> Option<Vec<u8>> {
    #[derive(Serialize)]
    struct Saved {
        revision: u64,
        #[serde(rename = "logWarning", skip_serializing_if = "Option::is_none")]
        log_warning: Option<String>,
        #[serde(rename = "pruneWarning", skip_serializing_if = "Option::is_none")]
        prune_warning: Option<String>,
    }
    #[derive(Serialize)]
    struct Stored<'a> {
        version: u8,
        undo: [(); 0],
        redo: [(); 0],
        snapshots: &'a Index,
    }
    let revision = revision(&document)?;
    let time: &str = serde_json::from_str(document.get("updated").copied()?.get()).ok()?;
    let source = match layout.map_raw_source(document.get("source")?, true) {
        Some(source) => source,
        None => return history_error("登记路径无效或越出工作区"),
    };
    let document: Document<'_> = document
        .into_iter()
        .map(|(key, raw)| {
            let raw = if key == "source" {
                source.as_ref()
            } else {
                raw
            };
            (key, raw)
        })
        .collect();
    let mut project = serde_json::to_vec_pretty(&document).ok()?;
    project.push(b'\n');
    let mut history = serde_json::to_vec(&Stored {
        version: 2,
        undo: [],
        redo: [],
        snapshots: index,
    })
    .ok()?;
    history.push(b'\n');
    match save(&history, &project) {
        Ok(_) => {}
        Err(Failure::Invalid) => return Some(br#"{"saveError":"pending"}"#.to_vec()),
        Err(Failure::Host) => return Some(br#"{"saveError":"write"}"#.to_vec()),
    }
    // Journaling is best-effort after the document and history are durable.
    let log_warning = match append_operation(revision, time, operation) {
        Ok(()) => None,
        Err(_) => Some(take_host_error().unwrap_or_else(|| "操作日志数据无效".into())),
    };
    // The saved index is now authoritative. A cleanup error cannot fail the save.
    let prune_warning = match prune_index(index) {
        Ok(()) => None,
        Err(_) => take_host_error().filter(|error| error != "ENOENT"),
    };
    serde_json::to_vec(&Saved {
        revision,
        log_warning,
        prune_warning,
    })
    .ok()
}

fn commit(bytes: &[u8]) -> Option<Vec<u8>> {
    let (options, expected, after, time, operation): (
        Options,
        u64,
        &RawValue,
        &RawValue,
        BTreeMap<&str, &RawValue>,
    ) = serde_json::from_slice(bytes).ok()?;
    match recover("") {
        Ok(_) => {}
        Err(Failure::Invalid) => return Some(br#"{"saveError":"pending"}"#.to_vec()),
        Err(Failure::Host) => return Some(br#"{"saveError":"write"}"#.to_vec()),
    }
    let mut file = HostReader::open("project.json").ok()??;
    let mut previous = Vec::new();
    file.read_to_end(&mut previous).ok()?;
    drop(file);
    let _: &RawValue = serde_json::from_slice(&previous).ok()?;
    compact_json(&mut previous);
    let before = serde_json::from_slice::<&RawValue>(&previous).ok()?;
    let current: Document<'_> = serde_json::from_str(before.get()).ok()?;
    let actual = revision(&current)?;
    if actual != expected {
        return serde_json::to_vec(&json!({"conflict":actual})).ok();
    }
    let revision = next_revision(&current)?;
    let mut document: Document<'_> = serde_json::from_str(after.get()).ok()?;
    if document_id(&current)? != document_id(&document)? {
        return history_error("工程 ID 无效");
    }
    if let Err(error) = validate_project(|key| document.get(key).copied()) {
        return history_error(error);
    }
    document.insert("revision".into(), &revision);
    document.insert("updated".into(), time);
    let record = read_index_file()?;
    let history = read_index(&record)?;
    let index = append_index(history, before, after, &options)?;
    publish_revision(&options.layout, document, &index, operation)
}

fn publish_restored(bytes: &[u8]) -> Option<Vec<u8>> {
    let (layout, document, index, operation): (
        Layout,
        Document<'_>,
        Index,
        BTreeMap<&str, &RawValue>,
    ) = serde_json::from_slice(bytes).ok()?;
    if let Err(error) = validate_project(|key| document.get(key).copied()) {
        return history_error(error);
    }
    publish_revision(&layout, document, &index, operation)
}

fn restore(history: History<'_>, bytes: &[u8]) -> Option<Vec<u8>> {
    let (options, current, direction, steps, updated): (
        Options,
        &RawValue,
        &RawValue,
        &RawValue,
        Option<&RawValue>,
    ) = serde_json::from_slice(bytes).ok()?;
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
    let revision;
    if let Some(updated) = updated {
        revision = next_revision(&current_doc)?;
        restored.insert("revision".into(), &revision);
        restored.insert("updated".into(), updated);
        if let Some(receipts) = current_doc.get("strokeSaveReceipts") {
            restored.insert("strokeSaveReceipts".into(), receipts);
        }
    }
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
    let index: Index = serde_json::from_slice(input).ok()?;
    prune_index(&index).ok()?;
    Some(b"null".to_vec())
}

fn prune_index(index: &Index) -> Result<(), Failure> {
    let names = crate::transaction::directory_names(SNAPSHOTS, false)?;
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
            remove_file(&format!("{SNAPSHOTS}/{name}"))?;
        }
    }
    Ok(())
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

pub(crate) fn request(operation: u32, bytes: &[u8]) -> Option<Vec<u8>> {
    if operation == 3 {
        return prune(bytes);
    }
    if operation == 5 {
        return publish_restored(bytes);
    }
    if operation == 4 {
        return commit(bytes);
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
