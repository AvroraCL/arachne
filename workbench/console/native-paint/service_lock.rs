//! Serialize service claims across launches, including older installations.

use crate::local_workbench::write_json;
use serde::{Deserialize, Serialize};
use std::{
    error::Error,
    ffi::OsStr,
    fs::{self, File, TryLockError},
    io::{self, BufReader, Read, Write},
    path::{Path, PathBuf},
};

type Result<T> = std::result::Result<T, Box<dyn Error>>;
// Keep the workbench's service-owner.mjs in sync with this CLI version.
const WORKBENCH_API: &str = "1";

#[derive(Deserialize, Serialize, PartialEq, Eq)]
pub(crate) struct Owner {
    pid: u32,
    pub(crate) url: String,
}

#[cfg(unix)]
fn process_alive(pid: u32) -> bool {
    let Ok(pid) = libc::pid_t::try_from(pid) else {
        return false;
    };
    // Signal zero checks the process without delivering a signal.
    (unsafe { libc::kill(pid, 0) == 0 })
        || io::Error::last_os_error().raw_os_error() == Some(libc::EPERM)
}

#[cfg(windows)]
fn process_alive(pid: u32) -> bool {
    use std::ffi::c_void;
    #[link(name = "kernel32")]
    extern "system" {
        fn OpenProcess(access: u32, inherit: i32, pid: u32) -> *mut c_void;
        fn WaitForSingleObject(handle: *mut c_void, timeout_ms: u32) -> u32;
        fn CloseHandle(handle: *mut c_void) -> i32;
    }
    const SYNCHRONIZE: u32 = 0x0010_0000;
    const ERROR_ACCESS_DENIED: i32 = 5;
    const WAIT_TIMEOUT: u32 = 258;
    // Open only for waiting. A finished process can still have an open handle.
    let process = unsafe { OpenProcess(SYNCHRONIZE, 0, pid) };
    if process.is_null() {
        return io::Error::last_os_error().raw_os_error() == Some(ERROR_ACCESS_DENIED);
    }
    unsafe {
        let state = WaitForSingleObject(process, 0);
        CloseHandle(process);
        state == WAIT_TIMEOUT
    }
}

fn read_owner(file: &Path) -> Result<Option<Owner>> {
    let file = match File::open(file) {
        Ok(file) => file,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(error.into()),
    };
    let owner: Owner = match serde_json::from_reader(BufReader::new(file)) {
        Ok(owner) => owner,
        Err(error) if !error.is_io() => return Ok(None),
        Err(error) => return Err(error.into()),
    };
    Ok((owner.pid > 1 && port_is_valid(&owner.url)).then_some(owner))
}

fn port_is_valid(url: &str) -> bool {
    url.strip_prefix("http://127.0.0.1:").is_some_and(|port| {
        (4..=5).contains(&port.len())
            && port.bytes().all(|byte| byte.is_ascii_digit())
            && port.parse::<u16>().is_ok_and(|port| port >= 1024)
    })
}

fn owner_file(data: &Path) -> std::path::PathBuf {
    data.join("server-lock.json")
}

pub(crate) fn active_owner(data: &Path) -> Result<Option<Owner>> {
    Ok(read_owner(&owner_file(data))?.filter(|owner| process_alive(owner.pid)))
}

fn occupied(data: &Path) -> Result<Box<dyn Error>> {
    let detail =
        read_owner(&owner_file(data))?.map_or_else(String::new, |owner| format!("：{}", owner.url));
    Ok(format!("已有控制台使用该数据目录{detail}；请复用该服务").into())
}

struct Claim {
    record: PathBuf,
    owner: Owner,
    _lock: File,
}

impl Drop for Claim {
    fn drop(&mut self) {
        let clear = || -> Result<()> {
            if read_owner(&self.record)?.as_ref() == Some(&self.owner) {
                fs::remove_file(&self.record)?;
            }
            Ok(())
        };
        if let Err(error) = clear() {
            eprintln!("无法清理控制台状态文件：{error}");
        }
        // _lock follows the cleanup. The next owner can safely publish now.
    }
}

pub(crate) fn claim(data: &Path, pid: u32, url: &str, api: &OsStr) -> Result<()> {
    if api != WORKBENCH_API {
        return Err("Rust 工作台工具与当前版本不匹配".into());
    }
    {
        let mut stdout = io::stdout().lock();
        writeln!(stdout, "workbench-api {WORKBENCH_API}")?;
        stdout.flush()?;
    }
    if pid <= 1 || !port_is_valid(url) {
        return Err("控制台进程或地址无效".into());
    }
    if active_owner(data)?.is_some() {
        return Err(occupied(data)?);
    }
    let lock = arachne_paint::open_process_lock(&data.join(".service/.build.lock"))?;
    match lock.try_lock() {
        Ok(()) => (),
        Err(TryLockError::WouldBlock) => return Err(occupied(data)?),
        Err(TryLockError::Error(error)) => return Err(error.into()),
    }
    if active_owner(data)?.is_some() {
        return Err(occupied(data)?);
    }
    let claim = Claim {
        record: owner_file(data),
        owner: Owner {
            pid,
            url: url.to_owned(),
        },
        _lock: lock,
    };
    write_json(&claim.record, &claim.owner)?;
    {
        let mut stdout = io::stdout().lock();
        writeln!(stdout, "ready")?;
        stdout.flush()?;
    }
    // Losing the service also closes its writing end and releases the claim.
    io::stdin().read(&mut [0])?;
    drop(claim);
    Ok(())
}
