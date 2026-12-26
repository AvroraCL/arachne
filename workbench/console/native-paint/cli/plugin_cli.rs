//! JSON only. The workbench owns execution; short offline calls take the
//! same profile lock and use the same JS catalog and persistence code.
use super::plugin::{self as aep, Plugin as Aep};
use super::{access, local_workbench::Workbench, location, registered_scene, Access};
use base64::{engine::general_purpose::STANDARD, Engine};
use clap::{Args, Subcommand};
use serde_json::{json, Value};
use std::{
    env, fs,
    io::{self, Read},
    path::{Path, PathBuf},
    process::ExitCode,
    time::{Duration, Instant},
};

type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;

#[derive(Args)]
pub struct Change {
    id: String,
    /// ZIP 与 Blender 需要 list 或 describe 返回的完整 SHA-256
    #[arg(long)]
    if_hash: Option<String>,
}

#[derive(Args)]
pub struct Reference {
    #[arg(required_unless_present = "key", conflicts_with = "key")]
    job_id: Option<String>,
    /// 首次调用丢失回执时，用原执行键查询
    #[arg(long)]
    key: Option<String>,
}

#[derive(Subcommand)]
pub enum Plugin {
    /// 根据清单打包 .zip 或 .arcplugin，无需安装或执行
    Pack {
        directory: PathBuf,
        #[arg(long)]
        output: PathBuf,
    },
    /// 静态检查 ZIP 或 .arcplugin 的结构、权限和参数定义
    Validate { zip: PathBuf },
    /// 插件目录。--available 含本机与按需安装的 Blender 模块，查询不下载
    List {
        #[arg(long)]
        available: bool,
        /// 在 ID、插件名称、分类、简介和命令中搜索
        #[arg(long)]
        query: Option<String>,
    },
    /// 插件或命令的权限、参数约束、执行条件和回执格式
    Describe {
        id: String,
        /// 只列 Blender 操作符及支持状态，省略详细参数
        #[arg(long, conflicts_with = "operator")]
        operators: bool,
        /// 仅查看一个 Blender 操作符的完整参数
        #[arg(long)]
        operator: Option<String>,
    },
    /// 插件协议结构
    Schema,
    /// 持久能力列表，含启用状态、安装来源、参数定义和命令回执
    Capabilities,
    /// 读取 --project 对应的工程修订号、材质槽和小型静态模型的几何摘要
    Context,
    /// 查看原版 AEP 清单
    Inspect { id: String },
    /// 暂存 AEP 更新，在工作台确认
    Update { id: String },
    /// 回到 AEP 的上一已批准版本
    Rollback { id: String },
    /// 在工作台请求卸载 AEP
    Remove { id: String },
    /// 只读入口源码，分页单位为 UTF-8 字节
    Source {
        id: String,
        #[arg(long)]
        if_hash: Option<String>,
        #[arg(long, default_value_t = 0)]
        offset: u64,
        #[arg(long, default_value_t = 16384)]
        limit: u32,
    },
    /// 查看启动时的新增和升级记录。用 --ack 批次号确认
    News {
        #[arg(long)]
        ack: Option<String>,
    },
    /// 等待新插件通知。每个 Agent 可设置独立 ARACHNE_AGENT_ID
    Watch {
        #[arg(long, default_value_t = 60, value_parser = clap::value_parser!(u64).range(1..=86400))]
        timeout: u64,
    },
    /// 安装 ZIP、登记 Blender 模块或暂存 AEP 包和地址
    Install {
        /// 本次由用户亲自安装。默认以 Agent 渠道登记
        #[arg(long)]
        manual: bool,
        #[arg(value_name="SOURCE",required_unless_present = "blender", conflicts_with_all = ["blender","if_hash"])]
        zip: Option<PathBuf>,
        #[arg(long, requires = "if_hash")]
        blender: Option<String>,
        #[arg(long, requires = "blender")]
        if_hash: Option<String>,
        /// 仅在用户同意后指定，按需从 Blender 官方站下载固定版本的运行组件
        #[arg(long, requires = "blender", conflicts_with = "manual")]
        approve_download: bool,
    },
    /// 仅启用已核对摘要的插件
    Enable(Change),
    /// 停用插件并取消未发布的任务
    Disable(Change),
    /// 移除工作台登记，不删除模型、成果或 Blender 文件
    Uninstall(Change),
    /// 创建只读计划。--input - 读取标准输入，--expected 为相对路径到 SHA-256 的映射
    Plan {
        command: String,
        #[arg(long)]
        input: PathBuf,
        #[arg(long)]
        expected: Option<PathBuf>,
    },
    /// 提交计划，或调用原生 AEP 命令 ID.COMMAND
    Run {
        #[arg(required_unless_present = "plan", conflicts_with = "plan")]
        command: Option<String>,
        /// 用计划输入执行命令，需 --key；AEP 计划只生成预览
        #[arg(long, requires_all = ["command","key"], conflicts_with_all = ["from","preview","if_revision"])]
        input: Option<PathBuf>,
        #[arg(long, requires = "command")]
        from: Option<PathBuf>,
        /// 将 AEP 输出保存至新文件，不覆盖已有文件
        #[arg(long, requires="command", conflicts_with_all=["preview","input","key","plan"])]
        output: Option<PathBuf>,
        #[arg(long, requires = "command")]
        preview: bool,
        #[arg(long, requires = "command")]
        if_revision: Option<u64>,
        /// 核对预览回执中的 previewToken，防止参数、插件或修改内容变化
        #[arg(long, requires = "if_revision", conflicts_with = "preview")]
        if_preview: Option<String>,
        #[arg(long, required_unless_present = "command", requires = "key",
            conflicts_with_all = ["from", "preview", "if_revision"])]
        plan: Option<String>,
        #[arg(long)]
        key: Option<String>,
        #[arg(long, requires = "key")]
        wait: bool,
        /// 秒数，超时不会取消后台任务
        #[arg(long, default_value_t = 1800, value_parser = clap::value_parser!(u64).range(1..=86400))]
        timeout: u64,
    },
    /// 前台运行本地工作台服务，无需打开浏览器。Ctrl+C 关闭
    Serve {
        #[arg(long, default_value_t = 8766, value_parser = clap::value_parser!(u16).range(1024..))]
        port: u16,
    },
}

