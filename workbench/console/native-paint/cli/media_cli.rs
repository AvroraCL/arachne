//! Import PNG image assets and author editable text layers via the CLI.
use super::{project_history, registered_scene, Error};
use arachne_paint::asset_png::{prepare_binary_png, upload};
use clap::{Args, Subcommand};
use serde_json::{json, Map, Value};
use std::{
    error::Error as StdError,
    fs::{self, File},
    path::{Path, PathBuf},
};

type Result<T> = std::result::Result<T, Box<dyn StdError>>;

#[derive(Subcommand)]
pub enum Asset {
    /// 批量替换 GLB 的 PBR 贴图，保留原模型和动画，另存新 GLB
    #[command(after_help = r#"[{"material":"Steel","color":"steel.png","normal":"normal.png","orm":"orm.png"}]
路径相对清单，可只替换部分贴图。ORM 同时绑定遮蔽、粗糙和金属度。"#)]
    BindPbr {
        #[arg(long)]
        file: PathBuf,
        /// JSON 数组，按唯一的材质名称或从 0 起算的编号选择
        #[arg(long)]
        from: PathBuf,
        #[arg(long)]
        output: PathBuf,
    },
    /// 从高度生成切线法线，按红 AO、绿粗糙、蓝金属打包 ORM。未指定贴图时按亮度估算
    Derive {
        #[arg(long)]
        file: PathBuf,
        /// 新建目录，不覆盖已有贴图
        #[arg(long)]
        output: PathBuf,
        #[arg(long, default_value_t = 1.0)]
        strength: f32,
        #[arg(long, default_value_t = 0.55)]
        roughness: f32,
        #[arg(long, default_value_t = 0.4, allow_hyphen_values = true)]
        contrast: f32,
        #[arg(long, default_value_t = 0.0)]
        metallic: f32,
        /// 独立高度灰度图。避免把底色标线、阴影当作几何起伏
        #[arg(long)]
        height_map:Option<PathBuf>,
        /// 粗糙度灰度图，代替亮度估算
        #[arg(long)]
        roughness_map:Option<PathBuf>,
        /// 金属度灰度图，代替统一金属度
        #[arg(long)]
        metallic_map:Option<PathBuf>,
        /// 环境遮蔽灰度图（默认纯白）
        #[arg(long)]
        ao_map:Option<PathBuf>,
        /// 整幅贴图物理宽x高（米），例如 244x16
        #[arg(long, value_parser=physical_size,requires="relief_mm",conflicts_with="strength")]
        size_m:Option<[f32;2]>,
        /// 高度图从黑到白的实际起伏毫米数，与 --size-m 一起使用
        #[arg(long, requires="size_m")]
        relief_mm:Option<f32>,
        /// 使用 Sobel 梯度减少斜线和细纹的锯齿
        #[arg(long)]
        sobel:bool,
        /// 对可平铺纹理使用循环边界
        #[arg(long)]
        wrap: bool,
    },
    /// 导入 PNG 到素材库，或用 --open 新建画板、--document 置入绘制图层
    Import(AssetImport),
}

#[derive(Args)]
pub struct AssetImport {
    /// 材质槽，省略使用主槽。贴花可重复指定 --slot，一次写入多个槽
    #[arg(long, conflicts_with = "material_id")]
    slot: Vec<String>,
    /// 本地 PNG，最大 8192 × 8192，容量按尺寸、位深和通道计算，不超过 528 MiB
    #[arg(long)]
    file: PathBuf,
    /// 新建绘制画板，沿用工程工作色彩空间和 PNG 位深。需要运行中的工作台
    #[arg(long, conflicts_with_all = ["document", "placement_json", "node_id", "material_id", "slot"])]
    open: bool,
    /// PNG 作为独立图层放入指定画板。使用 image layers 查看画板 ID，需要运行中的工作台
    #[arg(long, conflicts_with_all = ["placement_json", "node_id", "material_id", "slot"])]
    document: Option<String>,
    /// 素材名称（默认使用文件名）
    #[arg(long)]
    name: Option<String>,
    /// 放置 JSON 文件或内联对象，如 {"x":0.5,"y":0.5,"scale":1}，支持可选 parentId
    #[arg(long)]
    placement_json: Option<PathBuf>,
    /// 可选：直接绑定到指定材质节点 ID
    #[arg(long)]
    node_id: Option<String>,
    /// 可选：目标材质资源 ID
    #[arg(long)]
    material_id: Option<String>,
    /// 指定工程修订号
    #[arg(long)]
    if_revision: Option<u64>,
}

