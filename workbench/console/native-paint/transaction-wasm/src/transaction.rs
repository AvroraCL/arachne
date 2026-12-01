use crate::file_hash::{digest_hex, sha256_reader};
use serde::{Deserialize, Serialize};
use serde_json::value::RawValue;
use sha2::{Digest, Sha256};
use std::collections::BTreeMap;
use std::io::{self, Read};
use std::mem::MaybeUninit;
use std::ptr::slice_from_raw_parts_mut;
use std::slice::from_raw_parts;

const PENDING: &str = ".save-pending.json";
const HISTORY: &str = "history.json";
const PROJECT: &str = "project.json";
const STAGE_LEN: usize = 12;
const NEW_STAGE_PREFIX: &str = ".new-project-";
const INITIAL_HISTORY: &[u8] = b"{\n  \"undo\": [],\n  \"redo\": []\n}\n";

#[link(wasm_import_module = "files")]
extern "C" {
    fn new_stage(name: *mut u8) -> i32;
    fn open_read(path: *const u8, length: usize) -> i32;
    fn file_length(fd: i32) -> f64;
    fn read(fd: i32, data: *mut u8, length: usize, position: f64) -> i32;
    fn close(fd: i32);
    fn append_file(path: *const u8, length: usize, data: *const u8, bytes: usize) -> i32;
    fn write_exclusive(path: *const u8, length: usize, data: *const u8, bytes: usize, flush: i32) -> i32;
    fn rename(from: *const u8, from_length: usize, to: *const u8, to_length: usize) -> i32;
    fn remove_marker(path: *const u8, length: usize) -> i32;
    fn remove_stage(path: *const u8, length: usize, unpublished: i32);
    fn exists(path: *const u8, length: usize) -> i32;
    fn ensure_dir(path: *const u8, length: usize) -> i32;
    fn clone_file(from: *const u8, from_length: usize, to: *const u8, to_length: usize) -> i32;
    fn take_error(output: *mut u8, length: usize) -> usize;
}

pub(crate) struct HostReader(i32);

impl HostReader {
    pub(crate) fn open(path: &str) -> Result<Option<Self>, Failure> {
        match unsafe { open_read(path.as_ptr(), path.len()) } {
            -2 => Ok(None),
            -1 => Err(Failure::Host),
            fd => Ok(Some(Self(fd))),
        }
    }

    pub(crate) fn tail(&self, limit: usize) -> Result<(Vec<u8>, bool), Failure> {
        let size = unsafe { file_length(self.0) };
        if size < 0.0 {
            return Err(Failure::Host);
        }
        let start = (size - limit as f64).max(0.0);
        let mut bytes = vec![0; (size - start) as usize];
        let count = self.read_at(&mut bytes, start).map_err(|_| Failure::Host)?;
        bytes.truncate(count);
        Ok((bytes, start > 0.0))
    }

    fn read_at(&self, bytes: &mut [u8], position: f64) -> io::Result<usize> {
        let count = unsafe { read(self.0, bytes.as_mut_ptr(), bytes.len(), position) };
        usize::try_from(count).map_err(|_| io::Error::other("host read failed"))
    }
}

impl Read for HostReader {
    fn read(&mut self, bytes: &mut [u8]) -> io::Result<usize> {
        self.read_at(bytes, -1.0)
    }
}

impl Drop for HostReader {
    fn drop(&mut self) {
        unsafe { close(self.0) };
    }
}

#[derive(Deserialize, Serialize)]
struct Transaction {
    version: u32,
    stage: String,
    files: Fingerprints,
}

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

pub(crate) fn take_host_error() -> Option<String> {
    let mut bytes = [0; 64];
    let length = unsafe { take_error(bytes.as_mut_ptr(), bytes.len()) };
    (length != 0).then(|| String::from_utf8_lossy(&bytes[..length]).into_owned())
}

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

fn host_result(value: i32) -> Result<(), Failure> {
    if value == 0 {
        Ok(())
    } else {
        Err(Failure::Host)
    }
}

