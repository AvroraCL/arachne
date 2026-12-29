//! Direct import shares the workbench's validator and registration transaction.
use super::{access, local_workbench::Workbench, location, multipart, registered_scene, Access};
use serde_json::{json, Value};
use std::{fs, path::PathBuf};

type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;

#[derive(clap::Args)]
pub struct Options {
    /// .arcd / .zip / .obj / .glb / .gltf
    file: PathBuf,
    /// 显式指定 MTL、BIN 或图片，可重复。不会自动读取模型引用的文件
    #[arg(long)]
    attachment: Vec<PathBuf>,
    /// 指定涂装槽，OBJ 用材质名，glTF/GLB 用原名、从 0 起的编号或 default
    #[arg(long)]
    material: Option<String>,
    /// 按材质原名选择，包括纯数字和 default 等名称
    #[arg(long, conflicts_with = "material")]
    material_name: Option<String>,
    /// OBJ 向上轴，默认 y
    #[arg(long, value_parser=["y","z"])]
    up: Option<String>,
    /// 不载入源贴图，仍保留材质槽
    #[arg(long)]
    no_textures: bool,
    /// 无底色贴图的材质按周期平铺超界 UV，UDIM 请勿启用
    #[arg(long)]
    repeat_uv: bool,
}

pub fn run(opts: Options, configured: Option<PathBuf>) -> Result<Value> {
    let format = opts
        .file
        .extension()
        .and_then(|v| v.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    if !matches!(format.as_str(), "obj" | "glb" | "gltf") {
        if opts.material.is_some()
            || opts.material_name.is_some()
            || opts.up.is_some()
            || opts.no_textures
            || opts.repeat_uv
            || !opts.attachment.is_empty()
        {
            return Err("模型导入参数仅用于 OBJ、GLB 和 glTF".into());
        }
        return registered_scene::open(&opts.file, configured);
    }
    if format != "obj" && opts.up.is_some() {
        return Err("--up 仅用于 OBJ".into());
    }
    if format == "glb" && !opts.attachment.is_empty() {
        return Err("GLB 请单独打开".into());
    }
    let name = opts
        .file
        .file_stem()
        .and_then(|v| v.to_str())
        .ok_or("无效文件名")?;
    let bare = format == "obj" && opts.attachment.is_empty();
    let mut query = vec![
        ("name", name),
        ("receipt", "1"),
        (
            "textures",
            if bare || opts.no_textures {
                "blank"
            } else {
                "preserve"
            },
        ),
    ];
    let named;
    if let Some(slot) = opts.material_name.as_deref().or(opts.material.as_deref()) {
        // Preserve the upload protocol for old index/default selectors and all OBJ names.
        let selector = if format != "obj"
            && (opts.material_name.is_some()
                || (slot != "default" && !slot.bytes().all(|b| b.is_ascii_digit())))
        {
            named = format!("name:{slot}");
            &named
        } else {
            slot
        };
        query.push(("material", selector));
    }
    if let Some(up) = opts.up.as_deref() {
        query.push(("up", up));
    }
    if opts.repeat_uv {
        query.push(("repeatUV", "1"));
    }
    let mut files = vec![("model", opts.file.clone())];
    files.extend(opts.attachment.into_iter().map(|p| ("attachment", p)));
    for (_, path) in &mut files {
        if !path.is_file() {
            return Err(format!("请选择普通文件：{}", path.display()).into());
        }
        *path = std::path::absolute(&*path)?;
    }
    let (data, _) = location(None, configured, true)?;
    fs::create_dir_all(data.join("projects"))?;
    let data = data.canonicalize()?;
    let owner = access(&data)?;
    let root = files[0]
        .1
        .parent()
        .filter(|_| format == "gltf")
        .map(|p| p.to_owned());
    let doc = match &owner {
        Access::Desktop(lock) => {
            let service = Workbench::from_url(&lock.url)?;
            if format == "glb" {
                service.upload_model(
                    "model",
                    &query,
                    "model/gltf-binary",
                    fs::File::open(&opts.file)?,
                )?
            } else {
                let (boundary, stream) = multipart::encode_in(files, root.as_deref())?;
                service.upload_model(
                    &format,
                    &query,
                    &format!("multipart/form-data; boundary={boundary}"),
                    stream,
                )?
            }
        }
        Access::Offline(_) => {
            let params: std::collections::BTreeMap<_, _> = query.into_iter().collect();
            let names: Vec<_> = files
                .iter()
                .skip(1)
                .map(|(_, path)| {
                    root.as_deref()
                        .and_then(|dir| multipart::relative_name(path, dir))
                })
                .collect();
            let paths: Vec<_> = files.into_iter().map(|(_, p)| p).collect();
            registered_scene::offline(
                &data,
                &json!({"modelImport":{"format":format,"params":params,"paths":paths,"names":names}}),
            )?
        }
    };
    let mut reply = registered_scene::opened(&doc, &owner);
    reply["import"] = json!({"format":format,"material":doc["source"]["material"],"repeatUV":opts.repeat_uv,"generatedUV":doc["generatedUV"],"meshes":doc["meshes"]});
    if doc["generatedUV"] == true {
        reply["import"]["hint"] = json!("源文件无 UV，已自动展开并打包，未套用源图片");
    } else if bare && !opts.no_textures {
        reply["import"]["hint"] =
            json!("仅导入 OBJ。需要源材质时请用 --attachment 指定 MTL 和图片");
    }
    Ok(reply)
}
