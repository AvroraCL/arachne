//! Send only explicitly selected files. Never follow PMX references on disk.
use super::{access, local_workbench::Workbench, location, Access};
use serde_json::Value;
use std::{
    collections::VecDeque,
    fs::File,
    io::{Cursor, Read},
    path::PathBuf,
};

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
#[derive(Default)]
struct Stream(VecDeque<Box<dyn Read>>);
impl Read for Stream {
    fn read(&mut self, b: &mut [u8]) -> std::io::Result<usize> {
        if b.is_empty() {
            return Ok(0);
        }
        while let Some(part) = self.0.front_mut() {
            let n = part.read(b)?;
            if n > 0 {
                return Ok(n);
            }
            self.0.pop_front();
        }
        Ok(0)
    }
}
pub fn run(configured: Option<PathBuf>, o: Options) -> Result<Value, Box<dyn std::error::Error>> {
    let (data, _) = location(None, configured, true)?;
    let Access::Desktop(owner) = access(&data)? else {
        return Err("请先打开本机工作台，并启用 MMD 插件".into());
    };
    let service = Workbench::from_url(&owner.url)?;
    let boundary = uuid::Uuid::new_v4().simple().to_string();
    let mut body = Stream::default();
    let mut files = vec![("model", o.model)];
    for (kind, item) in [("motion", o.motion), ("camera", o.camera), ("pose", o.pose)] {
        if let Some(file) = item {
            files.push((kind, file))
        }
    }
    for f in o.texture {
        files.push(("attachment", f));
    }
    for (kind, path) in files {
        let name = path
            .file_name()
            .and_then(|n| n.to_str())
            .ok_or("无效文件名")?;
        if name.contains(['"', '\r', '\n', '\\']) || !path.is_file() {
            return Err("请选择普通文件".into());
        }
        let header=format!("--{boundary}\r\nContent-Disposition: form-data; name=\"{kind}\"; filename=\"{name}\"\r\nContent-Type: application/octet-stream\r\n\r\n");
        body.0.push_back(Box::new(Cursor::new(header)));
        body.0.push_back(Box::new(File::open(path)?));
        body.0.push_back(Box::new(Cursor::new(b"\r\n")));
    }
    body.0
        .push_back(Box::new(Cursor::new(format!("--{boundary}--\r\n"))));
    service.upload_mmd(&boundary, body, !o.no_physics, o.frames)
}
