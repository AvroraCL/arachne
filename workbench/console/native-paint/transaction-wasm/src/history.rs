use crate::compact_json::compact_json;
use crate::validate_project;
use crate::file_hash::digest_hex;
use crate::history_change::{changed_glb, describe, describe_fields, Change};
use crate::transaction::{
    append_operation, clear_stage, create_stage, prepare_directory, remove_file,
    open_working_project, parse_project_revision, recover, replace, save_if_current, matches_base, write_buffers, take_host_error, Failure, HostReader,
};
use crate::workspace_paths::Layout;
use flate2::{bufread::GzDecoder, write::GzEncoder, Compression};
use indexmap::IndexMap;
use serde::{Deserialize, Deserializer, Serialize};
use serde_json::{json, value::RawValue};
use sha2::{Digest, Sha256};
use std::borrow::Cow;
use std::collections::{BTreeMap, BTreeSet};
use std::io::{Read, Write};

const MIN_LIMIT: usize = 5;
const MAX_LIMIT: usize = 1000;
fn default_limit() -> usize { 50 }
fn read_limit<'de, D: Deserializer<'de>>(input: D) -> Result<usize, D::Error> {
    let limit = usize::deserialize(input)?;
    if (MIN_LIMIT..=MAX_LIMIT).contains(&limit) {
        Ok(limit)
    } else {
        Err(serde::de::Error::custom("invalid history limit"))
    }
}
const SNAPSHOTS: &str = "history-snapshots";

#[derive(Deserialize, Serialize)]
struct Entry {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    weld_start: Option<u64>,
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
    #[serde(default, rename = "expectedFile")]
    expected_file: Option<String>,
    #[serde(default, rename = "weldStart")]
    weld_start: Option<u64>,
    layout: Layout,
    #[serde(default)]
    draft: bool,
    #[serde(default = "default_limit", deserialize_with = "read_limit")]
    limit: usize,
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
                stack.len() > MAX_LIMIT || stack.iter().any(|entry| !valid_hash(&entry.hash))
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

fn trim<T>(stack: &mut Vec<T>, limit: usize) {
    stack.drain(..stack.len().saturating_sub(limit));
}

// Prefer the nearest undo states; keep the nearest redo states in the remaining space.
fn limit_history(history: &mut History<'_>, limit: usize) -> bool {
    fn limit_stacks<T>(undo: &mut Vec<T>, redo: &mut Vec<T>, limit: usize) -> bool {
        if undo.len() + redo.len() <= limit { return false; }
        trim(undo, limit);
        trim(redo, limit - undo.len());
        true
    }
    match history {
        History::Indexed(index) => limit_stacks(&mut index.undo, &mut index.redo, limit),
        History::Legacy(index) => limit_stacks(&mut index.undo, &mut index.redo, limit),
    }
}

#[derive(Serialize)]
struct StoredIndex<'a> {
    version: u8,
    undo: [(); 0],
    redo: [(); 0],
    snapshots: &'a Index,
}

fn stored_index(index: &Index) -> Option<Vec<u8>> {
    serde_json::to_vec(&StoredIndex { version: 2, undo: [], redo: [], snapshots: index }).ok()
}

fn document_id(document: &Document<'_>) -> Option<String> {
    serde_json::from_str(document.get("id")?.get()).ok()
}

fn entry(
    snapshot: &Document<'_>,
    neighbor: &Document<'_>,
    options: &Options,
    reverse: bool,
) -> Option<Entry> {
    let (before, after) = if reverse {
        (neighbor, snapshot)
    } else {
        (snapshot, neighbor)
    };
    let Change { label, detail } = describe_fields(before, after).ok()?;
    Some(Entry {
        weld_start: None,
        hash: save_snapshot(snapshot, &options.layout)?,
        label,
        detail,
    })
}

