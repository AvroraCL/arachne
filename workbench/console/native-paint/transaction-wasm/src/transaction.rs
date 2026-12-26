#[cfg(not(target_arch = "wasm32"))]
use crate::file_hash::{digest_hex, sha256_reader};
#[cfg(not(target_arch = "wasm32"))]
use serde::{Deserialize, Serialize};
#[cfg(not(target_arch = "wasm32"))]
use serde_json::value::RawValue;
#[cfg(not(target_arch = "wasm32"))]
use sha2::{Digest, Sha256};
#[cfg(not(target_arch = "wasm32"))]
use std::collections::BTreeMap;
#[cfg(not(target_arch = "wasm32"))]
use std::io;
#[cfg(target_arch = "wasm32")]
use std::{mem::MaybeUninit, ptr::slice_from_raw_parts_mut};

#[cfg(not(target_arch = "wasm32"))]
const PENDING: &str = ".save-pending.json";
#[cfg(not(target_arch = "wasm32"))]
const HISTORY: &str = "history.json";
#[cfg(not(target_arch = "wasm32"))]
pub(crate) const PROJECT: &str = "project.json";
#[cfg(not(target_arch = "wasm32"))]
pub(crate) const DRAFT: &str = "project-draft.json";

#[cfg(not(target_arch = "wasm32"))]
pub(crate) fn open_working_project(folder: &str) -> Result<Option<HostReader>, Failure> {
    if let Some(draft) = HostReader::open(&format!("{folder}{DRAFT}"))? {
        return Ok(Some(draft));
    }
    HostReader::open(&format!("{folder}{PROJECT}"))
}
#[cfg(not(target_arch = "wasm32"))]
const STAGE_LEN: usize = 12;
#[cfg(not(target_arch = "wasm32"))]
const NEW_STAGE_PREFIX: &str = ".new-project-";
#[cfg(not(target_arch = "wasm32"))]
const INITIAL_HISTORY: &[u8] = b"{\n  \"undo\": [],\n  \"redo\": []\n}\n";

#[cfg(not(target_arch = "wasm32"))]
#[path = "storage_files.rs"]
mod files;
#[cfg(target_arch = "wasm32")]
#[path = "wasm_files.rs"]
mod files;
pub(crate) use files::*;

#[cfg(not(target_arch = "wasm32"))]
#[derive(Deserialize, Serialize)]
struct Transaction {
    version: u32,
    stage: String,
    #[serde(default)]
    draft: bool,
    files: Fingerprints,
}

#[cfg(not(target_arch = "wasm32"))]
#[derive(Deserialize, Serialize)]
struct Fingerprints {
    #[serde(rename = "history.json")]
    history: String,
    #[serde(rename = "project.json")]
    project: String,
}

pub(crate) enum Failure {
    Invalid,
    Host,
}

#[cfg(not(target_arch = "wasm32"))]
fn valid_stage(stage: &str) -> bool {
    stage.len() == STAGE_LEN
        && stage.as_bytes()[..6].eq_ignore_ascii_case(b".save-")
        && stage.as_bytes()[6..].iter().all(u8::is_ascii_alphanumeric)
}

pub(crate) fn valid_digest(digest: &str) -> bool {
    digest.len() == 64
        && digest
            .bytes()
            .all(|byte| matches!(byte, b'0'..=b'9' | b'a'..=b'f'))
}

#[cfg(not(target_arch = "wasm32"))]
pub(crate) fn sync_write(path: &str, bytes: &[u8]) -> Result<(), Failure> {
    write(path, bytes, true)
}

#[cfg(not(target_arch = "wasm32"))]
#[derive(Clone, Copy, PartialEq)]
enum ApplyMode {
    Publish,
    RecoverForRead,
    RecoverForWrite,
}