#[derive(Subcommand)]
pub enum Text {
    /// 创建或更新可编辑文字图层
    Set(TextSet),
}

#[derive(Args)]
#[command(
    after_help = r##"例：arachne text set --project ID --text A12 --fit 0.2,0.3,0.5,0.4 --font plexMono --color '#ffffff'
--text-json 支持 {"content":"A12","font":"plexMono","fontSize":128,"weight":700,"align":"center","color":"#ffffff","tracking":0,"leading":0}
--placement-json 例 {"x":0.4,"y":0.3}（中心点，左上原点）。涂装文字默认位于主槽，用 --slot 选择其他材质槽。
字距 tracking 为 -64..256，行距 leading 为 0..1024，box 可用 {"width":256,"height":128} 指定段落框（各 16..4096 px）。登记 GLB 的 UV 文字会按落点补偿拉伸。已有文字用 --fit 重新适配。"##
)]
pub struct TextSet {
    /// 指定材质槽，默认使用区域文件中的槽或主槽
    #[arg(long, conflicts_with = "document_id")]
    slot: Option<String>,
    /// 按模型表面的比例居中放入 UV 框（左,上,右,下），支持新建或重排已有未旋转的 UV 文字
    #[arg(long,conflicts_with_all=["x","y","placement_json","document_id"])]
    fit: Option<String>,
    /// --fit 相对于该区域，省略时使用全区。填框或区域名（配 --regions）
    #[arg(long, conflicts_with_all=["x","y","placement_json","document_id"])]
    region: Option<String>,
    #[arg(long, requires = "region")]
    regions: Option<PathBuf>,
    #[arg(long, requires="region",value_parser=clap::value_parser!(u32).range(1..=4096))]
    region_grid: Option<u32>,
    /// 字距 -64..256
    #[arg(long,allow_hyphen_values=true,value_parser=clap::value_parser!(i32).range(-64..=256))]
    tracking: Option<i32>,
    /// sRGB #RRGGBB
    #[arg(long)]
    color: Option<String>,
    /// sourceHan 或 plexMono，亦可使用工程字体 ID
    #[arg(long)]
    font: Option<String>,
    /// 字号（16–512，基于 4096 画布）
    #[arg(long,value_parser=clap::value_parser!(u16).range(16..=512))]
    font_size: Option<u16>,
    /// 字重，plexMono 支持 400、700
    #[arg(long)]
    weight: Option<u16>,
    /// 文字内容（与 --text-json 二选一，或与 --text-json 配合覆盖文本）
    #[arg(long)]
    text: Option<String>,
    /// 文字样式 JSON 文件（content、font、fontSize、color 等），更新时只改指定字段
    #[arg(long)]
    text_json: Option<PathBuf>,
    /// 新建时的放置参数 JSON 文件，默认居中
    #[arg(long, conflicts_with = "layer_id")]
    placement_json: Option<PathBuf>,
    /// 新建文字的横向位置（0 到 1），与 --y 一起使用
    #[arg(long, requires = "y", conflicts_with_all = ["placement_json", "layer_id"])]
    x: Option<f64>,
    /// 新建文字的纵向位置（0 到 1）
    #[arg(long, requires = "x")]
    y: Option<f64>,
    /// 更新已有文字图层时指定图层 ID
    #[arg(long)]
    layer_id: Option<String>,
    /// 目标二维图像文档 ID
    #[arg(long)]
    document_id: Option<String>,
    /// 指定工程修订号
    #[arg(long)]
    if_revision: Option<u64>,
}

pub fn rgb(s: &str) -> bool {
    s.len() == 7 && s.starts_with('#') && s[1..].bytes().all(|b| b.is_ascii_hexdigit())
}

pub fn parse_box(s: &str) -> Result<[f64; 4]> {
    let rect: Option<[f64; 4]> = s
        .split(',')
        .map(|v| v.trim().parse::<f64>())
        .collect::<std::result::Result<Vec<_>, _>>()
        .ok()
        .and_then(|v| v.try_into().ok());
    rect.filter(|b| super::draw::valid_bounds(*b))
        .ok_or_else(|| {
            Error::new("usage", "范围应为 左,上,右,下，0..1，例如 0.1,0.2,0.4,0.6").into()
        })
}

fn check_keys(v: &Value, name: &str, allowed: &[&str]) -> Result<()> {
    if let Some(key) = v
        .as_object()
        .unwrap()
        .keys()
        .find(|key| !allowed.contains(&key.as_str()))
    {
        return Err(Error::new(
            "usage",
            format!("{name} 未知字段 {key}，允许 {}", allowed.join(", ")),
        )
        .into());
    }
    Ok(())
}

