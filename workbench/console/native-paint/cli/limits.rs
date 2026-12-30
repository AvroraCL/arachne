//! No project data is touched. Use the same revisioned, machine-local profile as Settings.
use super::{access, local_workbench::Workbench, location, Access};
use arachne_paint::capacity;
use arachne_project_transaction::storage_value;
use clap::Args;
use serde_json::{json, Value};
use std::path::{Path, PathBuf};

#[derive(Args)]
pub struct Options {
    /// 指定一项或多项，例如 --set triangles=12000000 --set faces=3000000。0 恢复自动
    #[arg(long, value_name = "NAME=VALUE", conflicts_with = "reset")]
    set: Vec<String>,
    /// 恢复全部自动推荐值
    #[arg(long)]
    reset: bool,
    /// 确认超出推荐值可能造成卡顿、崩溃和未保存的修改丢失
    #[arg(long)]
    accept_risk: bool,
}

pub(super) fn configure(data: &Path) {
    if data.join("workbench-settings.json").is_file() {
        if let Ok(profile) = storage_value(data, "load-settings", Value::Null) {
            arachne_paint::configure_gpu(&profile["settings"]["preferences"]["studio"]);
            capacity::configure(&profile["settings"]["preferences"]["studio"]);
        }
    }
}

type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;
pub fn run(project: Option<&str>, configured: Option<PathBuf>, opts: Options) -> Result<Value> {
    let (data, _) = location(project, configured, true)?;
    let writing = opts.reset || !opts.set.is_empty();
    if !writing && !data.is_dir() {
        return Ok(capacity::report(&Value::Null, 4096));
    }
    let owner = access(&data)?;
    let service = match &owner {
        Access::Desktop(server) => Some(Workbench::from_url(&server.url)?),
        Access::Offline(_) => None,
    };
    let request = |payload: Option<Value>| -> Result<Value> {
        let reply = if let Some(app) = &service {
            app.request(
                "/api/desktop-settings",
                payload.map(serde_json::from_value).transpose()?,
            )?
        } else {
            let action = if payload.is_some() {
                "save-settings"
            } else {
                "load-settings"
            };
            storage_value(&data, action, payload.unwrap_or(Value::Null))?
        };
        if let Some(error) = reply["error"].as_str() {
            return Err(error.to_string().into());
        }
        Ok(reply)
    };
    let mut profile = request(None)?;
    let heap = profile["heapMiB"].as_u64().unwrap_or(4096) as usize;
    if !writing {
        return Ok(capacity::report(
            &profile["settings"]["preferences"]["studio"],
            heap,
        ));
    }
    if profile["settings"].is_null() {
        profile["settings"] = json!({"version":2,"preferences":{"studio":{}}});
    }
    let studio = &mut profile["settings"]["preferences"]["studio"];
    if opts.reset {
        for f in capacity::fields() {
            studio[f["id"].as_str().unwrap()] = json!(0);
        }
    }
    for arg in opts.set {
        let (name, raw) = arg.split_once('=').ok_or("需要 NAME=VALUE")?;
        let field = capacity::fields()
            .iter()
            .find(|f| f["capacity"] == name)
            .ok_or("未知容量项目，请运行 limits")?;
        let number = raw.parse::<u64>()?;
        let max = field["range"][1].as_u64().unwrap();
        if number > max {
            return Err(format!("{name} 目前允许 0 到 {max}").into());
        }
        let id = field["id"].as_str().unwrap();
        let report = capacity::report(studio, heap);
        if number > report[name]["recommended"].as_u64().unwrap()
            && studio[id] != number
            && !opts.accept_risk
        {
            return Err(format!(
                "{name} 超过本机建议值，可能卡顿、崩溃或丢失未保存的修改。确认后加 --accept-risk"
            )
            .into());
        }
        studio[id] = json!(number);
    }
    let saved = request(Some(
        json!({"settings":profile["settings"],"revision":profile["revision"]}),
    ))?;
    Ok(capacity::report(
        &saved["settings"]["preferences"]["studio"],
        heap,
    ))
}
