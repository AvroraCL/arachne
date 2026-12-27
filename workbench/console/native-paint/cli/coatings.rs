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
pub struct LayerEdit {
    /// 目标材质槽
    #[arg(long)]
    slot: String,
    /// 从 material layers 获取的图层 ID
    #[arg(long)]
    layer_id: String,
    /// 隐藏图层
    #[arg(long, conflicts_with = "show")]
    hide: bool,
    /// 显示图层
    #[arg(long)]
    show: bool,
    /// 删除图层（删除组时包含子层）
    #[arg(long, conflicts_with_all=["hide","show","x","y","scale","rotation"])]
    delete: bool,
    /// 从原始 GLB 补回旧版副槽遗漏的法线、环境遮蔽和自发光
    #[arg(long, conflicts_with_all=["delete","hide","show","x","y","scale","rotation"])]
    restore_maps: bool,
    /// UV 贴花水平中心 0..1
    #[arg(long)]
    x: Option<f64>,
    /// UV 贴花垂直中心 0..1
    #[arg(long)]
    y: Option<f64>,
    /// 贴花缩放 0.01..4
    #[arg(long)]
    scale: Option<f64>,
    /// 贴花旋转角度
    #[arg(long, allow_hyphen_values = true)]
    rotation: Option<f64>,
    #[arg(long)]
    if_revision: Option<u64>,
}

pub fn edit_layer(project: Option<&str>, data: Option<PathBuf>, args: LayerEdit) -> Result<Value> {
    let session = registered_scene::PaintSession::open(project, data, args.if_revision)?;
    let doc = session.document()?;
    let paint = &doc["paint"];
    let stack = if doc["source"]["material"] == args.slot {
        paint
    } else {
        &paint["textureSets"][&args.slot]
    };
    let layer = stack["layers"]
        .as_array()
        .and_then(|ls| ls.iter().find(|l| l["id"] == args.layer_id))
        .ok_or_else(|| super::Error::new("not_found", "指定材质槽中没有该图层"))?;
    if args.restore_maps {
        let op = json!({"op":"restoreSlotMaps","name":args.slot,"id":args.layer_id});
        let result = session.submit(
            "commands",
            serde_json::Map::from_iter([("operations".into(), json!([op]))]),
        )?;
        return Ok(
            json!({"project":session.id,"slot":args.slot,"layerId":args.layer_id,
            "revision":result["revision"],"restoredChannels":result["restoredChannels"]}),
        );
    }
    let mut patch = json!({});
    if args.show || args.hide {
        patch["visible"] = json!(args.show);
    }
    for (name, arg, min, max) in [
        ("x", args.x, 0., 1.),
        ("y", args.y, 0., 1.),
        ("scale", args.scale, 0.01, 4.),
        ("rotation", args.rotation, -360., 360.),
    ] {
        if let Some(value) = arg {
            if layer["kind"] != "decal" || !layer["projector"].is_null() {
                return Err(
                    super::Error::new("usage", "位置、缩放和旋转仅适用于 UV 贴花或文字").into(),
                );
            }
            if !(min..=max).contains(&value) {
                return Err(super::Error::new(
                    "usage",
                    format!("{name} 需要在 {min} 到 {max} 之间"),
                )
                .into());
            }
            patch[name] = json!(value);
        }
    }
    let edit = if args.delete {
        json!({"op":"remove","id":args.layer_id})
    } else {
        if patch == json!({}) {
            return Err(super::Error::new(
                "usage",
                "请指定 --hide、--show、--delete、--restore-maps 或变换参数",
            )
            .into());
        }
        json!({"op":"update","id":args.layer_id,"patch":patch})
    };
    let operation = json!({"op":"textureSet","name":args.slot,"edit":edit});
    let result = session.submit(
        "commands",
        serde_json::Map::from_iter([("operations".into(), json!([operation]))]),
    )?;
    Ok(
        json!({"project":session.id,"slot":args.slot,"layerId":args.layer_id,
        "revision":result["revision"],"deleted":args.delete,"changes":patch}),
    )
}

