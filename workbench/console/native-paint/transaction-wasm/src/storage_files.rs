//! Native file operations for project transactions and history.

use super::{Failure, STAGE_LEN};
use std::{
    cell::RefCell,
    fs::{self, File, OpenOptions},
    io::{self, Read, Write},
    path::{Path, PathBuf},
    sync::atomic::{AtomicU64, Ordering},
    time::{SystemTime, UNIX_EPOCH},
};

struct Storage {
    root: PathBuf,
    error: Option<io::Error>,
}

thread_local! {
    static STORAGE: RefCell<Option<Storage>> = const { RefCell::new(None) };
}

pub(crate) fn with_root<T>(root: &Path, operation: impl FnOnce() -> T) -> (T, Option<io::Error>) {
    STORAGE.with_borrow_mut(|state| {
        *state = Some(Storage {
            root: root.to_owned(),
            error: None,
        });
    });
    let result = operation();
    let storage = STORAGE.with_borrow_mut(|state| state.take().unwrap());
    (result, storage.error)
}

pub(crate) fn storage_root() -> PathBuf {
    STORAGE.with_borrow(|state| state.as_ref().unwrap().root.clone())
}

fn file(path: &str) -> PathBuf {
    STORAGE.with_borrow(|state| state.as_ref().unwrap().root.join(path))
}

fn host<T>(result: io::Result<T>) -> Result<T, Failure> {
    result.map_err(|error| {
        STORAGE.with_borrow_mut(|state| {
            state.as_mut().unwrap().error.get_or_insert(error);
        });
        Failure::Host
    })
}

fn absent(error: &io::Error) -> bool {
    matches!(
        error.kind(),
        io::ErrorKind::NotFound | io::ErrorKind::NotADirectory
    )
}

pub(crate) fn ignore_missing_error() -> bool {
    STORAGE.with_borrow_mut(|state| {
        let error = &mut state.as_mut().unwrap().error;
        if !error.as_ref().is_some_and(absent) {
            return false;
        }
        *error = None;
        true
    })
}

pub(crate) fn error_code(error: &io::Error) -> &'static str {
    use io::ErrorKind::*;
    match error.kind() {
        NotFound => "ENOENT",
        NotADirectory => "ENOTDIR",
        IsADirectory => "EISDIR",
        PermissionDenied => "EACCES",
        AlreadyExists => "EEXIST",
        DirectoryNotEmpty => "ENOTEMPTY",
        StorageFull => "ENOSPC",
        ReadOnlyFilesystem => "EROFS",
        CrossesDevices => "EXDEV",
        InvalidInput => "EINVAL",
        _ => "EIO",
    }
}

pub(crate) fn take_host_error() -> Option<String> {
    STORAGE.with_borrow_mut(|state| {
        state
            .as_mut()
            .unwrap()
            .error
            .take()
            .map(|error| error_code(&error).to_owned())
    })
}

// Windows indexing and on-access scanners can briefly deny delete sharing.
// Retry only the failed syscall, never a write, a history entry or a command.
// Report only the final error to the thread-local storage request.
fn retry_sharing_violation<T>(mut operation: impl FnMut() -> io::Result<T>) -> io::Result<T> {
    #[cfg(windows)]
    for delay in [10, 20, 40, 80, 160] {
        match operation() {
            Err(e) if matches!(e.raw_os_error(), Some(5 | 32 | 33)) => {
                std::thread::sleep(std::time::Duration::from_millis(delay));
            }
            result => return result,
        }
    }
    operation()
}

pub(crate) struct HostReader(File);

// Compare with the stamp taken by the workbench when it loaded the base.
// A copied or restored file can have exactly the same project revision.
pub(crate) fn matches_base(expected: Option<&str>) -> bool {
    let Some(stamp) = expected else { return true };
    let matches = |path: &str, value: &str| {
        let meta = match fs::metadata(file(path)) {
            Ok(meta) => meta,
            Err(err) => return value == "-" && absent(&err),
        };
        let Some(modified) = meta.modified().ok().and_then(|t| t.duration_since(UNIX_EPOCH).ok()) else {
            return false;
        };
        let mut parts = value.split(':');
        let (Some(ino), Some(size), Some(time), Some(change)) =
            (parts.next(), parts.next(), parts.next(), parts.next()) else { return false };
        #[cfg(unix)]
        {
            use std::os::unix::fs::MetadataExt;
            let ctime = meta.ctime() as i128 * 1_000_000_000 + meta.ctime_nsec() as i128;
            if ino.parse().ok() != Some(meta.ino()) || change.parse().ok() != Some(ctime) {
                return false;
            }
        }
        #[cfg(not(unix))]
        let _ = (ino, change);
        size.parse().ok() == Some(meta.len()) && time.parse().ok() == Some(modified.as_nanos())
    };
    stamp.split_once('|').is_some_and(|(formal, draft)| {
        matches(super::PROJECT, formal) && matches(super::DRAFT, draft)
    })
}

impl HostReader {
    pub(crate) fn open(path: &str) -> Result<Option<Self>, Failure> {
        let path = file(path);
        match retry_sharing_violation(|| File::open(&path)) {
            Ok(file) => Ok(Some(Self(file))),
            Err(error) if absent(&error) => Ok(None),
            Err(error) => host(Err(error)),
        }
    }
}