pub(crate) fn sync_write(path: &str, bytes: &[u8]) -> Result<(), Failure> {
    write(path, bytes, true)
}

pub(crate) fn write(path: &str, bytes: &[u8], flush: bool) -> Result<(), Failure> {
    host_result(unsafe {
        write_exclusive(path.as_ptr(), path.len(), bytes.as_ptr(), bytes.len(), i32::from(flush))
    })
}

pub(crate) fn append(path: &str, bytes: &[u8]) -> Result<(), Failure> {
    host_result(unsafe { append_file(path.as_ptr(), path.len(), bytes.as_ptr(), bytes.len()) })
}

pub(crate) fn replace(from: &str, to: &str) -> Result<(), Failure> {
    host_result(unsafe { rename(from.as_ptr(), from.len(), to.as_ptr(), to.len()) })
}

pub(crate) fn clone_snapshot(from: &str, to: &str) -> Result<(), Failure> {
    host_result(unsafe { clone_file(from.as_ptr(), from.len(), to.as_ptr(), to.len()) })
}

pub(crate) fn create_stage() -> Result<String, Failure> {
    let mut name = [0; STAGE_LEN];
    host_result(unsafe { new_stage(name.as_mut_ptr()) })?;
    String::from_utf8(name.to_vec()).map_err(|_| Failure::Host)
}

pub(crate) fn path_exists(path: &str) -> bool {
    unsafe { exists(path.as_ptr(), path.len()) != 0 }
}

pub(crate) fn prepare_directory(path: &str) -> Result<(), Failure> {
    host_result(unsafe { ensure_dir(path.as_ptr(), path.len()) })
}

pub(crate) fn remove_file(path: &str) -> Result<(), Failure> {
    host_result(unsafe { remove_marker(path.as_ptr(), path.len()) })
}

pub(crate) fn clear_stage(stage: &str, unpublished: bool) {
    unsafe { remove_stage(stage.as_ptr(), stage.len(), i32::from(unpublished)) };
}

