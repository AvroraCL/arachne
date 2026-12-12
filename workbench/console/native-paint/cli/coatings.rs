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
    #[arg(long)]
    slot: String,
    /// all 一次合成全部八张通道图
    #[arg(long, default_value="color", value_parser=preview_channels())]
    channel: String,
    /// 正方形预览边长（像素）
    #[arg(long, default_value="512", value_parser=["256", "512"])]
    size: String,
    /// 单通道写入新的 .png 文件，all 写入新目录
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

fn layers<'a>(doc: &'a Value, slot: &str) -> &'a [Value] {
    let p = &doc["paint"];
    let stack = if doc["source"]["material"] == slot {
        p
    } else {
        &p["textureSets"][slot]
    };
    stack["layers"].as_array().map(Vec::as_slice).unwrap_or(&[])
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
    let (before, data) = registered_scene::snapshot(project, data)?;
    let id = before["id"].as_str().ok_or("缺少工程 ID")?;
    let revision = args
        .if_revision
        .or(before["revision"].as_u64())
        .ok_or("缺少工程修订")?;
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
    let edit = json!({"op":"add","kind":"fill","patch":patch});
    let after = registered_scene::paint_command(
        id,
        &data,
        json!({"revision":revision,"operations":[{"op":"textureSet","name":args.slot,"edit":edit}]}),
    )?;
    let layer = layers(&after, &args.slot)
        .iter()
        .rev()
        .find(|l| {
            l["name"] == args.layer
                && !layers(&before, &args.slot)
                    .iter()
                    .any(|old| old["id"] == l["id"])
        })
        .ok_or("无法识别新建图层")?;
    Ok(
        json!({"project":id,"revision":after["revision"],"slot":args.slot,"createdLayer":layer["id"],"name":layer["name"],"values":layer["values"],"channels":layer["channels"],"maskEffects":layer["maskEffects"]}),
    )
}

fn write_preview(output: &Path, side: u32, frame: &[u8], channel: &str) -> Result<()> {
    let png = arachne_paint::preview_channel_png(side, frame, channel)?;
    let mut file = fs::File::create_new(output)?;
    if let Err(err) = file.write_all(&png) {
        drop(file);
        fs::remove_file(output)?;
        return Err(err.into());
    }
    Ok(())
}

fn write_channels(
    output: &Path,
    side: u32,
    frame: &[u8],
) -> Result<BTreeMap<&'static str, PathBuf>> {
    fs::create_dir(output)?;
    let mut files = BTreeMap::new();
    for (channel, _) in arachne_paint::baked_material_files() {
        let path = output.join(format!("{channel}.png"));
        if let Err(err) = write_preview(&path, side, frame, channel) {
            // A concurrent writer may have populated the folder. Only remove our own files.
            for created in files.values() {
                let _ = fs::remove_file(created);
            }
            let _ = fs::remove_dir(output);
            return Err(err);
        }
        files.insert(channel, path);
    }
    Ok(files)
}

pub fn preview(project: Option<&str>, data: Option<PathBuf>, args: Preview) -> Result<Value> {
    let all = args.channel == "all";
    if !all && args.output.extension().and_then(|ext| ext.to_str()) != Some("png") {
        return Err(super::Error::new("usage", "预览输出须使用 .png").into());
    }
    if args.output.try_exists()? {
        return Err(super::output_exists(&args.output).into());
    }
    let side: u32 = args.size.parse()?;
    let (id, revision, frame) = {
        let session = registered_scene::PaintSession::open(project, data, None)?;
        let frame = session.preview(&args.slot, side)?;
        (session.id, session.revision, frame)
    };
    let mut result = json!({"project":id,"revision":revision,"slot":args.slot,
        "channel":args.channel,"size":[side,side],"preview":args.output});
    if all {
        result["files"] = json!(write_channels(&args.output, side, &frame)?);
    } else {
        write_preview(&args.output, side, &frame, &args.channel)?;
    }
    Ok(result)
}