#[derive(Subcommand)]
pub enum Job {
    /// 查询执行进度和结果
    Status(Reference),
    /// 取消尚未发布的任务
    Cancel(Reference),
    /// 回读并逐个核对已发布文件
    Verify(Reference),
    /// 按时间列出近期插件任务，可按 --project 筛选
    List {
        #[arg(long, default_value_t = 50)]
        limit: u16,
    },
    /// 将经确认的 Blender GLB 写回原工程。单步可撤销
    Apply {
        job_id: String,
        #[arg(long)]
        if_revision: u64,
        /// 已预览产物的完整 SHA-256
        #[arg(long)]
        confirm: String,
        #[arg(long)]
        key: String,
    },
}

fn bounded(path: &Path) -> Result<Vec<u8>> {
    const MAX: u64 = 1024 * 1024;
    let mut bytes = Vec::new();
    if path == Path::new("-") {
        io::stdin().take(MAX + 1).read_to_end(&mut bytes)?;
    } else {
        fs::File::open(path)?
            .take(MAX + 1)
            .read_to_end(&mut bytes)?;
    }
    if bytes.len() as u64 > MAX {
        return Err(super::Error::new("usage", "输入上限 1 MiB").into());
    }
    Ok(bytes)
}
fn parse(path: &Path) -> Result<Value> {
    aep::parse_json(&bounded(path)?)
}
fn profile(project: Option<&str>, data: Option<PathBuf>) -> Result<(PathBuf, String)> {
    let (dir, id) = location(project, data, true)?;
    fs::create_dir_all(&dir)?;
    Ok((dir.canonicalize()?, id))
}