#[derive(Args)]
pub struct Preview {
    /// 指定材质槽，可重复传入。尚未绘制的 GLB 材质按源贴图预览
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
    /// 局部预览 UV 左,上,右,下 (0..1)，建议 --size 4096
    #[arg(long)]
    crop: Option<String>,
    /// 边长 256/512/1024/2048/4096、宽x高或 original（原贴图比例，最长边 4096）
    #[arg(long, default_value="512", value_parser=parse_size)]
    size: PreviewSize,
    /// 单槽单通道写入新 .png，批量或 all 写入新目录
    #[arg(long)]
    output: PathBuf,
}

#[derive(Clone, Copy)]
enum PreviewSize {
    Fixed([u32; 2]),
    Original,
}

fn parse_size(raw: &str) -> std::result::Result<PreviewSize, String> {
    if raw == "original" {
        return Ok(PreviewSize::Original);
    }
    if let Some((w, h)) = raw.split_once(['x', 'X', '×']) {
        if let (Ok(w), Ok(h)) = (w.parse::<u32>(), h.parse::<u32>()) {
            if (1..=4096).contains(&w) && (1..=4096).contains(&h) {
                return Ok(PreviewSize::Fixed([w, h]));
            }
        }
    } else if let Ok(n @ (256 | 512 | 1024 | 2048 | 4096)) = raw.parse::<u32>() {
        return Ok(PreviewSize::Fixed([n, n]));
    }
    Err("请使用 256、512、1024、2048、4096、宽x高（每边 1–4096）或 original".into())
}

// The first mapped source fill defines the UV aspect. A later decal must
// never change the export dimensions. Retain the original aspect above 4K.
fn original_size(doc: &Value, slot: &str) -> Option<[u32; 2]> {
    let paint = &doc["paint"];
    let stack = if doc["source"]["material"] == slot {
        paint
    } else {
        &paint["textureSets"][slot]
    };
    let layer = stack["layers"]
        .as_array()?
        .iter()
        .find(|l| {
            l["kind"] == "fill" && l["maps"].as_object().is_some_and(|maps| !maps.is_empty())
        })?;
    for channel in [
        "color",
        "normal",
        "roughness",
        "metallic",
        "ao",
        "emission",
        "alpha",
        "height",
    ] {
        let Some(id) = layer["maps"][channel].as_str() else {
            continue;
        };
        let a = &paint["assets"][id];
        let (Some(w), Some(h)) = (a["width"].as_u64(), a["height"].as_u64()) else {
            continue;
        };
        if w > 0 && h > 0 {
            let ratio = (4096. / w.max(h) as f64).min(1.);
            return Some([w, h].map(|n| ((n as f64 * ratio).round() as u32).max(1)));
        }
    }
    None
}

fn preview_channels() -> clap::builder::PossibleValuesParser {
    clap::builder::PossibleValuesParser::new(
        arachne_paint::baked_material_files()
            .map(|(name, _)| name)
            .chain(["all"]),
    )
}

