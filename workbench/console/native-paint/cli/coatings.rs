//! Author paint layers through the same texture-set commands as the material panel.
use super::registered_scene;
use clap::Args;
use serde_json::{json, Value};
use std::{error::Error, fs, io::Write, path::PathBuf};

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
    #[arg(long,default_value="color",value_parser=["color","roughness","metallic"])]
    channel: String,
    /// 写入新的 512 × 512 UV 通道图
    #[arg(long)]
    output: PathBuf,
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

pub fn preview(project: Option<&str>, data: Option<PathBuf>, args: Preview) -> Result<Value> {
    if args.output.extension().and_then(|ext| ext.to_str()) != Some("png") {
        return Err(super::Error::new("usage", "预览输出须使用 .png").into());
    }
    if args.output.try_exists()? {
        return Err(super::output_exists(&args.output).into());
    }
    let (doc, data) = registered_scene::snapshot(project, data)?;
    let id = doc["id"].as_str().ok_or("缺少工程 ID")?;
    let frame = registered_scene::preview_bytes(
        id,
        &data,
        json!({"revision":doc["revision"],"textureSet":args.slot,"format":"pbr8","resolution":512}),
    )?;
    let png = arachne_paint::preview_channel_png(512, &frame, &args.channel)?;
    let mut file = fs::File::create_new(&args.output)?;
    if let Err(err) = file.write_all(&png) {
        drop(file);
        fs::remove_file(&args.output)?;
        return Err(err.into());
    }
    Ok(
        json!({"project":id,"revision":doc["revision"],"slot":args.slot,"channel":args.channel,"size":[512,512],"preview":args.output}),
    )
}
