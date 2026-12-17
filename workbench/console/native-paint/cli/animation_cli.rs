use super::registered_scene;
use arachne_paint::animation::Clip;
use serde_json::{json, Value};
use std::{fs, path::PathBuf};
#[derive(clap::Args)]
pub struct Animation {
    /// 导入完整动画 JSON，替换当前动画并生成一条撤销记录
    #[arg(long)]
    from: Option<PathBuf>,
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
    let doc = workbench.request(&root, None)?;
    if let Some(file) = args.from {
        let clip = Clip::read(serde_json::from_slice(&fs::read(file)?)?)?;
        let body =
            json!({"revision":doc["revision"],"operations":[{"op":"animation","clip":clip}]});
        let result = workbench.post(
            &format!("{root}/paint/commands"),
            body.as_object().unwrap().clone(),
        )?;
        return Ok(
            json!({"project":id,"revision":result["revision"],"animation":result["paint"]["animation"]}),
        );
    }
    let value = doc["paint"]["animation"].clone();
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
