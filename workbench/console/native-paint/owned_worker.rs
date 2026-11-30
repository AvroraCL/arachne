//! A worker is owned by the process holding the writing end of stdin.

use std::ffi::OsString;
use std::fs::{File, TryLockError};
use std::io::{self, BufRead, Read, Write};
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
    spawn_and_wait(&owner, executable, arguments)
}

pub(crate) fn run_legacy_scene(
    config: &Path, executable: &OsString, arguments: &[OsString],
) -> Result<ExitCode, Box<dyn std::error::Error>> {
    let scene = arachne_paint::LegacyScene::load(config)?;
    let owner = pipe_owner();
    let Some(_lock) = wait_for_lock(&scene.lock_path(), &owner)? else {
        return Ok(ExitCode::from(OWNER_GONE));
    };
    if owner_closed(&owner, Duration::ZERO) {
        return Ok(ExitCode::from(OWNER_GONE));
    }
    if !scene.prepare()? {
        return Ok(ExitCode::SUCCESS);
    }
    let code = spawn_and_wait(&owner, executable, arguments)?;
    if code == ExitCode::SUCCESS {
        if owner_closed(&owner, Duration::ZERO) {
            return Ok(ExitCode::from(OWNER_GONE));
        }
        // Blender has exited. If the service closes during rasterization,
        // releasing the process lock leaves the unpublished cache retryable.
        watch_owner_after_child(owner);
        scene.finish()?;
    }
    Ok(code)
}

pub(crate) fn run_legacy_viewport(
    executable: &OsString, arguments: &[OsString],
) -> Result<ExitCode, Box<dyn std::error::Error>> {
    let mut request = String::new();
    if io::stdin().lock().read_line(&mut request)? == 0 {
        return Ok(ExitCode::from(OWNER_GONE));
    }
    let owner = pipe_owner();
    let job = arachne_paint::LegacyViewportJob::prepare(&request)?;
    let mut arguments = arguments.to_vec();
    arguments.push(job.config().into());
    let code = spawn_and_wait(&owner, executable, &arguments)?;
    if code != ExitCode::SUCCESS {
        return Ok(code);
    }
    if owner_closed(&owner, Duration::ZERO) {
        return Ok(ExitCode::from(OWNER_GONE));
    }
    let mut cancelled = false;
    let finished = job.finish(|| {
        cancelled = owner_closed(&owner, Duration::ZERO);
        if cancelled {
            return Err(io::Error::new(io::ErrorKind::Interrupted, "旧视口任务已取消"));
        }
        Ok(())
    });
    if cancelled {
        return Ok(ExitCode::from(OWNER_GONE));
    }
    finished?;
    Ok(ExitCode::SUCCESS)
}

fn watch_owner_after_child(owner: Receiver<()>) {
    std::thread::spawn(move || {
        let _ = owner.recv();
        std::process::exit(i32::from(OWNER_GONE));
    });
}

pub(crate) fn run_legacy_migration(
    executable: &OsString, arguments: &[OsString],
) -> Result<ExitCode, Box<dyn std::error::Error>> {
    let mut request = String::new();
    if io::stdin().lock().read_line(&mut request)? == 0 {
        return Ok(ExitCode::from(OWNER_GONE));
    }
    let owner = pipe_owner();
    let migration = arachne_paint::LegacyMigration::prepare(&request)?;
    let mut arguments = arguments.to_vec();
    arguments.push(migration.capture().into());
    let code = spawn_and_wait(&owner, executable, &arguments)
        .map_err(|_| "旧模型转换失败。请确认本机 Blender 可用，原工程未修改。")?;
    if code == ExitCode::from(OWNER_GONE) || owner_closed(&owner, Duration::ZERO) {
        return Ok(ExitCode::from(OWNER_GONE));
    }
    if code != ExitCode::SUCCESS {
        return Err("旧模型转换失败。请确认本机 Blender 可用，原工程未修改。".into());
    }
    watch_owner_after_child(owner);
    migration.finish()?;
    Ok(ExitCode::SUCCESS)
}

fn spawn_and_wait(owner: &Receiver<()>, executable: &OsString, arguments: &[OsString]) -> io::Result<ExitCode> {
    if owner_closed(owner, Duration::ZERO) {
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
        if owner_closed(owner, POLL) {
            // wait() also covers a natural exit concurrent with pipe closure.
            // Keep the cache lease until the worker has definitely stopped.
            let _ = child.kill();
            child.wait()?;
            return Ok(ExitCode::from(OWNER_GONE));
        }
    }
}