// Plugin runtimes reject Windows device names. Localize this conversion to
// their child processes so project registration keeps the canonical root.
fn plugin_process(data: &Path, script: &'static str) -> Result<std::process::Command> {
    #[cfg(windows)]
    let data = data
        .to_str()
        .and_then(|s| s.strip_prefix(r"\\?\"))
        .filter(|s| s.as_bytes().get(1) == Some(&b':'))
        .map(Path::new)
        .unwrap_or(data);
    registered_scene::console_command(data, script)
}

fn request(dir: &Path, mut body: Value) -> Result<Value> {
    if let Ok(client) = env::var("ARACHNE_AGENT_ID") {
        body["client"] = json!(client);
    }
    body.as_object_mut().unwrap().retain(|_, v| !v.is_null());
    match access(dir)? {
        Access::Desktop(lock) => {
            let service = Workbench::from_url(&lock.url)?;
            match service.post("/api/plugins/agent", body.as_object().unwrap().clone()) {
                Ok(result) => Ok(result),
                Err(err) => match serde_json::from_str::<Value>(&err.to_string()) {
                    Ok(v) if v["passed"] == false => Ok(v),
                    _ => Err(err),
                },
            }
        }
        Access::Offline(_guard) => {
            let cmd = plugin_process(dir, "cli-plugin-offline.mjs")?;
            registered_scene::piped(cmd, &body)
        }
    }
}

// Keep AEP approvals, revision checks and rollback in its original endpoint.
// A structured plan cannot supply direct AEP switches or execute arbitrary code.
fn aep_id(id: &str) -> String {
    id.strip_prefix("aep.").unwrap_or(id).to_owned()
}
fn aep_package(path: &Path) -> bool {
    if !path.is_file() {
        return false;
    }
    let mut prefix = [0; 64];
    let Ok(n) = fs::File::open(path).and_then(|mut f| f.read(&mut prefix)) else {
        return false;
    };
    prefix[..n].iter().find(|b| !b.is_ascii_whitespace()) == Some(&b'{')
}
fn aep_action(op: &Plugin) -> Option<Aep> {
    match op {
        Plugin::Inspect { id } => Some(Aep::Inspect { id: aep_id(id) }),
        Plugin::Update { id } => Some(Aep::Update { id: aep_id(id) }),
        Plugin::Rollback { id } => Some(Aep::Rollback { id: aep_id(id) }),
        Plugin::Remove { id } => Some(Aep::Remove { id: aep_id(id) }),
        Plugin::Enable(c) if c.if_hash.is_none() => Some(Aep::Enable { id: aep_id(&c.id) }),
        Plugin::Disable(c) if c.if_hash.is_none() => Some(Aep::Disable { id: aep_id(&c.id) }),
        Plugin::Install {
            zip: Some(path),
            manual,
            ..
        } => {
            let source = path.to_str()?;
            (source.starts_with("https://") || source.starts_with("github:") || aep_package(path))
                .then(|| Aep::Install {
                    source: source.to_owned(),
                    manual: *manual,
                })
        }
        Plugin::Run {
            command: Some(command),
            input: None,
            key: None,
            output,
            from,
            preview,
            if_revision,
            if_preview,
            ..
        } => Some(Aep::Run {
            // A native plugin may itself be named "aep". Strip the namespace
            // only when both a plugin ID and a command follow it.
            command: command
                .strip_prefix("aep.")
                .filter(|rest| rest.contains('.'))
                .unwrap_or(command)
                .to_owned(),
            from: from.clone(),
            output: output.clone(),
            preview: *preview,
            if_revision: *if_revision,
            if_preview: if_preview.clone(),
        }),
        _ => None,
    }
}

pub fn plugin(project: Option<&str>, configured: Option<PathBuf>, op: Plugin) -> Result<Value> {
    if let Plugin::Run {
        command: Some(_),
        input: None,
        key: Some(_),
        ..
    } = &op
    {
        return Err(super::Error::new("usage", "--key 需要 --input 或 --plan").into());
    }
    // Reuse the scheduler, including its hash checks and idempotency key.
    if let Plugin::Run {
        command: Some(command),
        input: Some(input),
        key,
        wait,
        timeout,
        ..
    } = op
    {
        let plan = plugin(
            project,
            configured.clone(),
            Plugin::Plan {
                command,
                input,
                expected: None,
            },
        )?;
        if plan["passed"] == false {
            return Ok(plan);
        }
        let id = plan["plan_id"].as_str().ok_or("未返回插件计划编号")?;
        return plugin(
            project,
            configured,
            Plugin::Run {
                command: None,
                input: None,
                from: None,
                output: None,
                preview: false,
                if_revision: None,
                if_preview: None,
                plan: Some(id.to_owned()),
                key,
                wait,
                timeout,
            },
        );
    }
    if let Some(action) = aep_action(&op) {
        return aep::run(project, configured, action);
    }
    let (dir, project) = profile(project, configured)?;
    let mut wait = None;
    let payload = match op {
        Plugin::Pack { directory, output } => {
            let cmd = plugin_process(&dir, "cli-plugin-package.mjs")?;
            return registered_scene::piped(
                cmd,
                &json!({"action":"pack","source":std::path::absolute(directory)?,
                "output":std::path::absolute(output)?}),
            );
        }
        Plugin::Validate { zip } => {
            let cmd = plugin_process(&dir, "cli-plugin-package.mjs")?;
            return registered_scene::piped(
                cmd,
                &json!({"action":"validate","source":std::path::absolute(zip)?}),
            );
        }
        Plugin::List { available, query } => {
            json!({"action":"list","available":available,"query":query})
        }
        Plugin::Describe {
            id,
            operators,
            operator,
        } => {
            json!({"action":"describe","id":id,"operators":operators.then_some(true),"operator":operator})
        }
        Plugin::Schema => json!({"action":"schema"}),
        Plugin::Capabilities => json!({"action":"capabilities"}),
        Plugin::Context => json!({"action":"context","project":project}),
        Plugin::Source {
            id,
            if_hash,
            offset,
            limit,
        } => json!({"action":"source","id":id,"hash":if_hash,"offset":offset,"limit":limit}),
        Plugin::News { ack } => json!({"action":"news","ack":ack}),
        Plugin::Watch { timeout } => {
            let start = Instant::now();
            loop {
                let v = request(&dir, json!({"action":"news"}))?;
                if v["passed"] == false
                    || v.get("plugin_updates").is_some()
                    || start.elapsed().as_secs() >= timeout
                {
                    return Ok(v);
                }
                std::thread::sleep(Duration::from_millis(1000));
            }
        }
        Plugin::Install {
            zip: Some(path),
            manual,
            ..
        } => json!({"action":"install","manual":manual,"zip":STANDARD.encode(bounded(&path)?)}),
        Plugin::Install {
            blender,
            if_hash,
            manual,
            approve_download,
            ..
        } => {
            json!({"action":"install","manual":manual,"id":blender,"hash":if_hash,"approve_download":approve_download.then_some(true)})
        }
        Plugin::Enable(c) => json!({"action":"enable","id":c.id,"hash":c.if_hash}),
        Plugin::Disable(c) => json!({"action":"disable","id":c.id,"hash":c.if_hash}),
        Plugin::Uninstall(c) => {
            let hash = c
                .if_hash
                .ok_or_else(|| super::Error::new("usage", "卸载需要 --if-hash"))?;
            json!({"action":"uninstall","id":c.id,"hash":hash})
        }
        Plugin::Inspect { .. }
        | Plugin::Update { .. }
        | Plugin::Rollback { .. }
        | Plugin::Remove { .. } => unreachable!(),
        Plugin::Plan {
            command,
            input,
            expected,
        } => {
            let mut value = parse(&input)?;
            if !value.is_object() {
                return Err(super::Error::new("usage", "input 必须是 JSON 对象").into());
            }
            if !project.is_empty() {
                if value.get("project").is_some() && value["project"] != project {
                    return Err(super::Error::new("usage", "--project 与输入工程不一致").into());
                }
                value["project"] = json!(project);
            }
            let expected = expected.as_deref().map(parse).transpose()?;
            if let Some(ref baseline) = expected {
                if !baseline.as_object().is_some_and(|obj| !obj.is_empty()) {
                    return Err(
                        super::Error::new("usage", "--expected 必须是非空的文件摘要映射").into(),
                    );
                }
            }
            json!({"action":"plan","command":command,"input":value,"expected":expected})
        }
        Plugin::Run {
            plan,
            key,
            wait: poll,
            timeout,
            ..
        } => {
            if poll {
                wait = Some(timeout);
            }
            json!({"action":"run","plan_id":plan,"key":key})
        }
        Plugin::Serve { port } => {
            let mut server = plugin_process(&dir, "server.mjs")?;
            // Use the same installed build identity as the desktop supervisor
            // and CLI. Keep the workbench's revision and identity checks intact.
            if let Some(id) = super::workspace_build_id(&super::workspace()?)? {
                server.env("ARACHNE_BUILD_ID", id);
            } else {
                server.env_remove("ARACHNE_BUILD_ID");
            }
            let status = server.arg("--port").arg(port.to_string()).status()?;
            return Ok(json!({"passed":status.success(),"exit":status.code()}));
        }
    };
    let mut value = request(&dir, payload)?;
    if let Some(seconds) = wait {
        let start = Instant::now();
        while value["terminal"] == false {
            if value["online"] == false {
                value["recovery_required"] = json!(true);
                break;
            }
            if start.elapsed().as_secs() >= seconds {
                value["wait_timed_out"] = json!(true);
                break;
            }
            std::thread::sleep(Duration::from_millis(250));
            value = request(&dir, json!({"action":"status","job_id":value["job_id"]}))?;
        }
    }
    Ok(value)
}

pub fn job(project: Option<&str>, configured: Option<PathBuf>, op: Job) -> Result<Value> {
    let (dir, id) = profile(project, configured)?;
    let reference =
        |action: &str, r: Reference| json!({"action":action,"key":r.key,"job_id":r.job_id});
    let payload = match op {
        Job::Status(r) => reference("status", r),
        Job::Cancel(r) => reference("cancel", r),
        Job::Verify(r) => reference("verify", r),
        Job::List { limit } => {
            json!({"action":"jobs","project":(!id.is_empty()).then_some(id),"limit":limit})
        }
        Job::Apply {
            job_id,
            if_revision,
            confirm,
            key,
        } => {
            json!({"action":"apply","project":id,"job_id":job_id,"if_revision":if_revision,"confirm":confirm,"key":key})
        }
    };
    request(&dir, payload)
}

pub fn exit_status(v: &Value) -> std::process::ExitCode {
    let code = match v["error"]["code"].as_str().unwrap_or_default() {
        "usage" | "invalid_input" | "unknown_operator" | "unknown_command" => 2,
        "not_found" | "project_missing" => 3,
        "revision_mismatch" | "conflict" | "key_conflict" | "plugin_changed" | "plan_expired"
        | "plan_changed" | "busy" | "orphaned_job" => 4,
        "permission_denied"
        | "plugin_disabled"
        | "ui_only"
        | "unsupported_operator"
        | "download_approval_required" => 5,
        "cancelled" => 7,
        _ if v["status"] == "verification_failed" => 6,
        _ => 1,
    };
    ExitCode::from(code)
}