#[cfg(not(target_arch = "wasm32"))]
fn apply(folder: &str, record: &Transaction, mode: ApplyMode) -> Result<Option<String>, Failure> {
    let stage = format!("{folder}{}", record.stage);
    let mut entries = [
        (HISTORY, &record.files.history),
        (PROJECT, &record.files.project),
    ]
    .map(|(name, hash)| {
        let source = format!("{stage}/{name}");
        let target = if record.draft && name == PROJECT { DRAFT } else { name };
        (format!("{folder}{target}"), source, true, hash)
    });
    if mode != ApplyMode::Publish {
        for (name, source, staged, expected) in &mut entries {
            *staged = staged_file_exists(source)?;
            let actual = if *staged { source.as_str() } else { name };
            let file = HostReader::open(actual)?.ok_or(Failure::Invalid)?;
            if &sha256_reader(file).map_err(|_| Failure::Host)? != *expected {
                return Err(Failure::Invalid);
            }
        }
    }
    for (name, source, staged, _) in entries {
        if staged {
            replace(&source, &name)?;
        }
    }
    // Both files have been installed or verified by digest. A locked marker
    // cannot invalidate this commit. Never overwrite it with a later save.
    if let Err(error) = remove_file(&format!("{folder}{PENDING}")) {
        if !ignore_missing_error() {
            if mode == ApplyMode::RecoverForWrite {
                return Err(error);
            }
            return Ok(take_host_error());
        }
    }
    clear_stage(&stage, false);
    Ok(None)
}

/// Recover relative to the host root or a validated directory prefix ending in '/'.
#[cfg(not(target_arch = "wasm32"))]
pub(crate) fn recover(folder: &str) -> Result<bool, Failure> {
    recover_in(folder, ApplyMode::RecoverForWrite)
}

#[cfg(not(target_arch = "wasm32"))]
pub(crate) fn recover_for_read(folder: &str) -> Result<bool, Failure> {
    recover_in(folder, ApplyMode::RecoverForRead)
}

#[cfg(not(target_arch = "wasm32"))]
fn recover_in(folder: &str, mode: ApplyMode) -> Result<bool, Failure> {
    let Some(file) = HostReader::open(&format!("{folder}{PENDING}"))? else {
        return Ok(false);
    };
    let record: Transaction =
        serde_json::from_reader(io::BufReader::new(file)).map_err(|error| {
            if error.is_io() {
                Failure::Host
            } else {
                Failure::Invalid
            }
        })?;
    if record.version != 1
        || !valid_stage(&record.stage)
        || !valid_digest(&record.files.history)
        || !valid_digest(&record.files.project)
    {
        return Err(Failure::Invalid);
    }
    apply(folder, &record, mode)?;
    Ok(true)
}

#[cfg(not(target_arch = "wasm32"))]
pub(crate) fn save(history: &[u8], project: &[u8], draft: bool) -> Result<Option<String>, Failure> {
    save_if_current(history, project, draft, None)
}

#[cfg(not(target_arch = "wasm32"))]
pub(crate) fn save_if_current(history: &[u8], project: &[u8], draft: bool, base: Option<&str>) -> Result<Option<String>, Failure> {
    recover("")?;
    let stage = create_stage()?;
    let prepare = || -> Result<Transaction, Failure> {
        sync_write(&format!("{stage}/{HISTORY}"), history)?;
        sync_write(&format!("{stage}/{PROJECT}"), project)?;
        let record = Transaction {
            version: 1,
            stage: stage.to_owned(),
            draft,
            files: Fingerprints {
                history: digest_hex(Sha256::digest(history)),
                project: digest_hex(Sha256::digest(project)),
            },
        };
        let mut journal = serde_json::to_vec(&record).map_err(|_| Failure::Invalid)?;
        journal.push(b'\n');
        let staged = format!("{stage}/{PENDING}");
        sync_write(&staged, &journal)?;
        // Last check before making the journal recoverable. A failed guard
        // only discards our private stage, never the newer source project.
        if !matches_base(base) {
            return Err(Failure::Invalid);
        }
        replace(&staged, PENDING)?;
        Ok(record)
    };
    let record = match prepare() {
        Ok(record) => record,
        Err(error) => {
            clear_stage(&stage, true);
            return Err(error);
        }
    };
    apply("", &record, ApplyMode::Publish)
}

pub fn valid_project_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 100
        && id
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_'))
}

