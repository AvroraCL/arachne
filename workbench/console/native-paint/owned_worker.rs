//! A worker is owned by the process holding the writing end of stdin.

use std::ffi::OsString;
use std::fs::{self, File, TryLockError};
use std::io::{self, BufRead, Read, Write};
use std::path::Path;
use std::process::{Child, Command, ExitCode, ExitStatus, Stdio};
use std::sync::mpsc::{self, Receiver, RecvTimeoutError};
use std::time::{Duration, Instant};

#[path = "cycles_session_bridge.rs"]
mod cycles_session_bridge;
pub(crate) use cycles_session_bridge::run as run_cycles_session;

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
    executable: &OsString, arguments: &[OsString], log_path: Option<&Path>,
) -> Result<ExitCode, Box<dyn std::error::Error>> {
    with_viewport_log(log_path, |log| legacy_viewport(executable, arguments, log))
}

fn legacy_viewport(
    executable: &OsString, arguments: &[OsString], log: Option<&File>,
) -> Result<ExitCode, Box<dyn std::error::Error>> {
    let deadline = Instant::now() + VIEWPORT_DEADLINE;
    let mut request = String::new();
    if io::stdin().lock().read_line(&mut request)? == 0 {
        return Ok(ExitCode::from(OWNER_GONE));
    }
    let owner = pipe_owner();
    let job = arachne_paint::LegacyViewportJob::prepare(&request)?;
    let mut arguments = arguments.to_vec();
    arguments.push(job.config().into());
    let code = run_viewport_child(&owner, executable, &arguments, log, deadline)?;
    if code != ExitCode::SUCCESS {
        return Ok(code);
    }
    if owner_closed(&owner, Duration::ZERO) {
        return Ok(ExitCode::from(OWNER_GONE));
    }
    let mut interrupted = None;
    let finished = job.finish(|| {
        if owner_closed(&owner, Duration::ZERO) {
            interrupted = Some(OWNER_GONE);
            Err(io::Error::new(io::ErrorKind::Interrupted, "旧视口任务已取消"))
        } else if Instant::now() >= deadline {
            interrupted = Some(VIEWPORT_TIMEOUT);
            Err(io::Error::new(io::ErrorKind::TimedOut, "旧视口准备超时"))
        } else {
            Ok(())
        }
    });
    if let Some(code) = interrupted {
        return Ok(ExitCode::from(code));
    }
    finished?;
    Ok(ExitCode::SUCCESS)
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

pub(crate) fn run_legacy_cycles_frame(
    workdir: &Path,
    executable: &OsString,
    arguments: &[OsString],
) -> Result<ExitCode, Box<dyn std::error::Error>> {
    let mut request = String::new();
    if io::stdin().lock().read_line(&mut request)? == 0 {
        return Ok(ExitCode::from(OWNER_GONE));
    }
    let owner = pipe_owner();
    if owner_closed(&owner, Duration::ZERO) {
        return Ok(ExitCode::from(OWNER_GONE));
    }
    let frame = arachne_paint::LegacyCyclesFrame::prepare(workdir, &request)?;
    let mut arguments = arguments.to_vec();
    arguments.push(frame.prepared().into());

    // The response pipe carries the verified PNG. Keep all Blender logs on stderr.
    let mut command = worker_command(executable, &arguments);
    let diagnostics = io::stderr();
    #[cfg(unix)]
    {
        use std::os::fd::AsFd;
        command.stdout(diagnostics.as_fd().try_clone_to_owned()?);
    }
    #[cfg(windows)]
    {
        use std::os::windows::io::AsHandle;
        command.stdout(diagnostics.as_handle().try_clone_to_owned()?);
    }
    let mut child = command.spawn()?;
    match wait_owned(&owner, &mut child, None)? {
        WorkerExit::Status(status) if status.success() => {}
        WorkerExit::Status(_) => return Ok(ExitCode::FAILURE),
        WorkerExit::OwnerGone => return Ok(ExitCode::from(OWNER_GONE)),
        WorkerExit::TimedOut => unreachable!(),
    }
    if owner_closed(&owner, Duration::ZERO) {
        return Ok(ExitCode::from(OWNER_GONE));
    }
    // Let the scoped frame directory clean up after an owner disconnect.
    let mut cancelled = false;
    frame.write_preview(io::BufWriter::new(io::stdout().lock()), || {
        cancelled = owner_closed(&owner, Duration::ZERO);
        cancelled
    })?;
    Ok(if cancelled { ExitCode::from(OWNER_GONE) } else { ExitCode::SUCCESS })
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

pub(crate) fn run_legacy_demo(
    console: &Path,
    data: &Path,
    executable: &OsString,
    updated: &str,
) -> Result<ExitCode, Box<dyn std::error::Error>> {
    let owner = pipe_owner();
    let check_alive = || -> Result<(), Box<dyn std::error::Error>> {
        if owner_closed(&owner, Duration::ZERO) {
            return Err(io::Error::new(io::ErrorKind::Interrupted, "示例生成已取消").into());
        }
        Ok(())
    };
    check_alive()?;
    arachne_paint::seed_legacy_demo(console, data, updated, |step| {
        check_alive()?;
        let (label, arguments) = match step {
            arachne_paint::LegacyDemoStep::Scene(folder) => (
                "示例场景".to_owned(),
                crate::blender_runtime::native_demo_args(folder)?,
            ),
            arachne_paint::LegacyDemoStep::Viewport(input) => (
                "示例视口".to_owned(),
                crate::blender_runtime::native_viewport_args(input)?,
            ),
            arachne_paint::LegacyDemoStep::Capture { folder, guides } => (
                if guides { "示例引导" } else { "示例投影" }.to_owned(),
                crate::blender_runtime::native_capture_args(folder, guides)?,
            ),
        };
        let deadline = Instant::now() + Duration::from_secs(180);
        let mut child = worker_command(executable, &arguments).spawn()?;
        match wait_owned(&owner, &mut child, Some(deadline))? {
            WorkerExit::Status(status) if status.success() => Ok(()),
            WorkerExit::Status(status) => Err(format!("Blender 生成示例失败：{label} ({status})").into()),
            WorkerExit::OwnerGone => check_alive(),
            WorkerExit::TimedOut => Err(format!("Blender 生成示例超时：{label}").into()),
        }
    }, check_alive)?;
    Ok(ExitCode::SUCCESS)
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

pub(crate) fn run_cycles_device_probe(
    executable: &OsString, arguments: &[OsString],
) -> Result<ExitCode, Box<dyn std::error::Error>> {
    const TIMEOUT: Duration = Duration::from_secs(20);
    const OUTPUT_LIMIT: u64 = 512 * 1024;
    const FAILED: &str = "Blender 无法启动 Cycles。请检查本机安装。";
    const TIMED_OUT: &str = "检查 Cycles 设备超时，请重试。";
    const NOT_FOUND: &str = "找不到 Blender。请安装 Blender 或设置 ARACHNE_BLENDER。";
    let reply = |value: arachne_paint::CyclesDeviceProbe| -> Result<ExitCode, Box<dyn std::error::Error>> {
        serde_json::to_writer(io::stdout().lock(), &value)?;
        Ok(ExitCode::SUCCESS)
    };
    let owner = pipe_owner();
    if owner_closed(&owner, Duration::ZERO) {
        return Ok(ExitCode::from(OWNER_GONE));
    }
    let deadline = Instant::now() + TIMEOUT;
    let mut command = worker_command(executable, arguments);
    command.stdout(Stdio::piped()).stderr(Stdio::null());
    let mut child = match command.spawn() {
        Ok(child) => child,
        Err(error) => return reply(arachne_paint::CyclesDeviceProbe::failure(
            if error.kind() == io::ErrorKind::NotFound { NOT_FOUND } else { FAILED }
        )),
    };
    let mut pipe = child.stdout.take().unwrap().take(OUTPUT_LIMIT + 1);
    let (sender, collector) = mpsc::channel();
    std::thread::spawn(move || {
        let mut stdout = Vec::new();
        let _ = sender.send(pipe.read_to_end(&mut stdout).map(|_| stdout));
    });
    match wait_owned(&owner, &mut child, Some(deadline))? {
        WorkerExit::OwnerGone => Ok(ExitCode::from(OWNER_GONE)),
        WorkerExit::TimedOut => reply(arachne_paint::CyclesDeviceProbe::failure(TIMED_OUT)),
        WorkerExit::Status(status) if !status.success() => {
            reply(arachne_paint::CyclesDeviceProbe::failure(FAILED))
        }
        WorkerExit::Status(_) => {
            let stdout = collector.recv_timeout(deadline.saturating_duration_since(Instant::now()));
            let reply_value = match stdout {
                Ok(Ok(output)) if output.len() as u64 <= OUTPUT_LIMIT => arachne_paint::cycles_device_report(&output),
                Err(RecvTimeoutError::Timeout) => arachne_paint::CyclesDeviceProbe::failure(TIMED_OUT),
                _ => arachne_paint::CyclesDeviceProbe::failure(FAILED),
            };
            reply(reply_value)
        }
    }
}