fn placement(path: &Path, image: bool) -> Result<Value> {
    let v = match path.to_str().map(str::trim_start) {
        Some(raw) if raw.starts_with('{') => serde_json::from_str(raw)
            .map_err(|e| Error::new("usage", format!("placement-json 格式错误：{e}")))?,
        _ => read_json_object(path, "placement-json")?,
    };
    check_keys(
        &v,
        "placement-json",
        if image {
            &["x", "y", "parentId", "index", "anchor"]
        } else {
            &["x", "y", "parentId", "scale"]
        },
    )?;
    if let Some(scale) = v.get("scale") {
        if !scale.as_f64().is_some_and(|n| (0.01..=4.0).contains(&n)) {
            return Err(Error::new("usage", "placement-json.scale 需 0.01..4").into());
        }
    }
    for k in ["x", "y"] {
        if !v[k].as_f64().is_some_and(|n| (0.0..=1.0).contains(&n)) {
            return Err(Error::new(
                "usage",
                format!("placement-json.{k} 需 0..1，例 {{\"x\":0.4,\"y\":0.3}}"),
            )
            .into());
        }
    }
    Ok(v)
}

fn read_json_object(path: &Path, label: &str) -> Result<Value> {
    let value: Value = serde_json::from_slice(&fs::read(path)?)?;
    if !value.is_object() {
        return Err(Error::new("usage", format!("{label} 必须是 JSON 对象")).into());
    }
    Ok(value)
}

fn physical_size(s:&str)->std::result::Result<[f32;2],String>{
    let (w,h)=s.split_once('x').ok_or("物理尺寸格式为 宽x高，单位米")?;
    Ok([w.parse().map_err(|_|"物理宽度无效")?,h.parse().map_err(|_|"物理高度无效")?])
}

pub fn run_asset(
    project: Option<&str>,
    configured: Option<PathBuf>,
    command: Asset,
) -> Result<Value> {
    let args = match command {
        Asset::BindPbr { file, from, output } => {
            let (materials, images) = arachne_paint::bind_material_maps(&file, &from, &output)?;
            return Ok(json!({"output":output,"materials":materials,"images":images}));
        }
        Asset::Import(args) => args,
        Asset::Derive {
            file,
            output,
            strength,
            roughness,
            contrast,
            metallic,
            wrap,height_map,roughness_map,metallic_map,ao_map,size_m,relief_mm,sobel,
        } => {
            let inputs=arachne_paint::DerivedInputs{height_map,roughness_map,metallic_map,ao_map,size_m,relief_mm,sobel};
            let [width, height] = arachne_paint::derive_material_maps(
                &file, &output, strength, roughness, contrast, metallic, wrap,&inputs,
            )?;
            return Ok(
                json!({"width":width,"height":height,"normal":output.join("normal.png"),"orm":output.join("orm.png")}),
            );
        }
    };
    if args
        .file
        .extension()
        .and_then(|ext| ext.to_str())
        .is_none_or(|ext| !ext.eq_ignore_ascii_case("png"))
    {
        return Err(Error::new("usage", "请提供 .png 图片文件").into());
    }
    use std::io::Seek;
    let mut file = File::open(&args.file)?;
    let metadata = file.metadata()?;
    if !metadata.is_file() {
        return Err(Error::new("usage", "请提供 PNG 文件").into());
    }
    upload::check_size(&mut file, metadata.len())
        .map_err(|e| Error::new("usage", e.to_string()))?;
    file.rewind()?;
    let name = args
        .name
        .filter(|n| !n.trim().is_empty())
        .unwrap_or_else(|| {
            args.file
                .file_name()
                .and_then(|n| n.to_str())
                .unwrap_or("PNG")
                .to_owned()
        });
    let mut body = Map::new();
    // Match the workbench's 100 UTF-16 unit label limit without splitting a character.
    let mut units = 0;
    let label: String = name
        .trim()
        .chars()
        .take_while(|c| {
            units += c.len_utf16();
            units <= 100
        })
        .collect();
    body.insert("name".into(), Value::String(label));
    if args.open || args.document.is_some() {
        let (service, id, _) = registered_scene::desktop_workbench(project, configured)?;
        let revision = match args.if_revision {
            Some(v) => v,
            None => registered_scene::desktop_revision(&service, &id)?,
        };
        body.insert("revision".into(), json!(revision));
        if let Some(document) = args.document {
            body.insert("imageLayer".into(), json!({"documentId":document, "layerId":uuid::Uuid::new_v4().to_string()}));
        } else {
            body.insert("openWorkingSpace".into(), json!("auto"));
            body.insert("inputFormat".into(), json!("png"));
            body.insert("imageBytes".into(), json!(metadata.len()));
        }
        let mut receipt = service.upload_png(&id, file, &Value::Object(body))?;
        receipt.as_object_mut().ok_or("PNG 导入回执无效")?.insert("project".into(), json!(id));
        return Ok(receipt);
    }
    if let Some(path) = &args.placement_json {
        body.insert("placement".into(), placement(path, false)?);
    }
    if !args.slot.is_empty() {
        if args.slot.iter().any(|s| s.trim().is_empty()) || (args.placement_json.is_none() && args.node_id.is_none()) {
            return Err(Error::new("usage", "--slot 需要指定槽名，并配合 --placement-json 或 --node-id").into());
        }
        if args.slot.len() == 1 {
            body.insert("textureSet".into(), json!(args.slot[0]));
        } else {
            if args.node_id.is_some() || body["placement"].get("parentId").is_some() {
                return Err(Error::new("usage", "多槽导入只支持不指定 parentId 的贴花").into());
            }
            body.insert("textureSlots".into(), json!(args.slot));
        }
    }
    if let Some(node_id) = args.node_id {
        body.insert("nodeId".into(), json!(node_id));
    }
    if let Some(material_id) = args.material_id {
        body.insert("materialId".into(), json!(material_id));
    }
    let session = registered_scene::PaintSession::open(project, configured, args.if_revision)?;
    let result = session.upload_png(file, body)?;
    Ok(json!({
        "project": session.id,
        "revision": result["revision"].as_u64().ok_or("缺少素材修订号")?,
        "asset": result["asset"]
    }))
}