#[cfg(not(target_arch = "wasm32"))]
pub fn parse_project_revision(raw: &str) -> Option<u64> {
    // Older projects can store a whole revision as e.g. 3.0.
    serde_json::from_str(raw).ok().or_else(|| {
        let value: f64 = serde_json::from_str(raw).ok()?;
        (value.fract() == 0.0 && (0.0..=9_007_199_254_740_991.0).contains(&value))
            .then_some(value as u64)
    })
}

#[cfg(not(target_arch = "wasm32"))]
pub(crate) fn publish_new(stage: &[u8], project: &[u8]) -> Result<bool, Failure> {
    #[derive(Deserialize)]
    struct Project<'a> {
        id: &'a str,
        revision: u64,
    }

    let stage = std::str::from_utf8(stage).map_err(|_| Failure::Invalid)?;
    let suffix = stage
        .strip_prefix(NEW_STAGE_PREFIX)
        .ok_or(Failure::Invalid)?;
    if suffix.len() != 6 || !suffix.bytes().all(|byte| byte.is_ascii_alphanumeric()) {
        return Err(Failure::Invalid);
    }
    let header: Project = serde_json::from_slice(project).map_err(|_| Failure::Invalid)?;
    let id = header.id;
    if header.revision != 0 || !valid_project_id(id) {
        return Err(Failure::Invalid);
    }
    if path_exists(id) {
        return Err(Failure::Host);
    }
    sync_write(&format!("{stage}/{HISTORY}"), INITIAL_HISTORY)?;
    sync_write(&format!("{stage}/{PROJECT}"), project)?;
    replace(stage, id)?;
    Ok(true)
}

#[cfg(not(target_arch = "wasm32"))]
pub(crate) fn replace_document(name: &[u8], bytes: &[u8]) -> Result<bool, Failure> {
    let name = std::str::from_utf8(name).map_err(|_| Failure::Invalid)?;
    if name.is_empty()
        || matches!(name, "." | "..")
        || name.contains(['/', '\0'])
        || (cfg!(windows) && name.contains(['\\', ':']))
    {
        return Err(Failure::Invalid);
    }
    prepare_directory("")?;
    replace_staged_file(name, bytes).map(|()| true)
}

#[cfg(not(target_arch = "wasm32"))]
pub(crate) fn replace_staged_file(name: &str, bytes: &[u8]) -> Result<(), Failure> {
    write_replacement(name, bytes, false)
}

#[cfg(not(target_arch = "wasm32"))]
pub(crate) fn publish_formal_project(bytes: &[u8]) -> Result<(), Failure> {
    write_replacement(PROJECT, bytes, true)
}

#[cfg(not(target_arch = "wasm32"))]
pub(crate) fn write_replacement(name: &str, bytes: &[u8], flush: bool) -> Result<(), Failure> {
    let stage = create_stage()?;
    let temporary = format!("{stage}/document");
    let result = write(&temporary, bytes, flush).and_then(|()| replace(&temporary, name));
    clear_stage(&stage, result.is_err());
    result
}

#[cfg(target_arch = "wasm32")]
#[no_mangle]
pub extern "C" fn transaction_alloc(length: usize) -> *mut u8 {
    Box::into_raw(Box::<[u8]>::new_uninit_slice(length)).cast()
}

/// # Safety
/// `data` must own a buffer of exactly `length` bytes from transaction_alloc.
#[cfg(target_arch = "wasm32")]
#[no_mangle]
pub unsafe extern "C" fn transaction_free(data: *mut u8, length: usize) {
    drop(unsafe {
        Box::from_raw(slice_from_raw_parts_mut(
            data.cast::<MaybeUninit<u8>>(),
            length,
        ))
    });
}

#[cfg(not(target_arch = "wasm32"))]
pub(crate) fn append_operation(
    revision: u64,
    time: &str,
    fields: BTreeMap<&str, &RawValue>,
) -> Result<(), Failure> {
    #[derive(Serialize)]
    struct Operation<'a> {
        revision: u64,
        time: &'a str,
        #[serde(flatten)]
        fields: BTreeMap<&'a str, &'a RawValue>,
    }
    let mut line = serde_json::to_vec(&Operation {
        revision,
        time,
        fields,
    })
    .map_err(|_| Failure::Invalid)?;
    line.push(b'\n');
    append("operations.jsonl", &line)
}
