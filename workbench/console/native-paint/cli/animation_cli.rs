use super::registered_scene;
use arachne_paint::animation::Clip;
use serde_json::{json, Value};
use std::{fs, path::PathBuf};
#[derive(clap::Args)]
pub struct Animation {
    /// 导入完整动画 JSON，替换当前动画并生成一条撤销记录
    #[arg(long)]
    from: Option<PathBuf>,
    /// 仅当工程修订号与导出时一致才导入
    #[arg(long, requires = "from")]
    if_revision: Option<u64>,
    /// 读取指定帧的插值结果
    #[arg(long, conflicts_with = "from")]
    frame: Option<u32>,
    /// 按名称采样动画片段，--frame 从片段首帧 0 开始
    #[arg(long, requires = "frame", conflicts_with = "from")]
    clip: Option<String>,
}
pub fn run(
    project: Option<&str>,
    configured: Option<PathBuf>,
    args: Animation,
) -> Result<Value, Box<dyn std::error::Error>> {
    let (workbench, id, _) = registered_scene::desktop_workbench(project, configured)?;
    let root = format!("/api/projects/{id}");
    if let Some(file) = args.from {
        let revision = registered_scene::desktop_revision(&workbench, &id)?;
        if args.if_revision.is_some_and(|expected| expected != revision) {
            return Err(super::project_history::conflict(revision).into());
        }
        let clip = Clip::read(serde_json::from_slice(&fs::read(file)?)?)?;
        let body =
            json!({"revision":revision,"operations":[{"op":"animation","clip":clip}]});
        let result = workbench.post(
            &format!("{root}/paint/commands"),
            body.as_object().unwrap().clone(),
        )?;
        return Ok(
            json!({"project":id,"revision":result["revision"],"animation":result["paint"]["animation"]}),
        );
    }
    let mut doc = workbench.request(&root, None)?;
    let value = doc["paint"]["animation"].take();
    let clip = if value.is_null() {
        json!({"start":1,"end":120,"fps":24,"tracks":[]})
    } else {
        value
    };
    if let Some(frame) = args.frame {
        let clip = Clip::read(clip)?;
        let frame = match args.clip {
            Some(name) => clip.clip_frame(&name, frame)?,
            None => frame,
        };
        return Ok(clip.sample(frame as f64));
    }
    Ok(clip)
}
