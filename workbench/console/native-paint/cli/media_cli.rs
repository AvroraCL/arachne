//! Import PNG image assets and author editable text layers via the CLI.
use super::{project_history, registered_scene, Error};
use arachne_paint::asset_png::{prepare_binary_png, PNG_UPLOAD_LIMIT};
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
    /// 导入本地 PNG 图片到工程素材库（可选直接绑定到节点或材质）
    Import(AssetImport),
}

#[derive(Args)]
pub struct AssetImport {
    /// 本地 PNG 图片路径（不超过 24 MiB）
    #[arg(long)]
    file: PathBuf,
    /// 素材名称（默认使用文件名）
    #[arg(long)]
    name: Option<String>,
    /// 放置参数 JSON 文件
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
pub struct TextSet {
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

fn read_json_object(path: &Path, label: &str) -> Result<Value> {
    let value: Value = serde_json::from_slice(&fs::read(path)?)?;
    if !value.is_object() {
        return Err(Error::new("usage", format!("{label} 必须是 JSON 对象")).into());
    }
    Ok(value)
}

pub fn run_asset(
    project: Option<&str>,
    configured: Option<PathBuf>,
    command: Asset,
) -> Result<Value> {
    let Asset::Import(args) = command;
    if args
        .file
        .extension()
        .and_then(|ext| ext.to_str())
        .is_none_or(|ext| !ext.eq_ignore_ascii_case("png"))
    {
        return Err(Error::new("usage", "请提供 .png 图片文件").into());
    }
    let metadata = args.file.metadata()?;
    if !metadata.is_file() || metadata.len() > PNG_UPLOAD_LIMIT {
        return Err(Error::new("usage", "PNG 文件无效或超过 24 MiB").into());
    }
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
    if let Some(path) = &args.placement_json {
        body.insert(
            "placement".into(),
            read_json_object(path, "placement-json")?,
        );
    }
    if let Some(node_id) = args.node_id {
        body.insert("nodeId".into(), json!(node_id));
    }
    if let Some(material_id) = args.material_id {
        body.insert("materialId".into(), json!(material_id));
    }
    let session = registered_scene::PaintSession::open(project, configured, args.if_revision)?;
    let result = session.upload_png(File::open(&args.file)?, body)?;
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
    if args.text.is_none() && args.text_json.is_none() {
        return Err(Error::new("usage", "请提供 --text 或 --text-json").into());
    }
    let mut text_obj = match &args.text_json {
        Some(path) => read_json_object(path, "text-json")?,
        None => json!({}),
    };
    // The old CLI help used text/size. Keep existing style files usable.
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
    let mut body = Map::new();
    body.insert("text".into(), text_obj);
    if let Some(path) = &args.placement_json {
        body.insert(
            "placement".into(),
            read_json_object(path, "placement-json")?,
        );
    } else if args.layer_id.is_none() {
        let (x, y) = (args.x.unwrap_or(0.5), args.y.unwrap_or(0.5));
        if !(0.0..=1.0).contains(&x) || !(0.0..=1.0).contains(&y) {
            return Err(Error::new("usage", "文字位置须在 0 到 1 之间").into());
        }
        body.insert("placement".into(), json!({"x":x,"y":y}));
    }
    if let Some(layer_id) = args.layer_id {
        body.insert("layerId".into(), json!(layer_id));
    }
    if let Some(document_id) = args.document_id {
        body.insert("documentId".into(), json!(document_id));
    }
    let session = registered_scene::PaintSession::open(project, configured, args.if_revision)?;
    body.insert("patchStyle".into(), Value::Bool(true));
    let result = session.submit("text", body)?;
    Ok(json!({
        "project": session.id,
        "revision": result["revision"].as_u64().or(result["document"]["revision"].as_u64()).ok_or("缺少工程修订")?,
        "layerId": result["layerId"].as_str().ok_or("缺少文字层 ID")?,
        "textSaved": true
    }))
}
