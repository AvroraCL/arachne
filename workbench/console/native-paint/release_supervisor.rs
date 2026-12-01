//! Launch or reuse the installed workbench, with desktop ownership via stdin EOF.

use crate::{
    local_workbench::{app_version, read_json, user_root, Release, Workbench},
    native_runtime,
    owned_worker::{owner_closed, pipe_owner},
};
use serde::{Deserialize, Serialize};
use serde_json::json;
use std::{
    env,
    error::Error,
    fs::{self, File, OpenOptions},
    io::{self, BufReader, Write},
    net::{Ipv4Addr, TcpListener},
    path::Path,
    process::{Child, Command, Stdio},
    sync::mpsc::Receiver,
    thread,
    time::{Duration, Instant},
};
use uuid::Uuid;

type Result<T> = std::result::Result<T, Box<dyn Error>>;

const POLL: Duration = Duration::from_millis(100);
const START_TIMEOUT: Duration = Duration::from_secs(30);
const STOP_TIMEOUT: Duration = Duration::from_secs(10);

#[derive(Deserialize)]
struct Owner {
    pid: u32,
    url: String,
}

#[derive(Serialize)]
struct Ready<'a> {
    url: String,
    version: &'static str,
    data: &'a Path,
    owned: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pid: Option<u32>,
}

struct Server(Child);

impl Server {
    fn stopped(&mut self) -> io::Result<bool> {
        Ok(self.0.try_wait()?.is_some())
    }
}