// This directory belongs to the CLI until publication or worker exit. Never move the input file.
struct ImportStage(PathBuf);

impl Drop for ImportStage {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

pub(super) fn import_offline(
    session: &registered_scene::PaintSession,
    data: &Path,
    file: File,
    mut options: Map<String, Value>,
) -> Result<Value> {
    let projects = data.join("projects");
    let folder = projects.join(&session.id);
    let staging = format!(
        ".file-import-{:.6}",
        uuid::Uuid::new_v4().simple().to_string()
    );
    let stage = folder.join(&staging);
    fs::create_dir(&stage)?;
    let stage = ImportStage(stage);
    let image = prepare_binary_png(file, &stage.0)?;
    if ["placement", "nodeId", "materialId"]
        .iter()
        .any(|key| options.contains_key(*key))
    {
        // Decal and graph edits share the workbench's full layer and node validation.
        options.insert("staging".into(), staging.into());
        options.insert("asset".into(), serde_json::to_value(image)?);
        return session.submit("preparedAsset", options);
    }
    let source = registered_scene::offline_snapshot(data, &session.id)?;
    let document: Value = serde_json::from_str(source.get())?;
    if document["workflowType"] != "pbr_paint" || document["id"] != session.id {
        return Err(Error::new("invalid_project", "请选择涂装工程").into());
    }
    let assets = document["paint"]["assets"]
        .as_object()
        .ok_or("素材列表无效")?;
    let filename = format!("paint-{}.png", image.id);
    let existing = assets.get(&image.id);
    let mut entry = match existing {
        Some(asset) if asset["file"] == filename && asset["id"] == image.id => asset.clone(),
        Some(_) => return Err("涂装素材路径无效".into()),
        None => json!({"id":image.id,"file":filename,"sha256":image.id,"name":options["name"]}),
    };
    entry["width"] = image.width.into();
    entry["height"] = image.height.into();
    let installed = project_history::call(
        &folder,
        "publish-assets",
        json!([staging, [[image.id, filename, existing.is_some()]]]),
    )?;
    if installed != true {
        return Err("无法安装涂装素材".into());
    }
    let revision = if existing.is_some() {
        session.revision
    } else {
        let updated = arachne_paint::project_patch::assign(
            &source,
            &["paint", "assets"],
            [(image.id.as_str(), &entry)],
        )?;
        project_history::commit_draft(
            data,
            &session.id,
            session.revision,
            &updated,
            "导入涂装素材",
        )?
    };
    Ok(json!({"revision":revision,"asset":entry}))
}

pub fn run_text(
    project: Option<&str>,
    configured: Option<PathBuf>,
    command: Text,
) -> Result<Value> {
    let Text::Set(args) = command;
    if args.text.is_none()
        && args.text_json.is_none()
        && args.color.is_none()
        && args.font.is_none()
        && args.font_size.is_none()
        && args.weight.is_none()
        && args.tracking.is_none()
        && !(args.layer_id.is_some() && (args.fit.is_some() || args.region.is_some()))
    {
        return Err(Error::new("usage", "请提供 --text 或 --text-json").into());
    }
    let mut text_obj = match &args.text_json {
        Some(path) => read_json_object(path, "text-json")?,
        None => json!({}),
    };
    // The old CLI help used text/size. Keep existing style files usable.
    check_keys(
        &text_obj,
        "text-json",
        &[
            "text", "size", "content", "color", "fontSize", "weight", "font", "align", "tracking",
            "leading", "box", "effects",
        ],
    )?;
    for (key, value) in [
        ("font", json!(args.font)),
        ("color", json!(args.color)),
        ("fontSize", json!(args.font_size)),
        ("weight", json!(args.weight)),
        ("tracking", json!(args.tracking)),
    ] {
        if !value.is_null() {
            text_obj[key] = value;
        }
    }
    if text_obj
        .get("color")
        .is_some_and(|c| !c.as_str().is_some_and(rgb))
    {
        return Err(Error::new("usage", "color 需 #RRGGBB").into());
    }
    if let Some(paragraph) = text_obj.get("box") {
        if !paragraph.is_object() {
            return Err(Error::new(
                "usage",
                r#"text-json.box 需 {"width":256,"height":128}，单位 px"#,
            )
            .into());
        }
        check_keys(paragraph, "text-json.box", &["width", "height"])?;
    }
    let style = text_obj.as_object_mut().unwrap();
    for (alias, field) in [("text", "content"), ("size", "fontSize")] {
        if let Some(value) = style.remove(alias) {
            style.entry(field).or_insert(value);
        }
    }
    if let Some(content) = args.text {
        style.insert("content".into(), Value::String(content));
    }
    if args.layer_id.is_none() && !style.contains_key("content") {
        return Err(Error::new("usage", "新建文字层需要 --text 或样式中的 content").into());
    }
    let mut fit_slot = None;
    let mut body = Map::new();
    body.insert("text".into(), text_obj);
    if let Some(path) = &args.placement_json {
        body.insert(
            "placement".into(),
            placement(path, args.document_id.is_some())?,
        );
    } else if args.fit.is_some() || args.region.is_some() {
        let region = if let Some(path) = &args.regions {
            let map = super::regions::Regions::load(path)?;
            fit_slot = Some(map.material.clone());
            Some(map.get(args.region.as_deref().ok_or("缺少区域名")?)?)
        } else {
            args.region.as_deref().map(parse_box).transpose()?
        };
        let grid = args.region_grid.or(args.regions.as_ref().map(|_| 2048));
        let frame = super::regions::frame(region, grid)?;
        let local = args
            .fit
            .as_deref()
            .map(parse_box)
            .transpose()?
            .unwrap_or([0., 0., 1., 1.]);
        body.insert("placement".into(), super::regions::placement(frame, local)?);
    } else if args.layer_id.is_none() {
        let (x, y) = (args.x.unwrap_or(0.5), args.y.unwrap_or(0.5));
        if !(0.0..=1.0).contains(&x) || !(0.0..=1.0).contains(&y) {
            return Err(Error::new("usage", "文字位置须在 0 到 1 之间").into());
        }
        body.insert("placement".into(), json!({"x":x,"y":y}));
    }
    let creating = args.layer_id.is_none() && args.document_id.is_none();
    if let Some(layer_id) = args.layer_id {
        body.insert("layerId".into(), json!(layer_id));
    }
    if let Some(document_id) = args.document_id {
        body.insert("documentId".into(), json!(document_id));
    }
    let session = registered_scene::PaintSession::open(project, configured, args.if_revision)?;
    if matches!((&args.slot, &fit_slot), (Some(a), Some(b)) if a != b) {
        return Err(Error::new("usage", "区域文件与目标材质槽不一致").into());
    }
    let slot = args.slot.or(fit_slot);
    if let Some(name) = &slot {
        body.insert("textureSet".into(), json!(name));
    }
    if creating {
        session.ensure_capacity(slot.as_deref(), 1)?;
    }
    body.insert("patchStyle".into(), Value::Bool(true));
    let result = session.submit("text", body)?;
    Ok(json!({
        "project": session.id,
        "revision": result["revision"].as_u64().or(result["document"]["revision"].as_u64()).ok_or("缺少工程修订")?,
        "layerId": result["layerId"].as_str().ok_or("缺少文字层 ID")?,
        "textSaved": true
    }))
}
