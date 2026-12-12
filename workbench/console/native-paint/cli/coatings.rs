//! Author paint layers through the same texture-set commands as the material panel.
use super::registered_scene;
use clap::Args;
use serde_json::{json, Value};
use std::{
    collections::BTreeMap,
    error::Error,
    fs,
    io::Write,
    path::{Path, PathBuf},
};

type Result<T> = std::result::Result<T, Box<dyn Error>>;

#[derive(Args)]
pub struct Fill {
    #[arg(long)]
    slot: String,
    #[arg(long)]
    layer: String,
    #[arg(long)]
    color: Option<String>,
    #[arg(long)]
    roughness: Option<f64>,
    #[arg(long)]
    metallic: Option<f64>,
    /// 凸边磨损宽度，占模型尺寸的百分比（0.05 至 20）
    #[arg(long)]
    edge_width: Option<f64>,
    #[arg(long)]
    if_revision: Option<u64>,
}
#[derive(Args)]
pub struct Preview {
    /// 指定材质槽，可重复传入，按传入顺序导出
    #[arg(
        long,
        required_unless_present = "all_slots",
        conflicts_with = "all_slots"
    )]
    slot: Vec<String>,
    /// 批量导出主材质槽和已有的所有副纹理集
    #[arg(long)]
    all_slots: bool,
    /// all 一次合成全部八张通道图
    #[arg(long, default_value="color", value_parser=preview_channels())]
    channel: String,
    /// 正方形预览边长（像素）
    #[arg(long, default_value="512", value_parser=["256", "512"])]
    size: String,
    /// 单槽单通道写入新 .png，批量或 all 写入新目录
    #[arg(long)]
    output: PathBuf,
}

fn preview_channels() -> clap::builder::PossibleValuesParser {
    clap::builder::PossibleValuesParser::new(
        arachne_paint::baked_material_files()
            .map(|(name, _)| name)
            .chain(["all"]),
    )
}

pub fn fill(project: Option<&str>, data: Option<PathBuf>, args: Fill) -> Result<Value> {
    if args.layer.trim().is_empty() || args.slot.trim().is_empty() {
        return Err("请输入槽名和图层名".into());
    }
    if args.color.is_none() && args.roughness.is_none() && args.metallic.is_none() {
        return Err("至少指定一个材质通道".into());
    }
    if args
        .roughness
        .iter()
        .chain(&args.metallic)
        .any(|n| !(0.0..=1.0).contains(n))
    {
        return Err("粗糙度与金属度须在 0 到 1 之间".into());
    }
    let mut patch = json!({"name":args.layer,
        "channels":{"color":args.color.is_some(),"metallic":args.metallic.is_some(),"roughness":args.roughness.is_some()},
        "values":{"color":args.color.as_deref().unwrap_or("#ffffff"),"metallic":args.metallic.unwrap_or(0.),"roughness":args.roughness.unwrap_or(0.5)}});
    if let Some(width) = args.edge_width {
        if !(0.05..=20.).contains(&width) {
            return Err("磨损宽度须在 0.05 到 20 之间".into());
        }
        patch["maskEnabled"] = json!(true);
        patch["maskEffects"] = json!([{"kind":"edgeWear","edge":"convex","angle":20,"width":width,"softness":0.65,"blend":"multiply","opacity":1,"enabled":true}]);
    }
    let session = registered_scene::PaintSession::open(project, data, args.if_revision)?;
    let after = session.fill(&args.slot, patch)?;
    let layer = &after["createdLayers"][0];
    if !layer["id"].is_string() {
        return Err("工作台未返回新建图层，请检查工程并更新工作台".into());
    }
    Ok(
        json!({"project":session.id,"revision":after["revision"],"slot":args.slot,"createdLayer":layer["id"],"name":layer["name"],"values":layer["values"],"channels":layer["channels"],"maskEffects":layer["maskEffects"]}),
    )
}

// Record paths only after exclusive creation. Roll back just our files, even if
// another process adds a file to the destination while the batch is running.
#[derive(Default)]
struct Output {
    files: Vec<PathBuf>,
    dirs: Vec<PathBuf>,
    complete: bool,
}

impl Output {
    fn directory(&mut self, dir: &Path) -> Result<()> {
        fs::create_dir(dir)?;
        self.dirs.push(dir.to_owned());
        Ok(())
    }

    fn write(&mut self, path: &Path, bytes: &[u8]) -> Result<()> {
        let mut file = fs::File::create_new(path)?;
        self.files.push(path.to_owned());
        file.write_all(bytes)?;
        Ok(())
    }
}

impl Drop for Output {
    fn drop(&mut self) {
        if !self.complete {
            for file in &self.files {
                let _ = fs::remove_file(file);
            }
            for folder in self.dirs.iter().rev() {
                let _ = fs::remove_dir(folder);
            }
        }
    }
}

pub fn preview(project: Option<&str>, data: Option<PathBuf>, args: Preview) -> Result<Value> {
    let batch = args.all_slots || args.slot.len() > 1;
    let channels: Vec<_> = arachne_paint::baked_material_files()
        .map(|(key, _)| key)
        .filter(|&key| args.channel == "all" || args.channel == key)
        .collect();
    let single_file = !batch && args.channel != "all";
    if single_file && args.output.extension().and_then(|ext| ext.to_str()) != Some("png") {
        return Err(super::Error::new("usage", "预览输出须使用 .png").into());
    }
    let mut unique = std::collections::HashSet::new();
    if args
        .slot
        .iter()
        .any(|name| name.trim().is_empty() || !unique.insert(name))
    {
        return Err(super::Error::new("usage", "材质槽名不能为空或重复").into());
    }
    if args.output.try_exists()? {
        return Err(super::output_exists(&args.output).into());
    }
    let side: u32 = args.size.parse()?;
    let session = registered_scene::PaintSession::open(project, data, None)?;
    let mut receipt = json!({"project":session.id,"revision":session.revision,
        "channel":args.channel,"size":[side,side]});
    let mut out = Output::default();
    let mut rows = Vec::new();
    if !single_file {
        out.directory(&args.output)?;
    }
    session.previews(&args.slot, side, |slot, frame| {
        // Slot names are arbitrary user input. Only an ordinal goes into the path.
        let mut dir = PathBuf::new();
        if batch {
            dir.push(format!("{:03}", rows.len() + 1));
            out.directory(&args.output.join(&dir))?;
        }
        let mut files = BTreeMap::new();
        for &channel in &channels {
            let relative = dir.join(format!("{channel}.png"));
            let path = if single_file {
                args.output.clone()
            } else {
                args.output.join(&relative)
            };
            let png = arachne_paint::preview_channel_png(side, frame, channel)?;
            out.write(&path, &png)?;
            files.insert(channel, if batch { relative } else { path });
        }
        if batch {
            rows.push(json!({"slot":slot,"files":files}));
        } else {
            receipt["slot"] = json!(slot);
            if !single_file {
                receipt["files"] = json!(files);
            }
        }
        Ok(())
    })?;
    if batch {
        receipt["slots"] = Value::Array(rows);
        let manifest = args.output.join("previews.json");
        out.write(&manifest, &serde_json::to_vec_pretty(&receipt)?)?;
        receipt["manifest"] = json!(manifest);
    }
    receipt["preview"] = json!(args.output);
    out.complete = true;
    Ok(receipt)
}
