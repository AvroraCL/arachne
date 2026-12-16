//! The live workbench owns control resolution, history and the v1 interpreter.
//! Keep failures structured so callers can inspect the checkpoint and step.
use super::registered_scene;
use serde_json::{json, Value};
use std::{fs, path::PathBuf};

#[path = "../../../../manual/src/teaching.rs"]
mod teaching;

#[derive(clap::Subcommand)]
pub enum Ui {
    /// 三维视口批量选择、显隐、独显和聚焦，同 arachne viewport
    Viewport(super::viewport_cli::Viewport),
    /// 离线读取 AI 教学手册和示例脚本，无需打开工程
    Guide {
        #[arg(long, default_value = "zh", value_parser = ["zh", "en"])]
        lang: String,
    },
    /// 获取本机 AI 工作台的一次性链接，在专用标签页中打开
    Connect,
    /// 查询连接与取消进度，即使协作页无响应也可用
    Status,
    /// 关闭协作通道并作废未使用的链接
    Disconnect,
    /// 列出当前已连接的语义控件，可按前缀筛选
    Query {
        #[arg(long, default_value = "")]
        prefix: String,
    },
    /// 运行 JSON 脚本，默认快速模式。加 --teach 显示教学过程
    Run {
        #[arg(long)]
        from: PathBuf,
        #[arg(long)]
        teach: bool,
        #[arg(long, default_value_t = 1.)]
        speed: f64,
        #[arg(long)]
        if_revision: Option<u64>,
    },
    /// 录制本工程的控件操作
    Record,
    /// 停止录制并输出可回放的 JSON
    Stop {
        #[arg(long)]
        output: Option<PathBuf>,
    },
    /// 从上次失败的安全步骤继续
    Resume,
    /// 请求停止正在进行的回放
    Cancel,
}

pub fn run(
    project: Option<&str>,
    configured: Option<PathBuf>,
    args: Ui,
) -> Result<Value, Box<dyn std::error::Error>> {
    if let Ui::Guide { lang } = &args {
        return Ok(teaching::guide(lang)?);
    }
    let (workbench, id, _) = registered_scene::desktop_workbench(project, configured)?;
    let mut save = None;
    let message = match args {
        Ui::Viewport(view) => view.request(&id)?,
        Ui::Guide { .. } => unreachable!(),
        Ui::Connect => {
            registered_scene::desktop_revision(&workbench, &id)?;
            let reply =
                workbench.post(&format!("/api/projects/{id}/ui/invite"), Default::default())?;
            let key = reply["ticket"].as_str().ok_or("未取得协作链接")?;
            let url = format!("{}/paint.html?project={id}#agent={key}", workbench.base);
            return Ok(
                json!({"passed":true,"project":id,"url":url,"expiresInMs":reply["expiresInMs"]}),
            );
        }
        Ui::Status => return workbench.post(&format!("/api/projects/{id}/ui/status"), Default::default()),
        Ui::Disconnect => {
            return Ok(workbench.post(
                &format!("/api/projects/{id}/ui/disconnect"),
                Default::default(),
            )?)
        }
        Ui::Query { prefix } => json!({"action":"query","prefix":prefix}),
        Ui::Record => json!({"action":"record"}),
        Ui::Stop { output } => {
            save = output;
            json!({"action":"stop"})
        }
        Ui::Resume => json!({"action":"resume"}),
        Ui::Cancel => json!({"action":"cancel"}),
        Ui::Run {
            from,
            teach,
            speed,
            if_revision,
        } => {
            if !(0.1..=8.).contains(&speed) || fs::metadata(&from)?.len() > 1_000_000 {
                return Err("速度需在 0.1–8 之间，脚本上限 1 MB".into());
            }
            let script: Value = serde_json::from_slice(&fs::read(from)?)?;
            json!({"action":"run","script":script,"teach":teach,"speed":speed,"revision":if_revision})
        }
    };
    let result = workbench.post(
        &format!("/api/projects/{id}/ui/run"),
        message.as_object().unwrap().clone(),
    )?;
    if let Some(path) = save.filter(|_| result["passed"] == true) {
        let script = &result["script"];
        // Keep the saved recording within the same limit as `ui run`.
        // Indentation alone can triple the size of pressure sample arrays.
        let mut bytes = serde_json::to_vec_pretty(script)?;
        if bytes.len() > 1_000_000 {
            bytes = serde_json::to_vec(script)?;
        }
        fs::write(&path, bytes)?;
        return Ok(
            json!({"passed":true,"file":path,"steps":script["steps"].as_array().map(Vec::len),"warnings":result["warnings"]}),
        );
    }
    Ok(result)
}
