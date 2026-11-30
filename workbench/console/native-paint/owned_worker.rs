//! A worker is owned by the process holding the writing end of stdin.

use std::ffi::OsString;
use std::fs::{File, TryLockError};
use std::io::{self, Read, Write};
use std::path::Path;
use std::process::{Command, ExitCode, Stdio};
use std::sync::mpsc::{self, Receiver, RecvTimeoutError};
use std::time::Duration;

const POLL: Duration = Duration::from_millis(25);
const OWNER_GONE: u8 = 3;

fn pipe_owner() -> Receiver<()> {
    let (owner, closed) = mpsc::channel();
    std::thread::spawn(move || {
        let _ = io::stdin().lock().read(&mut [0]);
        drop(owner);
    });
    closed
}

fn owner_closed(owner: &Receiver<()>, wait: Duration) -> bool {
    !matches!(owner.recv_timeout(wait), Err(RecvTimeoutError::Timeout))
}

fn wait_for_lock(path: &Path, owner: &Receiver<()>) -> io::Result<Option<File>> {
    let file = arachne_paint::open_process_lock(path)?;
    let mut waiting = false;
    loop {
        match file.try_lock() {
            Ok(()) => return Ok(Some(file)),
            Err(TryLockError::WouldBlock) => {
                if !waiting {
                    println!("ARACHNE_MODEL_STAGE {{\"stage\":\"等待上次模型任务释放表面\"}}");
                    io::stdout().flush()?;
                    waiting = true;
                }
                if owner_closed(owner, POLL) {
                    return Ok(None);
                }
            }
            Err(TryLockError::Error(error)) => return Err(error),
        }
    }
}

pub(crate) fn run(lock: Option<&Path>, executable: &OsString, arguments: &[OsString]) -> io::Result<ExitCode> {
    let owner = pipe_owner();
    let _lock = if let Some(path) = lock {
        let Some(file) = wait_for_lock(path, &owner)? else { return Ok(ExitCode::from(OWNER_GONE)); };
        Some(file)
    } else {
        None
    };
    if owner_closed(&owner, Duration::ZERO) {
        return Ok(ExitCode::from(OWNER_GONE));
    }
    let mut command = Command::new(executable);
    command.args(arguments).stdin(Stdio::null()).stdout(Stdio::inherit()).stderr(Stdio::inherit());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x08000000); // CREATE_NO_WINDOW
    }
    let mut child = command.spawn()?;
    loop {
        if let Some(status) = child.try_wait()? {
            return Ok(status.code().and_then(|code| u8::try_from(code).ok()).map_or(ExitCode::FAILURE, ExitCode::from));
        }
        if owner_closed(&owner, POLL) {
            // wait() also covers a natural exit concurrent with pipe closure.
            // Keep the cache lease until the worker has definitely stopped.
            let _ = child.kill();
            child.wait()?;
            return Ok(ExitCode::from(OWNER_GONE));
        }
    }
}
