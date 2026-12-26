//! One protocol for interactive and unattended callers. Installation stages
//! bytes only. The desktop confirms grants separately, never via CLI flags.
use super::{access, local_workbench::Workbench, location, Access};
use clap::Subcommand;
use serde_json::{json, Value};
use std::{fs, path::PathBuf};
type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;

// Both direct AEP calls and scheduled plugin inputs can come from editors
// that write a UTF-8 byte order mark, including Windows PowerShell.
pub(super) fn parse_json(raw: &[u8]) -> Result<Value> {
    let raw = raw.strip_prefix(&[0xef, 0xbb, 0xbf]).unwrap_or(raw);
    Ok(serde_json::from_slice(raw)
        .map_err(|e| super::Error::new("usage", format!("输入 JSON 无效 {e}")))?)
}

#[derive(Subcommand)]
pub enum Plugin {
    /// 查询已安装插件和可用命令
    List,
    /// 查看命令参数、权限和版本
    Inspect {
        id: String,
    },
    /// 暂存本地 .arcplugin、HTTPS 链接或 github:作者/仓库/资源名，在设置中确认
    Install {
        source: String,
        /// 用户亲自安装时记录来源。仍须在工作台确认授权。
        #[arg(long)]
        manual: bool,
    },
    /// 启用已授权版本
    Enable {
        id: String,
    },
    Disable {
        id: String,
    },
    Remove {
        id: String,
    },
    /// 获取更新，在设置中确认
    Update {
        id: String,
    },
    Rollback {
        id: String,
    },
    /// 调用 插件ID.命令，参数为 JSON 对象
    Run {
        command: String,
        #[arg(long)]
        from: Option<PathBuf>,
        #[arg(long, conflicts_with = "preview")]
        output: Option<PathBuf>,
        #[arg(long)]
        preview: bool,
        #[arg(long)]
        if_revision: Option<u64>,
        /// 核对预览回执中的 previewToken，防止参数、插件或修改内容变化
        #[arg(long, requires = "if_revision", conflicts_with = "preview")]
        if_preview: Option<String>,
    },
}
pub fn run(project: Option<&str>, configured: Option<PathBuf>, action: Plugin) -> Result<Value> {
    let (data, id) = location(project, configured, !matches!(action, Plugin::Run { .. }))?;
    let Access::Desktop(owner) = access(&data)? else {
        return Err("插件操作需要启动本机工作台".into());
    };
    let mut destination = None;
    let req = match action {
        Plugin::List => json!({"action":"list"}),
        Plugin::Inspect { id } => json!({"action":"inspect","id":id}),
        Plugin::Install { source, manual }
            if source.starts_with("https://") || source.starts_with("github:") =>
        {
            json!({"action":"install","source":source,"manual":manual})
        }
        Plugin::Install { source, manual } => {
            if fs::metadata(&source)?.len() > 32 * 1024 * 1024 {
                return Err("插件包超过 32 MiB".into());
            }
            json!({"action":"install","package":fs::read_to_string(source)?,"manual":manual})
        }
        Plugin::Enable { id } => json!({"action":"enable","id":id}),
        Plugin::Disable { id } => json!({"action":"disable","id":id}),
        Plugin::Remove { id } => json!({"action":"remove","id":id}),
        Plugin::Update { id } => json!({"action":"update","id":id}),
        Plugin::Rollback { id } => json!({"action":"rollback","id":id}),
        Plugin::Run {
            command,
            from,
            output,
            preview,
            if_revision,
            if_preview,
        } => {
            if let Some(path) = output {
                if path.try_exists()? {
                    return Err(super::output_exists(&path).into());
                }
                destination = Some(path);
            }
            let args: Value = match from {
                Some(file) => parse_json(&fs::read(file)?)?,
                None => json!({}),
            };
            json!({"action":"run","command":command,"project":id,"args":args,"preview":preview,"revision":if_revision,"ifPreview":if_preview})
        }
    };
    let service = Workbench::from_url(&owner.url)?;
    let mut result = service.request("/api/extensions", req.as_object().unwrap().clone().into())?;
    if let Some(output) = destination {
        let id = uuid::Uuid::parse_str(
            result["artifact"]["id"]
                .as_str()
                .ok_or("插件没有生成文件，请检查预检结果")?,
        )?;
        let bytes = result["artifact"]["bytes"].as_u64().ok_or("缺少文件长度")?;
        let target = super::delivery_cli::Output {
            output,
            replace: false,
        };
        target.publish(|file| {
            service.stream_file(&format!("/api/extension-output/{id}"), |input| {
                if std::io::copy(input, file)? != bytes {
                    return Err("插件文件下载不完整".into());
                }
                Ok(())
            })
        })?;
        result["artifact"]["path"] = json!(target.output);
        result["artifact"].as_object_mut().unwrap().remove("id");
    }
    Ok(result)
}