pub(super) fn edge_wear(patch: &mut Value, width: Option<f64>) -> Result<()> {
    if let Some(width) = width {
        if !(0.05..=20.).contains(&width) {
            return Err("磨损宽度须在 0.05 到 20 之间".into());
        }
        patch["maskEnabled"] = json!(true);
        patch["maskEffects"] = json!([{"kind":"edgeWear","edge":"convex","angle":20,"width":width,"softness":0.65,"blend":"multiply","opacity":1,"enabled":true}]);
    }
    Ok(())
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
    edge_wear(&mut patch, args.edge_width)?;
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
    let bounds = args
        .crop
        .as_deref()
        .map(super::media_cli::parse_box)
        .transpose()?;
    let session = registered_scene::PaintSession::open(project, data, None)?;
    let mut receipt =
        json!({"project":session.id,"revision":session.revision,"channel":args.channel});
    let mut out = Output::default();
    let mut rows = Vec::new();
    if !single_file {
        out.directory(&args.output)?;
    }
    // Resolve sizes once, then stream all slots through one verified snapshot.
    // Drop the project JSON before opening the native preview cache.
    let mut slots = args.slot;
    let mut originals = BTreeMap::new();
    if matches!(args.size, PreviewSize::Original) {
        let doc = session.document()?;
        if args.all_slots {
            slots = registered_scene::all_texture_sets(&doc)?;
        }
        let mut embedded = Vec::new();
        for slot in &slots {
            if let Some(size) = original_size(&doc, slot) {
                originals.insert(slot.as_str(), size);
            } else if doc["source"]["format"] == "glb" && doc["source"]["material"] != *slot
                && doc["paint"]["textureSets"][slot].is_null()
            {
                embedded.push(slot.as_str());
            }
        }
        if !embedded.is_empty() {
            let source = &doc["source"];
            let path = source["reviewSource"].as_str().ok_or("缺少登记模型")?;
            let digest = source["files"][path].as_str().ok_or("缺少模型校验信息")?;
            originals.extend(arachne_paint::embedded_map_sizes(Path::new(path), digest, &embedded)?);
        }
    }
    let size_for = |slot: &str| match args.size {
        PreviewSize::Fixed(size) => (size, false),
        PreviewSize::Original => originals
            .get(slot)
            .map_or(([512, 512], true), |&size| (size, false)),
    };
    let side_for = |slot: &str| -> Result<u32> {
        let ([w, h], _) = size_for(slot);
        [256, 512, 2048, 4096]
            .into_iter()
            .find(|&n| n >= w.max(h))
            .ok_or_else(|| "预览尺寸无效".into())
    };
    session.previews_sized(&slots, side_for, |slot, side, frame| {
        let (size, fallback) = size_for(slot);
        let [w, h] = size;
        let crop = bounds
            .map(|[l, t, r, b]| {
                [
                    (l * w as f64).floor() as u32,
                    (t * h as f64).floor() as u32,
                    (r * w as f64).ceil() as u32,
                    (b * h as f64).ceil() as u32,
                ]
            })
            .unwrap_or([0, 0, w, h]);
        let [l, t, r, b] = crop;
        let mut dimensions = json!({"size":[r-l,b-t]});
        if bounds.is_some() {
            dimensions["cropPixels"] = json!(crop);
        }
        if fallback {
            dimensions["sizeFallback"] = json!(true);
        }
        if !batch || matches!(args.size, PreviewSize::Fixed(_)) {
            receipt
                .as_object_mut()
                .unwrap()
                .extend(dimensions.as_object().unwrap().clone());
        }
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
            let png = arachne_paint::preview_sized_png(side, frame, channel, size, crop)?;
            out.write(&path, &png)?;
            files.insert(channel, if batch { relative } else { path });
        }
        if batch {
            let mut row = dimensions.clone();
            row["slot"] = json!(slot);
            row["files"] = json!(files);
            rows.push(row);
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

pub fn view_names() -> clap::builder::PossibleValuesParser {
    clap::builder::PossibleValuesParser::new([
        "left", "right", "hero", "front", "back", "top", "bottom",
    ])
}

#[derive(Args)]
#[command(
    after_help = "例：arachne view --project ID --views left,right,hero --output proof.png\n按顺序排版，每行最多三张。默认使用固定光照与 512 像素色彩图，未绘制的槽用中性灰。加 --compare-materials 对照灰模和材质，未绘制的槽使用 GLB 材质参数。细节用 material preview --size 4096 --crop。"
)]
pub struct View {
    /// 逐排对照灰模（上）与材质（下），共享正交机位和固定暖光，使用底色、金属度和粗糙度
    #[arg(long, conflicts_with = "regions")]
    compare_materials: bool,
    /// 只读 UV 方向图：白点为起点，红箭头 +X、绿箭头 +Y，返回可见区域的屏幕角度
    #[arg(long)]
    regions: Option<PathBuf>,
    /// 仅预览并放大该物体（完整原名，不改变场景）
    #[arg(long)]
    focus: Option<String>,
    /// 正交视角（Y 向上，front 为 +Z），逗号分隔，最多六个
    #[arg(long,value_delimiter=',',default_value="left,right,hero",value_parser=view_names())]
    views: Vec<String>,
    /// 每张视角的边长 128..1024
    #[arg(long,default_value_t=512,value_parser=clap::value_parser!(u32).range(128..=1024))]
    size: u32,
    #[arg(long)]
    output: PathBuf,
}

impl View {
    pub fn draft(output: PathBuf, views: Vec<String>, size: u32) -> Self {
        Self {
            output,
            views,
            size,
            regions: None,
            focus: None,
            compare_materials: false,
        }
    }
}
pub fn view(project: Option<&str>, data: Option<PathBuf>, args: View) -> Result<Value> {
    let session = registered_scene::PaintSession::open(project, data, None)?;
    render_sheet(&session, args, None, false)
}

pub(super) fn view_directions(views: &[String]) -> Vec<[f64; 3]> {
    views
        .iter()
        .map(|v| match v.as_str() {
            "left" => [-1., 0., 0.],
            "right" => [1., 0., 0.],
            "front" => [0., 0., 1.],
            "back" => [0., 0., -1.],
            "top" => [0., 1., 0.],
            "bottom" => [0., -1., 0.],
            _ => [1., 0.47, 0.83],
        })
        .collect()
}

pub fn render_sheet(
    session: &registered_scene::PaintSession,
    args: View,
    draft: Option<(&str, &[Value])>,
    replace: bool,
) -> Result<Value> {
    if !(1..=6).contains(&args.views.len())
        || args.output.extension().and_then(|v| v.to_str()) != Some("png")
    {
        return Err(super::Error::new("usage", "请指定 1–6 个视角和 .png 新文件").into());
    }
    if args.output.try_exists()? && !replace {
        return Err(super::output_exists(&args.output).into());
    }
    let directions = view_directions(&args.views);
    let regions = args
        .regions
        .as_deref()
        .map(super::regions::Regions::load)
        .transpose()?;
    let mut sheet = session.proof_sheet(draft, args.compare_materials)?;
    if let Some(name) = &args.focus {
        sheet.focus(name)?;
    }
    let mut result = json!({"preview":args.output,"revision":session.revision,"views":args.views,"tile":args.size,"unpaintedSlots":sheet.missing()});
    if args.compare_materials {
        result["comparison"] = json!({"rows":["clay","material"],"columns":args.views.len().min(3),
            "lighting":"fixed-warm","channels":["color","metallic","roughness"]});
    }
    if let Some(name) = args.focus { result["focus"] = json!(name); }
    let png = if let Some(map) = regions {
        let (png, angles) =
            sheet.guided_png(&directions, args.size as usize, &map.material, &map.regions)?;
        result["axes"] = json!(angles);
        result["legend"] =
            json!("按视角顺序，区域 [红+X,绿+Y] 屏幕角度，右0 下90 左±180 上-90，遮挡或过小省略");
        png
    } else {
        sheet.png(&directions, args.size as usize)?
    };
    let mut out = Output::default();
    if replace {
        // Build the new sheet beside the previous preview. Keep the previous
        // PNG intact on render, write, or rename failure.
        let tmp = args
            .output
            .with_file_name(format!(".arachne-proof-{}.png", uuid::Uuid::new_v4()));
        out.write(&tmp, &png)?;
        fs::rename(tmp, &args.output)?;
    } else {
        out.write(&args.output, &png)?;
    }
    out.complete = true;
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn original_size_skips_empty_fill_maps_but_not_the_first_mapped_fill() {
        let mut doc = json!({
            "source": {"material": "Ceramic"},
            "paint": {
                "layers": [
                    {"kind": "fill", "maps": {}},
                    {"kind": "decal"},
                    {"kind": "fill", "maps": {"color": "wide"}},
                    {"kind": "fill", "maps": {"color": "square"}}
                ],
                "assets": {
                    "wide": {"width": 6000, "height": 3000},
                    "square": {"width": 256, "height": 256}
                }
            }
        });
        assert_eq!(original_size(&doc, "Ceramic"), Some([4096, 2048]));
        doc["paint"]["textureSets"]["Lid"]["layers"] = doc["paint"]["layers"].clone();
        assert_eq!(original_size(&doc, "Lid"), Some([4096, 2048]));
        doc["paint"]["layers"] = json!([{"kind": "fill", "maps": {}}]);
        assert_eq!(original_size(&doc, "Ceramic"), None);
    }
}