fn apply(folder: &str, record: &Transaction, recovering: bool) -> Result<(), Failure> {
    let stage = format!("{folder}{}", record.stage);
    let entries = [
        (HISTORY, &record.files.history),
        (PROJECT, &record.files.project),
    ]
    .map(|(name, hash)| {
        let source = format!("{stage}/{name}");
        let staged = path_exists(&source);
        (format!("{folder}{name}"), source, staged, hash)
    });
    if recovering {
        for (name, source, staged, expected) in &entries {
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
    remove_file(&format!("{folder}{PENDING}"))?;
    clear_stage(&stage, false);
    Ok(())
}

/// Recover relative to the host root or a validated directory prefix ending in '/'.
pub(crate) fn recover(folder: &str) -> Result<bool, Failure> {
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
    apply(folder, &record, true)?;
    Ok(true)
}

pub(crate) fn save(history: &[u8], project: &[u8]) -> Result<bool, Failure> {
    recover("")?;
    let stage = create_stage()?;
    let prepare = || -> Result<Transaction, Failure> {
        sync_write(&format!("{stage}/{HISTORY}"), history)?;
        sync_write(&format!("{stage}/{PROJECT}"), project)?;
        let record = Transaction {
            version: 1,
            stage: stage.to_owned(),
            files: Fingerprints {
                history: digest_hex(Sha256::digest(history)),
                project: digest_hex(Sha256::digest(project)),
            },
        };
        let mut journal = serde_json::to_vec(&record).map_err(|_| Failure::Invalid)?;
        journal.push(b'\n');
        let staged = format!("{stage}/{PENDING}");
        sync_write(&staged, &journal)?;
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
    apply("", &record, false)?;
    Ok(true)
}

pub(crate) fn valid_project_id(id: &str) -> bool {
    !id.is_empty() && id.len() <= 100
        && id.bytes().all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_'))
}

fn publish_new(stage: &[u8], project: &[u8]) -> Result<bool, Failure> {
    #[derive(Deserialize)]
    struct Project<'a> {
        id: &'a str,
        revision: u64,
    }

    let stage = std::str::from_utf8(stage).map_err(|_| Failure::Invalid)?;
    let suffix = stage.strip_prefix(NEW_STAGE_PREFIX).ok_or(Failure::Invalid)?;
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

fn replace_document(name: &[u8], bytes: &[u8]) -> Result<bool, Failure> {
    let name = std::str::from_utf8(name).map_err(|_| Failure::Invalid)?;
    if name.is_empty() || matches!(name, "." | "..") || name.contains(['/', '\0']) {
        return Err(Failure::Invalid);
    }
    prepare_directory("")?;
    replace_staged_file(name, bytes).map(|()| true)
}

pub(crate) fn replace_staged_file(name: &str, bytes: &[u8]) -> Result<(), Failure> {
    let stage = create_stage()?;
    let temporary = format!("{stage}/document");
    let result = write(&temporary, bytes, false).and_then(|()| replace(&temporary, name));
    clear_stage(&stage, result.is_err());
    result
}

fn status(result: Result<bool, Failure>) -> i32 {
    match result {
        Ok(recovered) => i32::from(recovered),
        Err(Failure::Invalid) => 2,
        Err(Failure::Host) => 3,
    }
}

#[no_mangle]
pub extern "C" fn transaction_alloc(length: usize) -> *mut u8 {
    Box::into_raw(Box::<[u8]>::new_uninit_slice(length)).cast()
}

/// # Safety
/// `data` must own a buffer of exactly `length` bytes from transaction_alloc.
#[no_mangle]
pub unsafe extern "C" fn transaction_free(data: *mut u8, length: usize) {
    drop(unsafe {
        Box::from_raw(slice_from_raw_parts_mut(
            data.cast::<MaybeUninit<u8>>(),
            length,
        ))
    });
}

#[no_mangle]
pub extern "C" fn transaction_recover() -> i32 {
    status(recover(""))
}

/// # Safety
/// Both buffers must be readable for their given lengths.
#[no_mangle]
pub unsafe extern "C" fn transaction_save(
    history: *const u8,
    history_len: usize,
    project: *const u8,
    project_len: usize,
) -> i32 {
    status(save(
        unsafe { from_raw_parts(history, history_len) },
        unsafe { from_raw_parts(project, project_len) },
    ))
}

/// # Safety
/// Both buffers must be readable for their given lengths.
#[no_mangle]
pub unsafe extern "C" fn transaction_publish_new(
    stage: *const u8,
    stage_len: usize,
    project: *const u8,
    project_len: usize,
) -> i32 {
    status(publish_new(
        unsafe { from_raw_parts(stage, stage_len) },
        unsafe { from_raw_parts(project, project_len) },
    ))
}

/// # Safety
/// Both buffers must be readable for their given lengths.
#[no_mangle]
pub unsafe extern "C" fn transaction_replace_document(
    name: *const u8,
    name_len: usize,
    document: *const u8,
    document_len: usize,
) -> i32 {
    status(replace_document(
        unsafe { from_raw_parts(name, name_len) },
        unsafe { from_raw_parts(document, document_len) },
    ))
}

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
    let mut line = serde_json::to_vec(&Operation { revision, time, fields })
        .map_err(|_| Failure::Invalid)?;
    line.push(b'\n');
    append("operations.jsonl", &line)
}

/// # Safety
/// Input must be readable for `length` initialized bytes.
#[no_mangle]
pub unsafe extern "C" fn project_operation_call(
    _operation: u32,
    input: *const u8,
    length: usize,
) -> u64 {
    let input = unsafe { from_raw_parts(input, length) };
    let result = (|| {
        let (revision, time, fields) = serde_json::from_slice(input).ok()?;
        append_operation(revision, time, fields).ok()?;
        Some(b"true".to_vec())
    })();
    crate::output(result)
}
