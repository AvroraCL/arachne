//! Send only explicitly selected files. Never follow PMX references on disk.
use super::{access, local_workbench::Workbench, location, Access};
use serde_json::Value;
use std::path::PathBuf;
#[derive(clap::Args)]
pub struct Options {
    #[arg(long)]
    model: PathBuf,
    #[arg(long, conflicts_with = "pose")]
    motion: Option<PathBuf>,
    #[arg(long)]
    pose: Option<PathBuf>,
    #[arg(long)]
    camera: Option<PathBuf>,
    /// 逐个指定 PNG、JPEG、BMP、TGA、SPH、SPA 或 face.sdf.png 贴图，可多次使用
    #[arg(long)]
    texture: Vec<PathBuf>,
    /// 从开头导入的帧数，默认完整导入
    #[arg(long,value_parser=clap::value_parser!(u32).range(1..=100000))]
    frames: Option<u32>,
    #[arg(long)]
    no_physics: bool,
}
pub fn run(configured: Option<PathBuf>, o: Options) -> Result<Value, Box<dyn std::error::Error>> {
    let (data, _) = location(None, configured, true)?;
    let Access::Desktop(owner) = access(&data)? else {
        return Err("请先打开本机工作台，并启用 MMD 插件".into());
    };
    let service = Workbench::from_url(&owner.url)?;
    let model = std::path::absolute(&o.model)?;
    let mut files = vec![("model", o.model)];
    for (kind, item) in [("motion", o.motion), ("camera", o.camera), ("pose", o.pose)] {
        if let Some(file) = item {
            files.push((kind, file))
        }
    }
    for f in o.texture {
        files.push(("attachment", f));
    }
    let (boundary, body) = super::multipart::encode_in(files, model.parent())?;
    service.upload_mmd(&boundary, body, !o.no_physics, o.frames)
}
