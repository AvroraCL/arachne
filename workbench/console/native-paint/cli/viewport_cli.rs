//! Commands run against the opted-in UI session; never mutate a project file.
use clap::{Args, ValueEnum};
use serde_json::{json, Value};
use std::{fs, path::PathBuf};

#[derive(Clone, Copy, Debug, ValueEnum)]
enum Action {
    /// 列出视口以及当前选择和可见数量
    Status,
    /// 查询物体 ID、名称、材质、父级、可见性和可选状态
    List,
    /// 替换选择
    Select,
    /// 追加选择
    Add,
    /// 从选择中移除
    Remove,
    /// 切换选中状态
    Toggle,
    /// 选中当前可见且可选的物体
    All,
    /// 清空选择
    Clear,
    /// 在可见且可选的物体中反选
    Invert,
    /// 隐藏指定物体，默认使用当前选择
    Hide,
    /// 显示指定物体及其父级，同时退出局部视图
    Show,
    /// 隐藏未选物体，保留父级
    HideUnselected,
    /// 退出局部视图并重置临时显隐
    ShowAll,
    /// 局部独显指定物体或当前选择，自动聚焦
    Isolate,
    /// 退出局部视图，恢复进入前的视角，保留原先隐藏的物体
    ExitLocal,
    /// 聚焦指定物体或当前选择
    Frame,
}

#[derive(Args)]
#[command(
    after_help = "先执行 ui connect 并在目标工作台打开一次性链接。操作只影响当前会话。\n示例  viewport isolate --ids 0,4,8 --if-revision 2 --project ID"
)]
pub struct Viewport {
    #[arg(value_enum)]
    action: Action,
    /// 多视口时用 status 返回的区域 ID
    #[arg(long)]
    area: Option<String>,
    /// 物体节点 ID，逗号分隔，可重复。ID 来自 viewport list
    #[arg(long, value_delimiter = ',', allow_negative_numbers = true)]
    ids: Vec<i32>,
    /// 精确物体名，可重复，与 --ids 合并
    #[arg(long)]
    name: Vec<String>,
    /// JSON 文件，传入 ID 或名称数组，或复用同工程同模型的视口选择回执
    #[arg(long)]
    from: Option<PathBuf>,
    /// 按名称片段筛选，忽略大小写
    #[arg(long)]
    r#match: Option<String>,
    /// 按实际材质槽名称精确筛选
    #[arg(long)]
    material: Option<String>,
    /// 按合集名称或 ID 筛选，包含子合集
    #[arg(long)]
    collection: Option<String>,
    /// 只在当前选择中筛选
    #[arg(long)]
    selected: bool,
    /// 只在当前可见物体中筛选
    #[arg(long)]
    visible: bool,
    /// 预检并返回匹配的 ID，不操作视口
    #[arg(long)]
    dry_run: bool,
    /// 要求工作台修订与指定值一致
    #[arg(long)]
    if_revision: Option<u64>,
    /// 要求模型指纹与 status 回执一致
    #[arg(long)]
    if_model: Option<String>,
    /// list 的起始位置
    #[arg(long)]
    offset: Option<usize>,
    /// list 每页数量，默认 200，最多 500
    #[arg(long)]
    limit: Option<usize>,
}

impl Viewport {
    pub fn request(mut self, project: &str) -> Result<Value, Box<dyn std::error::Error>> {
        if let Some(path) = self.from {
            if fs::metadata(&path)?.len() > 1_000_000 {
                return Err("物体清单上限为 1 MB".into());
            }
            let bytes = fs::read(path)?;
            let mut input: Value =
                serde_json::from_slice(bytes.strip_prefix(b"\xef\xbb\xbf").unwrap_or(&bytes))?;
            if input.is_object() {
                if input["project"] != project || input["passed"] != true || input["dryRun"] == true
                {
                    return Err("需要同一工程的成功选择回执，不接受预检结果".into());
                }
                let model = input["model"].as_str().ok_or("选择回执缺少模型指纹")?;
                if self.if_model.as_deref().is_some_and(|v| v != model) {
                    return Err("选择回执与指定的模型指纹不符".into());
                }
                self.if_model = Some(model.to_owned());
                input = input["selection"].take();
            }
            let entries = input
                .as_array_mut()
                .ok_or("需要物体数组或含 selection 的视口回执")?;
            if entries.is_empty() {
                return Err("物体清单不能为空".into());
            }
            for entry in entries.drain(..) {
                match entry {
                    Value::String(name) => self.name.push(name),
                    value => self.ids.push(
                        value
                            .as_i64()
                            .and_then(|i| i.try_into().ok())
                            .ok_or("清单只接受整数 ID 或物体名称")?,
                    ),
                }
            }
        }
        let mut value = json!({
            "action": self.action.to_possible_value().unwrap().get_name(),
            "area": self.area, "ids": self.ids, "names": self.name, "match": self.r#match,
            "material": self.material, "collection": self.collection, "selected": self.selected, "visible": self.visible,
            "dryRun": self.dry_run, "revision": self.if_revision, "model": self.if_model,
            "offset": self.offset, "limit": self.limit
        });
        value
            .as_object_mut()
            .unwrap()
            .retain(|_, v| !v.is_null() && v != false && !v.as_array().is_some_and(Vec::is_empty));
        if serde_json::to_vec(&value)?.len() > 1_000_000 {
            return Err("命令过长，请分批操作".into());
        }
        Ok(json!({"action":"viewport","value":value}))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use clap::Parser;

    #[derive(Parser)]
    struct Cli {
        #[command(flatten)]
        view: Viewport,
    }

    #[test]
    fn parse_viewport_batch() {
        let cli = Cli::try_parse_from([
            "a",
            "isolate",
            "--ids",
            "0,4",
            "--ids",
            "9",
            "--name",
            "轮 子",
            "--if-revision",
            "0",
            "--dry-run",
        ])
        .unwrap();
        assert_eq!(
            cli.view.request("sample").unwrap(),
            json!({"action":"viewport","value":{
            "action":"isolate","ids":[0,4,9],"names":["轮 子"],"revision":0,"dryRun":true}})
        );
        assert!(Cli::try_parse_from(["a", "hide", "--ids", "3,,5"]).is_err());
        assert!(Cli::try_parse_from(["a", "delete"]).is_err());
    }
}