fn migrate(history: History<'_>, current: &Document<'_>, options: &Options) -> Option<Index> {
    let history = match history {
        History::Indexed(index) => return Some(index),
        History::Legacy(history) => history,
    };
    let id = document_id(current)?;
    let stack = |states: &[&RawValue], reverse| -> Option<Vec<Entry>> {
        let states = &states[states.len().saturating_sub(options.limit)..];
        // Look ahead one revision to describe each transition. Hold at most
        // two sets of borrowed fields even when migrating long legacy history.
        let mut pairs = states.iter()
            .map(|raw| serde_json::from_str::<Document<'_>>(raw.get()).ok())
            .peekable();
        let mut entries = Vec::with_capacity(states.len());
        while let Some(state) = pairs.next() {
            let state = state?;
            if document_id(&state)? != id { return None; }
            let neighbor = match pairs.peek() {
                Some(next) => next.as_ref()?,
                None => current,
            };
            entries.push(entry(&state, neighbor, options, reverse)?);
        }
        Some(entries)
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
    let before = serde_json::from_str(before.get()).ok()?;
    let after = serde_json::from_str(after.get()).ok()?;
    append_fields(history, &before, &after, options)
}

fn append_fields(
    history: History<'_>,
    before: &Document<'_>,
    after: &Document<'_>,
    options: &Options,
) -> Option<Index> {
    let mut index = migrate(history, before, options)?;
    index.undo.push(entry(before, after, options, false)?);
    trim(&mut index.undo, options.limit);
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
) -> Option<Vec<Change>> {
    states
        .iter()
        .rev()
        .take(MAX_LIMIT)
        .scan(current, |neighbor, &state| {
            let (before, after) = if undo {
                (state, *neighbor)
            } else {
                (*neighbor, state)
            };
            *neighbor = state;
            Some(describe(before, after).ok())
        })
        .collect()
}

fn listing(mut history: History<'_>, bytes: &[u8]) -> Option<Vec<u8>> {
    if let Ok(limit) = serde_json::from_slice::<usize>(bytes) {
        if !(MIN_LIMIT..=MAX_LIMIT).contains(&limit) { return None; }
        if limit_history(&mut history, limit) {
            let record = match &history {
                History::Indexed(index) => stored_index(index)?,
                History::Legacy(index) => serde_json::to_vec(&json!({"undo":index.undo,"redo":index.redo})).ok()?,
            };
            crate::transaction::replace_staged_file("history.json", &record).ok()?;
            if let History::Indexed(index) = &history { prune_index(index).ok()?; }
        }
        if matches!(history, History::Legacy(_)) { return Some(b"null".to_vec()); }
    }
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
    let Some((current, _)) =
        serde_json::from_slice::<Option<(&RawValue, serde::de::IgnoredAny)>>(bytes).ok()?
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
    let undo = legacy_changes(&legacy.undo, current, true)?;
    let redo = legacy_changes(&legacy.redo, current, false)?;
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
    parse_project_revision(document.get("revision")?.get())
}

fn next_revision(current: &Document<'_>) -> Option<Box<RawValue>> {
    let revision = revision(current)?.checked_add(1)?;
    serde_json::value::to_raw_value(&revision).ok()
}

enum WorkingError {
    Pending,
    Write,
    Missing,
    Invalid,
}

impl WorkingError {
    fn response(self) -> Vec<u8> {
        match self {
            Self::Pending => br#"{"saveError":"pending"}"#.to_vec(),
            Self::Write => br#"{"saveError":"write"}"#.to_vec(),
            Self::Missing => br#"{"readError":"missing"}"#.to_vec(),
            Self::Invalid => br#"{"readError":"document"}"#.to_vec(),
        }
    }
}

fn read_working() -> Result<Vec<u8>, WorkingError> {
    recover("").map_err(|failure| match failure {
        Failure::Invalid => WorkingError::Pending,
        Failure::Host => WorkingError::Write,
    })?;
    let mut file = open_working_project("").map_err(|_| WorkingError::Write)?
        .ok_or(WorkingError::Missing)?;
    let mut bytes = Vec::new();
    file.read_to_end(&mut bytes).map_err(|_| WorkingError::Write)?;
    let _: &RawValue = serde_json::from_slice(&bytes).map_err(|_| WorkingError::Invalid)?;
    compact_json(&mut bytes);
    Ok(bytes)
}

type LogEntry<'a> = (u64, &'a str, BTreeMap<&'a str, &'a RawValue>);

fn publish_revision<'a>(
    options: &Options,
    document: Document<'_>,
    index: &Index,
    operations: impl IntoIterator<Item = LogEntry<'a>>,
    include_document: bool,
    draft: bool,
) -> Option<Vec<u8>> {
    #[derive(Serialize)]
    struct Saved<'a> {
        revision: u64,
        #[serde(rename = "logWarning", skip_serializing_if = "Option::is_none")]
        log_warning: Option<String>,
        #[serde(rename = "cleanupWarning", skip_serializing_if = "Option::is_none")]
        cleanup_warning: Option<String>,
        #[serde(rename = "pruneWarning", skip_serializing_if = "Option::is_none")]
        prune_warning: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        restored: Option<Document<'a>>,
    }
    let revision = revision(&document)?;
    let _: &str = serde_json::from_str(document.get("updated").copied()?.get()).ok()?;
    let source = match options.layout.map_raw_source(document.get("source")?, true) {
        Some(source) => source,
        None => return history_error("登记路径无效或越出工作区"),
    };
    let mut document = document;
    let resolved = document.insert("source".into(), &source)?;
    let mut project = serde_json::to_vec_pretty(&document).ok()?;
    project.push(b'\n');
    document.insert("source".into(), resolved);
    let mut history = stored_index(index)?;
    history.push(b'\n');
    let base = options.expected_file.as_deref();
    let cleanup_warning = match save_if_current(&history, &project, draft, base) {
        Ok(warning) => warning,
        Err(Failure::Invalid) if !matches_base(base) => return Some(br#"{"baseChanged":true}"#.to_vec()),
        Err(Failure::Invalid) => return Some(br#"{"saveError":"pending"}"#.to_vec()),
        Err(Failure::Host) => return Some(br#"{"saveError":"write"}"#.to_vec()),
    };
    // Journaling is best-effort after the document and history are durable.
    let mut log_warning = None;
    for (number, time, operation) in operations {
        if append_operation(number, time, operation).is_err() {
            log_warning = Some(take_host_error().unwrap_or_else(|| "操作日志数据无效".into()));
        }
    }
    // The saved index is now authoritative. A cleanup error cannot fail the save.
    let prune_warning = match prune_index(index) {
        Ok(()) => None,
        Err(_) => take_host_error().filter(|error| error != "ENOENT"),
    };
    serde_json::to_vec(&Saved {
        revision,
        log_warning,
        cleanup_warning,
        prune_warning,
        restored: include_document.then_some(document),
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
    commit_fields(options, expected, after, time, operation)
}

pub(crate) fn commit_borrowed(metadata: &[u8], expected: u64, after: &RawValue) -> Option<Vec<u8>> {
    let (options, time, operation) = serde_json::from_slice(metadata).ok()?;
    commit_fields(options, expected, after, time, operation)
}

fn commit_fields<'a>(
    options: Options,
    expected: u64,
    after: &RawValue,
    time: &'a RawValue,
    operation: BTreeMap<&'a str, &'a RawValue>,
) -> Option<Vec<u8>> {
    let previous = match read_working() {
        Ok(previous) => previous,
        Err(error) => return Some(error.response()),
    };
    let current: Document<'_> = serde_json::from_slice(&previous).ok()?;
    let actual = revision(&current)?;
    if !matches_base(options.expected_file.as_deref()) {
        return Some(br#"{"baseChanged":true}"#.to_vec());
    }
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
    let record = read_index_file()?;
    let history = read_index(&record)?;
    let mut index = if options.weld_start.is_some_and(|start| start != expected) {
        let index = migrate(history, &current, &options)?;
        if !index.redo.is_empty() || index.undo.last().and_then(|e| e.weld_start) != options.weld_start {
            return history_error("焊接之后已有其他操作，请重新选择顶点");
        }
        index
    } else {
        append_fields(history, &current, &document, &options)?
    };
    if let Some(start) = options.weld_start {
        index.undo.last_mut()?.weld_start = Some(start);
    }
    // The undo snapshot now owns everything it needs. Release the working
    // bytes before staging another full document alongside the history index.
    drop(current);
    drop(previous);
    document.insert("revision".into(), &revision);
    document.insert("updated".into(), time);
    let log = (actual + 1, serde_json::from_str(time.get()).ok()?, operation);
    publish_revision(&options, document, &index, [log], false, options.draft)
}

#[path = "draft_batch.rs"]
mod draft_batch;

// The project's chosen space survives history travel. Keep the original
// composition space of legacy images and skip linear material data.
fn restore_working_colors(current: &Document<'_>, restored: &Document<'_>)
    -> Result<Option<Box<RawValue>>, &'static str>
{
    const INVALID: &str = "工程工作色彩空间无效";
    let (Some(current), Some(restored)) = (current.get("paint"), restored.get("paint")) else {
        return Ok(None);
    };
    if current.get() == "null" || restored.get() == "null" { return Ok(None); }
    let current: Document<'_> = serde_json::from_str(current.get()).map_err(|_| INVALID)?;
    let Some(space) = current.get("workingColorSpace").copied()
        .filter(|raw| !matches!(raw.get(), "null" | "\"\"" | "false" | "0"))
    else { return Ok(None) };
    let space_name: String = serde_json::from_str(space.get()).map_err(|_| INVALID)?;
    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct Catalog<'a> {
        #[serde(borrow)]
        color_groups: Vec<(&'a str, Vec<[&'a str; 2]>)>,
    }
    let catalog: Catalog<'_> = serde_json::from_str(
        include_str!("../../uv-selection-wasm/src/material_graph/catalog.json"),
    ).map_err(|_| INVALID)?;
    if space_name == "linear" || !catalog.color_groups.iter()
        .flat_map(|(_, profiles)| profiles)
        .any(|[id, _]| *id == space_name)
    {
        return Err(INVALID);
    }
    let mut paint: Document<'_> = serde_json::from_str(restored.get()).map_err(|_| INVALID)?;
    let space_of = |value: &RawValue| serde_json::from_str::<String>(value.get()).ok();
    let changed = paint.get("workingColorSpace")
        .and_then(|raw| space_of(raw)).as_deref() != Some(space_name.as_str());
    let mut changes = IndexMap::new();
    if let Some(raw) = paint.get("imageDocuments").filter(|raw| raw.get() != "null") {
        let images: Document<'_> = serde_json::from_str(raw.get()).map_err(|_| INVALID)?;
        for (id, image) in images {
            let mut fields: Document<'_> = serde_json::from_str(image.get()).map_err(|_| INVALID)?;
            let color = fields.get("colorSpace").copied();
            let color_name = color.and_then(space_of);
            if matches!(color_name.as_deref(), Some("linear"))
                || color_name.as_deref() == Some(space_name.as_str())
            {
                changes.insert(id, Cow::Borrowed(image));
                continue;
            }
            let composition = fields.get("compositionColorSpace").copied()
                .filter(|raw| raw.get() != "null").or(color);
            fields.insert("colorSpace".into(), space);
            match composition {
                Some(raw) if space_of(raw).as_deref() != Some(space_name.as_str()) => {
                    fields.insert("compositionColorSpace".into(), raw);
                }
                _ => { fields.shift_remove("compositionColorSpace"); }
            }
            changes.insert(id, Cow::Owned(serde_json::value::to_raw_value(&fields).map_err(|_| INVALID)?));
        }
    }
    let images = if changes.values().any(|image| matches!(image, Cow::Owned(_))) {
        Some(serde_json::value::to_raw_value(&changes).map_err(|_| INVALID)?)
    } else { None };
    if !changed && images.is_none() { return Ok(None); }
    paint.insert("workingColorSpace".into(), space);
    if let Some(images) = &images { paint.insert("imageDocuments".into(), images); }
    serde_json::value::to_raw_value(&paint).map(Some).map_err(|_| INVALID)
}

pub(crate) fn travel(bytes: &[u8], receipt: bool) -> Option<Vec<u8>> {
    let (options, id, expected, direction, steps, updated): (
        Options, String, &RawValue, &RawValue, &RawValue, &RawValue,
    ) = serde_json::from_slice(bytes).ok()?;
    let previous = match read_working() {
        Ok(previous) => previous,
        Err(error) => return Some(error.response()),
    };
    let mut current: Document<'_> = serde_json::from_slice(&previous).ok()?;
    let raw_source = current.get("source").copied().filter(|source| source.get().starts_with('{'));
    let Some(raw_source) = raw_source.filter(|_| {
        document_id(&current).as_deref() == Some(id.as_str())
            && current.get("name").is_some_and(|name| name.get().starts_with('"'))
    }) else {
        return Some(WorkingError::Invalid.response());
    };
    let actual = revision(&current)?;
    if !(receipt && expected.get() == "null") && serde_json::from_str::<u64>(expected.get()).ok() != Some(actual) {
        return serde_json::to_vec(&json!({"conflict":actual})).ok();
    }
    let Some(source) = options.layout.map_raw_source(raw_source, false) else {
        return history_error("登记路径无效或越出工作区");
    };
    let record = read_index_file()?;
    let history = read_index(&record)?;
    let result = restore_with(history, (&current, previous.trim_ascii()), &options, direction, steps, Some(updated),
        |restored, index, direction, steps| {
            // The working document can still contain package-relative paths.
            let Some(source) = options.layout.map_raw_source(restored.get("source")?, false) else {
                return history_error("登记路径无效或越出工作区");
            };
            let paint = match restore_working_colors(&current, &restored) {
                Ok(paint) => paint,
                Err(error) => return history_error(error),
            };
            let restored: Document<'_> = restored.into_iter().map(|(key, raw)| {
                let value = match key.as_str() {
                    "source" => source.as_ref(),
                    "paint" => paint.as_deref().unwrap_or(raw),
                    _ => raw,
                };
                (key, value)
            }).collect();
            if let Err(error) = validate_project(|key| restored.get(key).copied()) {
                return history_error(error);
            }
            let summary = serde_json::value::to_raw_value(&direction).ok()?;
            let steps_raw = serde_json::value::to_raw_value(&steps).ok()?;
            let mut operation = BTreeMap::from([("summary", summary.as_ref())]);
            if steps > 1 { operation.insert("steps", &steps_raw); }
            let draft = current.get("workflowType")
                .and_then(|raw| serde_json::from_str::<&str>(raw.get()).ok()) == Some("pbr_paint");
            let time = serde_json::from_str(restored.get("updated")?.get()).ok()?;
            let log = (revision(&restored)?, time, operation);
            publish_revision(&options, restored, &index, [log], !receipt, draft)
        })?;
    // An offline CLI holds the store lock and needs only the actual revisions.
    // Avoid encoding a potentially large restored project for a small receipt.
    if receipt {
        let mut reply = if result == b"null" {
            json!({"revision": actual})
        } else {
            serde_json::from_slice(&result).ok()?
        };
        reply["previousRevision"] = json!(actual);
        return serde_json::to_vec(&reply).ok();
    }
    if result == b"null" {
        current.insert("source".into(), &source);
        serde_json::to_vec(&BTreeMap::from([("restored", current)])).ok()
    } else {
        Some(result)
    }
}

