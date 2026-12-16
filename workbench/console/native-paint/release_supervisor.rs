//! Launch or reuse the installed workbench, with desktop ownership via stdin EOF.

use crate::{
    local_workbench::{
        host_node, read_json, update_action, user_root, write_json, Release, Workbench,
    },
    native_runtime,
    owned_worker::{owner_closed, pipe_owner},
    service_lock::active_owner,
};
use serde::Serialize;
use serde_json::json;
use std::{
    env,
    error::Error,
    fs::{self, File, OpenOptions},
    io::{self, Write},
    net::{Ipv4Addr, TcpListener},
    path::Path,
    process::{Child, Command, Stdio},
    sync::mpsc::Receiver,
    thread,
    time::{Duration, Instant},
};

type Result<T> = std::result::Result<T, Box<dyn Error>>;

const POLL: Duration = Duration::from_millis(100);
const START_TIMEOUT: Duration = Duration::from_secs(30);
const STOP_TIMEOUT: Duration = Duration::from_secs(10);

#[derive(Serialize)]
struct Ready<'a> {
    url: String,
    version: &'a str,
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
    let mut command = Command::new(host_node(&release.resources));
    command
        .arg("server.mjs")
        .args(["--port", &port.to_string()])
        .current_dir(&release.console)
        .env("ARACHNE_DATA_DIR", data)
        .env("ARACHNE_ALLOW_EXTERNAL_DATA", "1")
        .env("ARACHNE_PATH_ALIASES", aliases)
        .env("ARACHNE_PAINT_KERNEL", kernel)
        .env(
            "ARACHNE_PAINT_TOOLS",
            release
                .console
                .join("arachne-paint-tools")
                .with_extension(env::consts::EXE_EXTENSION),
        )
        .env("ARACHNE_HOST_RESOURCES", &release.resources)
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
    let base = Release::locate()?;
    let user = user_root()?;
    let data = user.join("data");
    fs::create_dir_all(&data)?;

    if let Some(existing) = active_owner(&data)? {
        let release = update_action(&base.resources, "current")?.unwrap_or(base);
        let workbench = Workbench::from_url(&existing.url)?;
        if !release.matches(&workbench) {
            return Err("另一个构建正在使用工程目录，请先退出该版本".into());
        }
        publish_ready(
            &user,
            &Ready {
                url: format!("{}/paint.html", workbench.base),
                version: &release.version,
                data: &data,
                owned: false,
                pid: None,
            },
        )?;
        let _ = owner.recv();
        return Ok(());
    }

    // Serialize selection until the new service owns the data lock and answers health.
    let lock = arachne_paint::open_process_lock(&user.join("launch.lock"))?;
    lock.try_lock().map_err(|_| "另一个工作台正在启动")?;
    if active_owner(&data)?.is_some() {
        return Err("已有工作台正在启动".into());
    }
    let selected = update_action(&base.resources, "select").unwrap_or_else(|err| {
        eprintln!("{err}");
        None
    });
    let mut started = false;
    if let Some(ref release) = selected {
        match launch(release, &user, &data, owner, &lock, &mut started) {
            Ok(()) => return Ok(()),
            Err(e) if started => return Err(e),
            Err(e) => eprintln!("候选版本启动失败：{e}"),
        }
        if let Some(restored) = update_action(&base.resources, "reject")? {
            return launch(&restored, &user, &data, owner, &lock, &mut started);
        }
    }
    launch(&base, &user, &data, owner, &lock, &mut started)
}

fn launch(
    release: &Release,
    user: &Path,
    data: &Path,
    owner: &Receiver<()>,
    lock: &File,
    started: &mut bool,
) -> Result<()> {
    let workspace = release
        .console
        .ancestors()
        .nth(2)
        .ok_or("无效的工作台路径")?;
    let browser = release
        .resources
        .join("runtime/browser")
        .join(if cfg!(windows) {
            "chrome-headless-shell.exe"
        } else {
            "chrome-headless-shell"
        });
    let kernel = release.console.join(format!(
        "{}arachne_paint{}",
        env::consts::DLL_PREFIX,
        env::consts::DLL_SUFFIX
    ));
    if release.console == release.resources.join("workspace/workbench/console") {
        native_runtime::check(&kernel, [browser.as_path()])?;
    } else {
        let mut tool = Command::new(
            release
                .console
                .join("arachne-paint-tools")
                .with_extension(env::consts::EXE_EXTENSION),
        );
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            tool.creation_flags(0x08000000);
        }
        if !tool
            .arg("check-runtime")
            .arg(&kernel)
            .arg(&browser)
            .output()?
            .status
            .success()
        {
            return Err("更新包绘制库与工具不匹配".into());
        }
    }
    let aliases = user.join("install-roots.json");
    update_aliases(&aliases, workspace)?;
    if owner_closed(owner, Duration::ZERO) {
        return Ok(());
    }

    let mut seed = Vec::new();
    arachne_paint::install_release_demo(&release.console, data, &mut seed)?;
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
        .open(logs.join(format!("{}.log", release.version)))?;
    let mut service = spawn_service(release, data, &aliases, &browser, &kernel, log, port)?;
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

    if release.console != release.resources.join("workspace/workbench/console") {
        update_action(&release.resources, "confirm")?;
    }
    *started = true;
    lock.unlock()?;
    publish_ready(
        user,
        &Ready {
            url: format!("{}/paint.html?project={seed}", workbench.base),
            version: &release.version,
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
