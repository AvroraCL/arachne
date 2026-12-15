//! A worker is owned by the process holding the writing end of stdin.

use std::ffi::OsString;
use std::fs::{self, File, TryLockError};
use std::io::{self, Read, Write};
use std::path::Path;
use std::process::{Child, Command, ExitCode, ExitStatus, Stdio};
use std::sync::mpsc::{self, Receiver, RecvTimeoutError};
use std::time::{Duration, Instant};

const POLL: Duration = Duration::from_millis(25);
const OWNER_GONE: u8 = 3;
const VIEWPORT_TIMEOUT: u8 = 124;
const VIEWPORT_DEADLINE: Duration = Duration::from_secs(180);

pub(crate) fn pipe_owner() -> Receiver<()> {
    let (owner, closed) = mpsc::channel();
    std::thread::spawn(move || {
        let _ = io::stdin().lock().read(&mut [0]);
        drop(owner);
    });
    closed
}

pub(crate) fn owner_closed(owner: &Receiver<()>, wait: Duration) -> bool {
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

pub(crate) fn run_native_viewport_topology(
    log_path: &Path, arguments: &[OsString],
) -> Result<ExitCode, Box<dyn std::error::Error>> {
    with_viewport_log(Some(log_path), |log| {
        let owner = pipe_owner();
        let deadline = Instant::now() + VIEWPORT_DEADLINE;
        let executable = std::env::current_exe()?.into_os_string();
        let command = ["build-topology".into()].into_iter()
            .chain(arguments.iter().cloned()).collect::<Vec<_>>();
        Ok(run_viewport_child(&owner, &executable, &command, log, deadline)?)
    })
}

fn with_viewport_log(
    path: Option<&Path>,
    run: impl FnOnce(Option<&File>) -> Result<ExitCode, Box<dyn std::error::Error>>,
) -> Result<ExitCode, Box<dyn std::error::Error>> {
    let mut log = path.map(|path| {
        if let Some(folder) = path.parent().filter(|folder| !folder.as_os_str().is_empty()) {
            fs::create_dir_all(folder)?;
        }
        File::create(path)
    }).transpose()?;
    let result = run(log.as_ref());
    if let Some(log) = &mut log {
        match &result {
            Ok(code) if *code == ExitCode::from(VIEWPORT_TIMEOUT) => writeln!(log, "模型准备超时，请查看本机日志")?,
            Err(error) => writeln!(log, "{error}")?,
            _ => {}
        }
    }
    result
}

fn run_viewport_child(
    owner: &Receiver<()>, executable: &OsString, arguments: &[OsString], log: Option<&File>,
    deadline: Instant,
) -> io::Result<ExitCode> {
    if owner_closed(owner, Duration::ZERO) {
        return Ok(ExitCode::from(OWNER_GONE));
    }
    let mut command = worker_command(executable, arguments);
    if let Some(log) = log {
        command.stdout(log.try_clone()?).stderr(log.try_clone()?);
    }
    let mut child = command.spawn()?;
    match wait_owned(owner, &mut child, Some(deadline))? {
        WorkerExit::Status(status) if status.success() => Ok(ExitCode::SUCCESS),
        WorkerExit::Status(_) => Ok(ExitCode::FAILURE),
        WorkerExit::OwnerGone => Ok(ExitCode::from(OWNER_GONE)),
        WorkerExit::TimedOut => Ok(ExitCode::from(VIEWPORT_TIMEOUT)),
    }
}

fn worker_command(executable: &OsString, arguments: &[OsString]) -> Command {
    let mut command = Command::new(executable);
    command.args(arguments).stdin(Stdio::null()).stdout(Stdio::inherit()).stderr(Stdio::inherit());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x08000000); // CREATE_NO_WINDOW
    }
    command
}

enum WorkerExit {
    Status(ExitStatus),
    OwnerGone,
    TimedOut,
}

fn wait_owned(
    owner: &Receiver<()>, child: &mut Child, deadline: Option<Instant>,
) -> io::Result<WorkerExit> {
    loop {
        if let Some(status) = child.try_wait()? {
            return Ok(WorkerExit::Status(status));
        }
        let wait = deadline.map_or(POLL, |deadline| deadline.saturating_duration_since(Instant::now()).min(POLL));
        let exit = if owner_closed(owner, wait) {
            WorkerExit::OwnerGone
        } else if deadline.is_some_and(|deadline| Instant::now() >= deadline) {
            WorkerExit::TimedOut
        } else {
            continue;
        };
        // wait() also covers a natural exit concurrent with pipe closure.
        // Keep the cache lease until the worker has definitely stopped.
        let _ = child.kill();
        child.wait()?;
        return Ok(exit);
    }
}

/// Keep stdin as the owner's cancellation pipe. The RPC process reads a
/// single request from a separate file descriptor and receives EOF.
pub fn run_plugin(program: &OsString, request: &Path, arguments: &[OsString]) -> io::Result<ExitCode> {
    let owner = pipe_owner();
    let mut cmd = worker_command(program, arguments);
    cmd.stdin(File::open(request)?);
    let mut child = cmd.spawn()?;
    let deadline = Instant::now() + Duration::from_secs(120);
    match wait_owned(&owner, &mut child, Some(deadline))? {
        WorkerExit::Status(status) if status.success() => Ok(ExitCode::SUCCESS),
        WorkerExit::TimedOut => Ok(ExitCode::from(124)),
        _ => Ok(ExitCode::FAILURE),
    }
}

fn spawn_and_wait(owner: &Receiver<()>, executable: &OsString, arguments: &[OsString]) -> io::Result<ExitCode> {
    if owner_closed(owner, Duration::ZERO) {
        return Ok(ExitCode::from(OWNER_GONE));
    }
    let mut child = worker_command(executable, arguments).spawn()?;
    match wait_owned(owner, &mut child, None)? {
        WorkerExit::Status(status) => Ok(status.code().and_then(|code| u8::try_from(code).ok())
            .map_or(ExitCode::FAILURE, ExitCode::from)),
        WorkerExit::OwnerGone => Ok(ExitCode::from(OWNER_GONE)),
        WorkerExit::TimedOut => unreachable!(),
    }
}
