//! One revision-checked environment edit without moving the HDR or the timeline
//! into the agent context. Use the same validator and undo entry as the editor.
use super::{local_workbench::Workbench, project_history, registered_scene};
use clap::Args;
use serde::Serialize;
use serde_json::{json, Value};
use std::path::PathBuf;

type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;

fn finite(s: &str) -> std::result::Result<f64, &'static str> {
    s.parse::<f64>()
        .ok()
        .filter(|v| v.is_finite())
        .ok_or("参数需要有限数字")
}

#[derive(Args, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Edit {
    /// 指定预期修订。省略时仍然使用刚读到的修订提交
    #[arg(long)]
    #[serde(skip)]
    if_revision: Option<u64>,
    /// 天空照明强度
    #[arg(long, value_parser=finite)]
    environment_strength: Option<f64>,
    /// 太阳方位 0..360
    #[arg(long, value_parser=finite)]
    azimuth: Option<f64>,
    /// 太阳高度 -12..90
    #[arg(long, allow_negative_numbers = true, value_parser=finite)]
    elevation: Option<f64>,
    /// 太阳强度 0..20
    #[arg(long, value_parser=finite)]
    strength: Option<f64>,
    /// 全景旋转 0..360
    #[arg(long, value_parser=finite)]
    rotation: Option<f64>,
    /// 背景曝光 -10..10
    #[arg(long, allow_negative_numbers = true, value_parser=finite)]
    background_ev: Option<f64>,
    /// 高度雾 0..2
    #[arg(long, value_parser=finite)]
    fog: Option<f64>,
    /// 海平面。指定海洋参数会启用海洋
    #[arg(long, allow_negative_numbers = true, value_parser=finite)]
    level: Option<f64>,
    /// 浪高 0..20
    #[arg(long, value_parser=finite)]
    height: Option<f64>,
    /// 波长倍率 0.25..4
    #[arg(long, value_parser=finite)]
    swell: Option<f64>,
    /// 风速 0..50
    #[arg(long, value_parser=finite)]
    wind: Option<f64>,
    /// 风向 0..360
    #[arg(long, value_parser=finite)]
    direction: Option<f64>,
    /// 细波强度 0..2
    #[arg(long, value_parser=finite)]
    detail: Option<f64>,
    /// 海水颜色 '#RRGGBB'
    #[arg(long)]
    water_color: Option<String>,
    /// 白浪强度 0..1
    #[arg(long, value_parser=finite)]
    foam: Option<f64>,
    /// 航迹泡沫 0..1，需在工程中配置船舶航迹才可见
    #[arg(long, value_parser=finite)]
    wake_foam: Option<f64>,
}

impl Edit {
    fn patch(&self) -> Result<Value> {
        let mut patch = json!({});
        let fields = serde_json::to_value(self)?;
        for (name, value) in fields.as_object().unwrap() {
            if value.is_null() {
                continue;
            }
            let group = match name.as_str() {
                "environmentStrength" => &mut patch,
                "strength" | "azimuth" | "elevation" | "fog" | "rotation" | "backgroundEv" => {
                    &mut patch["world"]
                }
                _ => &mut patch["world"]["ocean"],
            };
            group[name] = value.clone();
        }
        if patch == json!({}) {
            return Err("请指定环境参数，例如 environment edit --fog 0.1 --swell 1.4".into());
        }
        Ok(patch)
    }
}

fn matches(actual: &Value, requested: &Value) -> bool {
    if let Some(fields) = requested.as_object() {
        return fields
            .iter()
            .all(|(name, value)| matches(&actual[name], value));
    }
    match (actual.as_f64(), requested.as_f64()) {
        (Some(a), Some(b)) => (a - b).abs() <= 1e-9,
        _ => actual == requested,
    }
}

fn read(service: &Workbench, id: &str) -> Result<(u64, Value)> {
    let summary = service.request(
        &format!("/api/projects/{id}/paint/scene-summary?section=environment"),
        None,
    )?;
    if summary["project"] != id || !summary["lighting"].is_object() {
        return Err("无法核对工程环境".into());
    }
    Ok((
        summary["revision"].as_u64().ok_or("缺少工程修订")?,
        summary["lighting"].clone(),
    ))
}

pub fn run(project: Option<&str>, configured: Option<PathBuf>, args: Edit) -> Result<Value> {
    let patch = args.patch()?;
    let (service, id, _) = registered_scene::desktop_workbench(project, configured)?;
    let (revision, before) = read(&service, &id)?;
    if args.if_revision.is_some_and(|v| revision != v) {
        return Err(project_history::conflict(revision).into());
    }
    if matches(&before, &patch) {
        return Ok(json!({"revision":revision,"verified":true,"changed":false}));
    }
    let body = json!({"revision":revision,"operations":[{"op":"environmentPatch","patch":patch}]});
    let result = service.post(
        &format!("/api/projects/{id}/paint/commands?receipt=1"),
        body.as_object().unwrap().clone(),
    )?;
    let saved = result["revision"]
        .as_u64()
        .ok_or("已提交但未收到修订号，请核对工程，勿直接重试")?;
    let (version, after) =
        read(&service, &id).map_err(|e| format!("已提交修订 {saved}，环境复核失败。{e}"))?;
    if version != saved || !matches(&after, &patch) || before["hdrWidth"] != after["hdrWidth"] {
        return Err(format!("已提交修订 {saved}，环境或工程修订已变化，请核对工程后再操作").into());
    }
    Ok(json!({"revision":saved,"verified":true,"changed":true}))
}

#[cfg(test)]
mod tests {
    use super::*;
    use clap::Parser;
    #[derive(Parser)]
    struct Command {
        #[command(flatten)]
        args: Edit,
    }
    #[test]
    fn small_patch_preserves_nested_fields() {
        let args = Command::parse_from([
            "env",
            "--strength",
            "4",
            "--environment-strength",
            "0.5",
            "--level",
            "-2",
            "--water-color",
            "#082944",
            "--foam",
            "0",
            "--if-revision",
            "2",
        ])
        .args;
        let patch = args.patch().unwrap();
        assert_eq!(
            patch,
            json!({"environmentStrength":0.5,"world":{"strength":4.0,"ocean":{"level":-2.0,"waterColor":"#082944","foam":0.0}}})
        );
        let mut actual = patch.clone();
        actual["world"]["ocean"]["wake"] = json!({"anchor":0});
        assert!(matches(&actual, &patch));
        actual["world"]["ocean"]["level"] = json!(-1);
        assert!(!matches(&actual, &patch));
        assert!(Command::parse_from(["env"]).args.patch().is_err());
        assert!(Command::try_parse_from(["env", "--fog", "NaN", "--swell", "1"]).is_err());
    }
}