fn restore(history: History<'_>, bytes: &[u8]) -> Option<Vec<u8>> {
    let (options, current, direction, steps, updated): (
        Options,
        &RawValue,
        &RawValue,
        &RawValue,
        Option<&RawValue>,
    ) = serde_json::from_slice(bytes).ok()?;
    let fields = serde_json::from_str(current.get()).ok()?;
    restore_with(history, (&fields, current.get().as_bytes()), &options, direction, steps, updated,
        |restored, index, _, _| {
            #[derive(Serialize)]
            struct Restored<'a> {
                restored: Document<'a>,
                index: IndexedHistory,
            }
            serde_json::to_vec(&Restored {
                restored,
                index: IndexedHistory { version: 2, stacks: index },
            }).ok()
        })
}

fn restore_with(
    mut history: History<'_>,
    (current_doc, current_bytes): (&Document<'_>, &[u8]),
    options: &Options,
    direction: &RawValue,
    steps: &RawValue,
    updated: Option<&RawValue>,
    finish: impl FnOnce(Document<'_>, Index, Direction, usize) -> Option<Vec<u8>>,
) -> Option<Vec<u8>> {
    let direction = serde_json::from_str::<Direction>(direction.get());
    let steps = serde_json::from_str::<usize>(steps.get());
    let (Ok(direction), Ok(steps @ 1..=MAX_LIMIT)) = (direction, steps) else {
        return history_error("历史操作需要 1–1000 个完整步骤");
    };
    limit_history(&mut history, options.limit);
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
    let start = count.checked_sub(steps)?;
    let mut index = migrate(history, current_doc, options)?;
    let (from, to) = match direction {
        Direction::Undo => (&mut index.undo, &mut index.redo),
        Direction::Redo => (&mut index.redo, &mut index.undo),
    };
    let snapshot = load_snapshot(&from.get(start)?.hash, current_bytes)?;
    let mut restored: Document<'_> = serde_json::from_slice(&snapshot).ok()?;
    if document_id(&restored)? != document_id(current_doc)? {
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
    // Keep catalog renames across both sides of the history cursor. Ordinary
    // edits that change a name inside one revision lineage still travel normally.
    let renamed = current_doc.get("nameRevision").copied()
        .filter(|stamp| restored.get("nameRevision").map(|raw| raw.get()) != Some(stamp.get()));
    if let Some(stamp) = renamed {
        restored.insert("nameRevision".into(), stamp);
    }
    if renamed.is_some() || (restored.contains_key("untitled") && !current_doc.contains_key("untitled")) {
        restored.shift_remove("untitled");
        restored.insert("name".into(), current_doc.get("name").copied()?);
    }
    let revision;
    if let Some(updated) = updated {
        revision = next_revision(current_doc)?;
        restored.insert("revision".into(), &revision);
        restored.insert("updated".into(), updated);
        if let Some(receipts) = current_doc.get("strokeSaveReceipts") {
            restored.insert("strokeSaveReceipts".into(), receipts);
        }
    }
    let mut hash = save_snapshot(current_doc, &options.layout)?;
    for mut entry in from.drain(start..).rev() {
        entry.weld_start = None;
        std::mem::swap(&mut entry.hash, &mut hash);
        to.push(entry);
    }
    finish(restored, index, direction, steps)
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

#[path = "history_chunks.rs"]
mod chunks;

fn compress(input: &[u8]) -> Option<chunks::Packed> {
    if packed_strokes_dominate(input) {
        // A short full-compression probe catches repeated checkpoints, which
        // still benefit from matching duplicated text across the gzip window.
        let sample_size = 64 * 1024;
        let start = (input.len() - sample_size) / 2;
        let sample = gzip(&input[start..start + sample_size])?;
        if sample.len() >= sample_size * 2 / 3 {
            return chunks::compress(input, packed_gzip);
        }
    }
    chunks::compress(input, gzip)
}

fn packed_gzip(input: &[u8]) -> Option<Vec<u8>> {
    // Add 16 to select the gzip wrapper. It takes 12 more bytes
    // than the zlib wrapper used by compress_bound.
    let config = zlib_rs::DeflateConfig {
        level: 3,
        window_bits: 15 + 16,
        mem_level: 9,
        strategy: zlib_rs::Strategy::HuffmanOnly,
        ..Default::default()
    };
    let mut bytes = vec![0; zlib_rs::compress_bound(input.len()) + 12];
    let (compressed, status) = zlib_rs::compress_slice(&mut bytes, input, config);
    let size = compressed.len();
    bytes.truncate(size);
    (status == zlib_rs::ReturnCode::Ok).then_some(bytes)
}

fn gzip(input: &[u8]) -> Option<Vec<u8>> {
    let mut codec = GzEncoder::new(Vec::new(), Compression::new(3));
    codec.write_all(input).ok()?;
    codec.finish().ok()
}

fn packed_strokes_dominate(input: &[u8]) -> bool {
    const MIN_ARCHIVE: usize = 256 * 1024;
    // H4sI is the base64 prefix for a gzip DEFLATE header. Match the
    // property in compact JSON and count only the existing compressed text.
    const MARKER: &[u8] = br#""strokeBlock":"H4sI"#;
    if input.len() < MIN_ARCHIVE {
        return false;
    }
    // Keep the usual compression for documents with substantial editable JSON.
    let mut required = input.len() - input.len() / 10;
    for start in memchr::memmem::find_iter(input, MARKER) {
        let tail = &input[start + MARKER.len()..];
        let Some(size) = memchr::memchr(b'"', tail) else { break };
        if size + 4 >= required {
            return true;
        }
        required -= size + 4;
    }
    false
}

fn decompress(hash: &str, mut gzip: &[u8], current: &[u8]) -> Option<Vec<u8>> {
    let mut json = Vec::new();
    let mut hints = chunks::members(current);
    while !gzip.is_empty() {
        // Only skip inflation if every gzip byte, including the footer,
        // matches a member generated from this working document's bytes.
        if let Some((raw, packed)) = hints.next().flatten().filter(|(_, b)| gzip.starts_with(b)) {
            json.extend_from_slice(raw);
            gzip = &gzip[packed.len()..];
        } else {
            GzDecoder::new(&mut gzip).read_to_end(&mut json).ok()?;
        }
        gzip = &gzip[gzip.iter().take_while(|&&byte| byte == 0).count()..];
    }
    (digest_hex(Sha256::digest(&json)) == hash).then_some(json)
}

fn snapshot_file(hash: &str) -> String {
    format!("{SNAPSHOTS}/{hash}.json.gz")
}

// A damaged file can still have the expected content-addressed name. Compare
// with the current bytes while we have them, without decoding a second document.
fn matches_snapshot(file: HostReader, expected: &[u8]) -> bool {
    let mut decoder = flate2::read::MultiGzDecoder::new(file);
    let mut buffer = [0u8; 16 * 1024];
    for chunk in expected.chunks(buffer.len()) {
        let part = &mut buffer[..chunk.len()];
        if decoder.read_exact(part).is_err() || part != chunk {
            return false;
        }
    }
    // Reading through the footer also verifies the final gzip checksum.
    matches!(decoder.read(&mut buffer[..1]), Ok(0))
}

fn save_snapshot(document: &Document<'_>, layout: &Layout) -> Option<String> {
    // Clone the small index, not the potentially huge values it borrows.
    let mut content = document.clone();
    let source = layout.map_raw_source(content.get("source")?, true)?;
    content.insert("source".into(), &source);
    content.retain(|key, _| !matches!(key.as_str(), "revision" | "updated" | "strokeSaveReceipts"));
    let input = serde_json::to_vec(&content).ok()?;
    let hash = digest_hex(Sha256::digest(&input));
    let file = snapshot_file(&hash);
    if HostReader::open(&file).ok()?.is_some_and(|reader| matches_snapshot(reader, &input)) {
        return Some(hash);
    }
    let bytes = compress(&input)?;
    prepare_directory(SNAPSHOTS).ok()?;
    let stage = create_stage().ok()?;
    let temporary = format!("{stage}/snapshot.json.gz");
    let result = write_buffers(&temporary, bytes.buffers(), true).and_then(|()| replace(&temporary, &file));
    clear_stage(&stage, result.is_err());
    result.ok()?;
    Some(hash)
}

fn load_snapshot(hash: &str, current: &[u8]) -> Option<Vec<u8>> {
    if !valid_hash(hash) {
        return None;
    }
    let mut file = HostReader::open(&snapshot_file(hash)).ok()??;
    let mut bytes = Vec::new();
    file.read_to_end(&mut bytes).ok()?;
    decompress(hash, &bytes, current)
}

pub(crate) fn request(operation: u32, bytes: &[u8]) -> Option<Vec<u8>> {
    if matches!(operation, 7 | 8 | 10) {
        return draft_batch::journal(operation, bytes)
            .or_else(|| history_error("恢复日志损坏或与工程不匹配，原工程未修改"));
    }
    if matches!(operation, 6 | 9) {
        return draft_batch::commit(bytes, operation == 9).or_else(|| history_error("无法验证增量草稿，已保留原工程"));
    }
    if operation == 3 {
        return prune(bytes);
    }
    if operation == 5 {
        return travel(bytes, false);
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