impl Read for HostReader {
    fn read(&mut self, bytes: &mut [u8]) -> io::Result<usize> {
        host(self.0.read(bytes)).map_err(|_| io::Error::other("project file read failed"))
    }

    // Keep File's size-aware reservation for whole snapshots and history.
    fn read_to_end(&mut self, bytes: &mut Vec<u8>) -> io::Result<usize> {
        host(self.0.read_to_end(bytes)).map_err(|_| io::Error::other("project file read failed"))
    }
}

pub(crate) fn write(path: &str, bytes: &[u8], flush: bool) -> Result<(), Failure> {
    write_buffers(path, [bytes], flush)
}

pub(crate) fn write_buffers<'a>(
    path: &str, buffers: impl IntoIterator<Item = &'a [u8]>, flush: bool,
) -> Result<(), Failure> {
    let mut target = host(File::create_new(file(path)))?;
    for bytes in buffers {
        host(target.write_all(bytes))?;
    }
    if flush {
        host(target.sync_all())?;
    }
    Ok(())
}

pub(crate) fn append(path: &str, bytes: &[u8]) -> Result<(), Failure> {
    let path = file(path);
    let mut target = host(retry_sharing_violation(|| {
        OpenOptions::new().append(true).create(true).open(&path)
    }))?;
    host(target.write_all(bytes))
}

pub(crate) fn replace(from: &str, to: &str) -> Result<(), Failure> {
    let (from, to) = (file(from), file(to));
    host(retry_sharing_violation(|| fs::rename(&from, &to)))
}

pub(crate) fn clone_snapshot(from: &str, to: &str) -> Result<(), Failure> {
    let (from, to) = (file(from), file(to));
    match fs::hard_link(&from, &to) {
        Ok(()) => Ok(()),
        Err(error)
            if matches!(
                error.kind(),
                io::ErrorKind::Unsupported
                    | io::ErrorKind::PermissionDenied
                    | io::ErrorKind::CrossesDevices
            ) =>
        {
            let mut source = host(File::open(from))?;
            let mut target = host(File::create_new(to))?;
            host(io::copy(&mut source, &mut target)).map(|_| ())
        }
        Err(error) => host(Err(error)),
    }
}

pub(crate) fn create_stage() -> Result<String, Failure> {
    static NEXT_STAGE: AtomicU64 = AtomicU64::new(0);
    let now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default();
    let mut seed = now.as_nanos() as u64 ^ u64::from(std::process::id());
    seed = seed.wrapping_add(NEXT_STAGE.fetch_add(1, Ordering::Relaxed));
    let mut builder = fs::DirBuilder::new();
    #[cfg(unix)]
    {
        use std::os::unix::fs::DirBuilderExt;
        builder.mode(0o700);
    }
    loop {
        let mut name = [b'0'; STAGE_LEN];
        name[..6].copy_from_slice(b".save-");
        let mut value = seed;
        for digit in &mut name[6..] {
            *digit = b"0123456789abcdefghijklmnopqrstuvwxyz"[(value % 36) as usize];
            value /= 36;
        }
        let name = std::str::from_utf8(&name).unwrap();
        match builder.create(file(name)) {
            Ok(()) => return Ok(name.to_owned()),
            Err(error) if error.kind() == io::ErrorKind::AlreadyExists => {
                seed = seed.wrapping_add(1)
            }
            Err(error) => return host(Err(error)),
        }
    }
}

pub(crate) fn staged_file_exists(path: &str) -> Result<bool, Failure> {
    let path = file(path);
    host(retry_sharing_violation(|| path.try_exists()))
}

pub(crate) fn path_exists(path: &str) -> bool {
    file(path).exists()
}

pub(crate) fn prepare_directory(path: &str) -> Result<(), Failure> {
    host(fs::create_dir_all(file(path)))
}

pub(crate) fn remove_file(path: &str) -> Result<(), Failure> {
    let path = file(path);
    host(retry_sharing_violation(|| fs::remove_file(&path)))
}

pub(crate) fn clear_stage(stage: &str, unpublished: bool) {
    let path = file(stage);
    let result = if unpublished {
        fs::remove_dir_all(path)
    } else {
        fs::remove_dir(path)
    };
    if let Err(error) = result {
        if !absent(&error) {
            eprintln!("无法清理工程保存暂存目录: {error}");
        }
    }
}

pub(crate) fn directory_names(path: &str, directories_only: bool) -> Result<Vec<String>, Failure> {
    let entries = host(fs::read_dir(file(path)))?;
    let mut names = Vec::new();
    for entry in entries {
        let entry = host(entry)?;
        if directories_only {
            let kind = host(entry.file_type())?;
            if !kind.is_dir() && !kind.is_symlink() {
                continue;
            }
        }
        if let Ok(name) = entry.file_name().into_string() {
            names.push(name);
        }
    }
    names.sort_unstable();
    Ok(names)
}

pub(crate) fn birthtime(path: &str) -> Result<Option<f64>, Failure> {
    match fs::metadata(file(path)) {
        Ok(metadata) => Ok(Some(metadata.created().map_or(0.0, |created| {
            match created.duration_since(UNIX_EPOCH) {
                Ok(age) => age.as_secs_f64() * 1000.0,
                Err(age) => -age.duration().as_secs_f64() * 1000.0,
            }
        }))),
        Err(error) if absent(&error) => Ok(None),
        Err(error) => host(Err(error)),
    }
}