impl Drop for Server {
    fn drop(&mut self) {
        drop(self.0.stdin.take());
        let deadline = Instant::now() + STOP_TIMEOUT;
        while Instant::now() < deadline {
            match self.stopped() {
                Ok(true) => return,
                Ok(false) => thread::sleep(POLL),
                Err(_) => break,
            }
        }
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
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

fn running_owner(data: &Path) -> Result<Option<Workbench>> {
    let file = match File::open(data.join("server-lock.json")) {
        Ok(file) => file,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(error.into()),
    };
    let owner: Owner = match serde_json::from_reader(BufReader::new(file)) {
        Ok(owner) => owner,
        Err(error) if !error.is_io() => return Ok(None),
        Err(error) => return Err(error.into()),
    };
    let Some(port) = owner.url.strip_prefix("http://127.0.0.1:") else {
        return Ok(None);
    };
    if owner.pid <= 1
        || !(4..=5).contains(&port.len())
        || !port.bytes().all(|byte| byte.is_ascii_digit())
        || !process_alive(owner.pid)
    {
        return Ok(None);
    }
    Ok(Some(Workbench::from_url(&owner.url)?))
}

fn write_json(file: &Path, content: &impl Serialize) -> Result<()> {
    let temporary = file.with_extension(format!("{}.tmp", Uuid::new_v4()));
    let mut target = File::create_new(&temporary)?;
    let result = (|| -> Result<()> {
        serde_json::to_writer_pretty(&mut target, content)?;
        target.write_all(b"\n")?;
        drop(target);
        fs::rename(&temporary, file)?;
        Ok(())
    })();
    if result.is_err() {
        let _ = fs::remove_file(temporary);
    }
    result
}

fn update_aliases(file: &Path, workspace: &Path) -> Result<()> {
    let saved = match read_json(file) {
        Ok(saved) => saved,
        Err(error)
            if error
                .downcast_ref::<io::Error>()
                .is_some_and(|err| err.kind() == io::ErrorKind::NotFound) =>
        {
            json!({"roots": []})
        }
        Err(error) => return Err(error),
    };
    let invalid = "安装路径记录无效";
    let previous = saved["roots"].as_array().ok_or(invalid)?;
    let current = workspace.to_str().ok_or(invalid)?;
    let roots = arachne_paint::install_root_aliases(cfg!(windows), previous, Some(current))
        .ok_or(invalid)?;
    write_json(file, &json!({"roots": roots}))
}

fn select_port() -> Result<u16> {
    let default = if cfg!(windows) { 18766 } else { 8766 };
    let start = env::var("ARACHNE_PORT")
        .ok()
        .filter(|value| !value.is_empty())
        .map(|value| value.parse::<u16>())
        .transpose()
        .map_err(|_| "启动端口无效")?
        .unwrap_or(default);
    if !(1024..=65505).contains(&start) {
        return Err("启动端口无效".into());
    }
    (start..start + 30)
        .find(|&port| TcpListener::bind((Ipv4Addr::LOCALHOST, port)).is_ok())
        .ok_or_else(|| "本机启动端口均被占用，请退出不使用的工作台后重试".into())
}

fn spawn_service(
    release: &Release,
    data: &Path,
    aliases: &Path,
    browser: &Path,
    kernel: &Path,
    log: File,
    port: u16,
) -> Result<Server> {
    let executable = if cfg!(windows) {
        release.resources.with_file_name("Arachne.exe")
    } else {
        release.resources.join("runtime/node/bin/node")
    };
    let mut command = Command::new(executable);
    command
        .arg(release.console.join("server.mjs"))
        .args(["--port", &port.to_string()])
        .current_dir(&release.console)
        .env("ARACHNE_DATA_DIR", data)
        .env("ARACHNE_ALLOW_EXTERNAL_DATA", "1")
        .env("ARACHNE_PATH_ALIASES", aliases)
        .env("ARACHNE_PAINT_KERNEL", kernel)
        .env("ARACHNE_PAINT_TOOLS", env::current_exe()?)
        .env("ARACHNE_BUILD_ID", &release.build_id)
        .env("ARACHNE_BROWSER", browser)
        .env("ARACHNE_SERVICE_STDIN", "1")
        .stdin(Stdio::piped())
        .stdout(Stdio::from(log.try_clone()?))
        .stderr(Stdio::from(log));
    for key in [
        "PYTHONPATH",
        "PYTHONHOME",
        "VIRTUAL_ENV",
        "ELECTRON_RUN_AS_NODE",
    ] {
        command.env_remove(key);
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command
            .env("ELECTRON_RUN_AS_NODE", "1")
            .creation_flags(0x08000000);
        let blender = release.resources.join("runtime/blender/blender.exe");
        if env::var_os("ARACHNE_BLENDER").is_none_or(|value| value.is_empty()) && blender.is_file()
        {
            command.env("ARACHNE_BLENDER", blender);
        }
    }
    Ok(Server(
        command
            .spawn()
            .map_err(|error| format!("无法启动本机服务：{error}"))?,
    ))
}

fn publish_ready(user: &Path, ready: &Ready) -> Result<()> {
    write_json(&user.join("current-server.json"), ready)?;
    let mut stdout = io::stdout().lock();
    write!(stdout, "ARACHNE_READY ")?;
    serde_json::to_writer(&mut stdout, ready)?;
    writeln!(stdout)?;
    stdout.flush()?;
    Ok(())
}

pub(crate) fn run() -> Result<()> {
    let owner = pipe_owner();
    start(&owner)
}

fn start(owner: &Receiver<()>) -> Result<()> {
    if owner_closed(owner, Duration::ZERO) {
        return Ok(());
    }
    let release = Release::locate()?;
    let user = user_root()?;
    let data = user.join("data");
    fs::create_dir_all(&data)?;

    if let Some(workbench) = running_owner(&data)? {
        if !release.matches(&workbench) {
            return Err("另一个构建正在使用工程目录，请先退出该版本".into());
        }
        publish_ready(
            &user,
            &Ready {
                url: format!("{}/paint.html", workbench.base),
                version: app_version(),
                data: &data,
                owned: false,
                pid: None,
            },
        )?;
        let _ = owner.recv();
        return Ok(());
    }

    let workspace = release.resources.join("workspace");
    let browser = release
        .resources
        .join("runtime/browser")
        .join(if cfg!(windows) {
            "chrome-headless-shell.exe"
        } else {
            "chrome-headless-shell"
        });
    let kernel = release.console.join(if cfg!(windows) {
        "arachne_paint.dll"
    } else {
        "libarachne_paint.dylib"
    });
    native_runtime::check(&kernel, [browser.as_path()])?;
    let aliases = user.join("install-roots.json");
    update_aliases(&aliases, &workspace)?;
    if owner_closed(owner, Duration::ZERO) {
        return Ok(());
    }

    let mut seed = Vec::new();
    arachne_paint::install_release_demo(&release.console, &data, &mut seed)?;
    let seed: String = serde_json::from_slice(&seed)?;
    if owner_closed(owner, Duration::ZERO) {
        return Ok(());
    }

    let port = select_port()?;
    let workbench = Workbench::new(port)?;
    let logs = user.join("logs");
    fs::create_dir_all(&logs)?;
    let log = OpenOptions::new()
        .create(true)
        .append(true)
        .open(logs.join(format!("{}.log", app_version())))?;
    let mut service = spawn_service(&release, &data, &aliases, &browser, &kernel, log, port)?;
    let deadline = Instant::now() + START_TIMEOUT;
    while !release.matches(&workbench) {
        if service.stopped()? {
            return Err("本机服务启动失败，请查看日志".into());
        }
        if owner_closed(owner, POLL) {
            return Ok(());
        }
        if Instant::now() >= deadline {
            return Err("本机服务未在预期时间内启动".into());
        }
    }
    if service.stopped()? {
        return Err("本机服务启动失败，请查看日志".into());
    }
    if owner_closed(owner, Duration::ZERO) {
        return Ok(());
    }

    publish_ready(
        &user,
        &Ready {
            url: format!("{}/paint.html?project={seed}", workbench.base),
            version: app_version(),
            data: &data,
            owned: true,
            pid: Some(service.0.id()),
        },
    )?;
    while !owner_closed(owner, POLL) {
        if service.stopped()? {
            return Err("本机服务已退出，请查看日志".into());
        }
    }
    Ok(())
}
