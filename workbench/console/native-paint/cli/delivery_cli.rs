//! Headless delivery uses the same project transactions and frozen bakes as the UI.
use super::{access, local_workbench::Workbench, location, registered_scene, render_cli, Access};
use clap::{Args, Subcommand};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{fs, io::{self, Write}, path::{Path, PathBuf}};
use uuid::Uuid;

#[path = "drawing_cli.rs"]
mod drawing_cli;

type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;

#[derive(Args)]
pub struct Output {
    #[arg(long)]
    pub(super) output: PathBuf,
    /// 允许覆盖已有文件
    #[arg(long)]
    pub(super) replace: bool,
}
impl Output {
    fn check(&self) -> Result<()> {
        if !self.replace && self.output.try_exists()? {
            return Err(super::output_exists(&self.output).into());
        }
        Ok(())
    }
    fn write(&self, bytes: &[u8]) -> Result<()> {
        self.publish(|file| Ok(file.write_all(bytes)?))
    }
    pub(super) fn publish<T>(&self, write: impl FnOnce(&mut fs::File) -> Result<T>) -> Result<T> {
        let parent = self.output.parent().ok_or("输出路径无效")?;
        fs::create_dir_all(parent)?;
        let temp = parent.join(format!(".arachne-{}.tmp", Uuid::new_v4()));
        let mut file = fs::File::create_new(&temp)?;
        let result = (|| -> Result<T> {
            let output = write(&mut file)?;
            file.sync_all()?;
            drop(file);
            if self.replace {
                fs::rename(&temp, &self.output)?;
            } else {
                self.publish_new(&temp, fs::hard_link(&temp, &self.output))?;
            }
            Ok(output)
        })();
        let _ = fs::remove_file(&temp);
        result
    }

    fn publish_new(&self, temp: &Path, linked: io::Result<()>) -> Result<()> {
        match linked {
            Ok(()) => return Ok(()),
            Err(error) if error.kind() == io::ErrorKind::AlreadyExists => {
                return Err(super::output_exists(&self.output).into());
            }
            // Removable and network volumes may permit ordinary files only.
            Err(_) => {}
        }
        let mut source = fs::File::open(temp)?;
        let mut target = fs::File::create_new(&self.output)?;
        let result = io::copy(&mut source, &mut target).and_then(|_| target.sync_all());
        if result.is_err() {
            drop(target);
            let _ = fs::remove_file(&self.output);
        }
        Ok(result?)
    }
}

#[test]
fn delivery_without_hard_links_still_refuses_to_replace_a_competing_output() {
    let root = std::env::temp_dir().join(format!("arachne-volume-{}", Uuid::new_v4()));
    fs::create_dir(&root).unwrap();
    let temp = root.join("staged");
    fs::write(&temp, b"first").unwrap();
    let output = Output { output: root.join("result.png"), replace: false };
    let publish = || output.publish_new(&temp, Err(io::ErrorKind::Unsupported.into()));
    publish().unwrap();
    fs::write(&temp, b"second").unwrap();
    assert!(publish().is_err());
    assert_eq!(fs::read(&output.output).unwrap(), b"first");
    fs::remove_dir_all(root).unwrap();
}

#[derive(Subcommand)]
pub enum Export {
    /// 导出 GLB，自动生成并确认指定修订的预览，纯色通道使用材质参数
    Glb {
        #[command(flatten)]
        file: Output,
        /// 贴图边长上限，支持 512、1024、2048、4096、8192
        #[arg(long, alias = "texture-size", default_value_t = 4096)]
        size: u32,
        #[arg(long)]
        if_revision: Option<u64>,
        /// 每个后台任务的最长等待秒数
        #[arg(long, default_value_t = 600)]
        timeout: u64,
    },
}

pub fn export(project: Option<&str>, configured: Option<PathBuf>, args: Export) -> Result<Value> {
    let Export::Glb {
        file,
        size,
        if_revision,
        timeout,
    } = args;
    file.check()?;
    if !matches!(size, 512 | 1024 | 2048 | 4096 | 8192) {
        return Err("贴图尺寸须为 512、1024、2048、4096 或 8192".into());
    }
    let (service, id, _) = registered_scene::desktop_workbench(project, configured)?;
    let root = format!("/api/projects/{id}");
    let doc = service.request(&root, None)?;
    let revision = doc["revision"].as_u64().ok_or("缺少修订号")?;
    if if_revision.is_some_and(|r| r != revision) {
        return Err("工程修订已变化".into());
    }
    let run = |op: &str, mut body: Value| -> Result<Value> {
        body["revision"] = json!(revision);
        body["requestId"] = json!(Uuid::new_v4().to_string());
        let reply = service.post(&format!("{root}/paint/{op}"), serde_json::from_value(body)?)?;
        let job = render_cli::wait_for_job(
            &service,
            &id,
            reply["id"].as_str().ok_or("缺少任务编号")?,
            timeout,
        )?;
        if job["status"] != "completed" {
            return Err(job["error"]
                .as_str()
                .unwrap_or("交付任务未完成")
                .to_owned()
                .into());
        }
        Ok(job)
    };
    let preview = run("preview", json!({}))?;
    let job = run(
        "export-glb",
        json!({"confirmed":true,"previewId":preview["id"],"textureSize":size}),
    )?;
    if job["textureSize"].as_u64().unwrap_or(4096) != u64::from(size) {
        return Err("工作台不支持指定贴图尺寸，请更新工作台".into());
    }
    let route = job["glbUrl"].as_str().ok_or("缺少 GLB 文件")?;
    let (bytes, digest) = service.stream_file(route, |reader| {
        let mut header = [0u8; 12];
        reader.read_exact(&mut header)?;
        if &header[..8] != b"glTF\x02\x00\x00\x00" {
            return Err("无效的 GLB 文件头".into());
        }
        let size = u32::from_le_bytes(header[8..].try_into()?) as u64;
        file.publish(|out| {
            let mut hash = Sha256::new();
            hash.update(header);
            out.write_all(&header)?;
            let mut count = header.len() as u64;
            let mut buf = vec![0u8; 256 * 1024];
            loop {
                let n = reader.read(&mut buf)?;
                if n == 0 {
                    break;
                }
                count += n as u64;
                if count > size {
                    return Err("GLB 长度超出声明".into());
                }
                hash.update(&buf[..n]);
                out.write_all(&buf[..n])?;
            }
            let digest = arachne_paint::file_hash::digest_hex(&hash.finalize());
            if count != size || job["glbSha256"] != digest {
                return Err("GLB 文件校验失败".into());
            }
            Ok((count, digest))
        })
    })?;
    let mut receipt = json!({"action":"export.glb","project":id,"revision":revision,"output":file.output,
        "bytes":bytes,"sha256":digest,"textureSize":size,"reusedTextureSets":preview["reusedTextureSets"]});
    if let Some(atlases) = job.get("udimAtlases").filter(|v| v.is_array()) {
        receipt["udimAtlases"] = atlases.clone();
    }
    Ok(receipt)
}

#[derive(Subcommand)]
pub enum Image {
    #[command(flatten)]
    Drawing(drawing_cli::Drawing),
    /// 新建二维绘制工程
    Create {
        #[arg(long)]
        name: String,
        #[arg(long,default_value_t=2048,value_parser=clap::value_parser!(u32).range(1..=4096))]
        width: u32,
        #[arg(long,default_value_t=2048,value_parser=clap::value_parser!(u32).range(1..=4096))]
        height: u32,
    },
    /// 查询文档和图层 ID
    Layers,
    /// 精简列出直接或经内嵌对象引用此图像的材质通道
    Users {
        #[arg(long)]
        document: String,
    },
    /// 仅让指定纹理集的单个通道使用独立副本，保留整个内嵌层级
    Fork {
        #[arg(long)]
        document: String,
        #[arg(long)]
        slot: String,
        #[arg(long)]
        layer: String,
        #[arg(long)]
        channel: String,
        #[arg(long)]
        if_revision: u64,
    },
    /// 新增像素图层
    AddLayer {
        #[arg(long)]
        document: Option<String>,
        #[arg(long)]
        name: String,
        #[arg(long)]
        if_revision: u64,
    },
    /// 批量提交 JSON 笔触，重试请保持文件和起始修订不变
    #[command(alias = "strokes")]
    Stroke {
        #[arg(long)]
        document: Option<String>,
        #[arg(long)]
        layer: Option<String>,
        #[arg(long)]
        from: PathBuf,
        #[arg(long)]
        if_revision: u64,
    },
    /// 默认导出合成 PNG。输出 .psd 或 .ora 时改为分层 sRGB 副本，保留 16 位画板精度
    Export {
        /// 仅适用 PNG，导出指定图层复合，保持画板不变
        #[arg(long)]
        comp: Option<String>,
        /// 将指定图层的蒙版单独导出为灰度 PNG（含浓度和羽化）
        #[arg(long, conflicts_with = "comp", value_name = "LAYER_ID")]
        mask_layer: Option<String>,
        #[arg(long)]
        document: Option<String>,
        #[arg(long)]
        if_revision: Option<u64>,
        #[command(flatten)]
        file: Output,
    },
}

fn summary(doc: &Value) -> Result<Value> {
    let documents = doc["paint"]["imageDocuments"]
        .as_object()
        .ok_or("没有二维文档")?;
    let rows=documents.iter().map(|(id,d)|{
        let layers=d["layers"].as_array().into_iter().flatten().map(|l|json!({"id":l["id"],"name":l["name"],"kind":l["kind"],"visible":l["visible"]})).collect::<Vec<_>>();
        json!({"id":id,"name":d["name"],"width":d["width"],"height":d["height"],"layers":layers})
    }).collect::<Vec<_>>();
    Ok(
        json!({"action":"image.layers","project":doc["id"],"revision":doc["revision"],"documents":rows}),
    )
}

#[derive(serde::Deserialize)]
#[serde(deny_unknown_fields)]
struct Brush {
    #[serde(alias = "points")]
    stamps: Vec<Vec<f64>>,
    radius: f64,
    color: String,
    hardness: Option<f64>,
    opacity: Option<f64>,
    flow: Option<f64>,
    spacing: Option<f64>,
    #[serde(default)]
    erase: bool,
}
fn strokes(input: &[u8], image: &Value, document: &str, layer: &str) -> Result<Vec<Value>> {
    let request: Value = serde_json::from_slice(input)?;
    let brushes: Vec<Brush> =
        serde_json::from_value(request.get("strokes").cloned().unwrap_or(request))?;
    if brushes.is_empty() {
        return Err("没有笔触".into());
    }
    let width = image["width"].as_f64().ok_or("缺少画布宽度")?;
    let height = image["height"].as_f64().ok_or("缺少画布高度")?;
    let [left, top, w, h] = if image["frame"].is_null() {
        [
            ((4096. - width) / 2.).floor(),
            ((4096. - height) / 2.).floor(),
            width,
            height,
        ]
    } else {
        serde_json::from_value(image["frame"].clone())?
    };
    // Coordinates are relative to the visible frame, including resized and cropped canvases.
    let mut operations = Vec::with_capacity(brushes.len());
    for mut b in brushes {
        let radius = b.radius * w / width / 4096.;
        let flow = b.flow.unwrap_or(1.);
        let spacing = b.spacing.unwrap_or(0.18);
        if !(1.0 / 4096.0..=0.125).contains(&radius)
            || ![b.hardness, b.opacity]
                .into_iter()
                .flatten()
                .all(|v| (0.0..=1.0).contains(&v))
            || !(0.01..=1.0).contains(&flow)
            || !(0.05..=2.0).contains(&spacing)
        {
            return Err("笔刷半径、硬度、不透明度、流量或间距超出范围".into());
        }
        if !(1..=2048).contains(&b.stamps.len())
            || b.color.len() != 7
            || !b.color.starts_with('#')
            || !b.color[1..].bytes().all(|c| c.is_ascii_hexdigit())
        {
            return Err("每笔需要 1–2048 个点和 #RRGGBB 颜色".into());
        }
        for p in &mut b.stamps {
            if !(2..=3).contains(&p.len()) || !p.iter().all(|v| (0.0..=1.0).contains(v)) {
                return Err("点应为 [x,y] 或 [x,y,压力]，取值 0–1".into());
            }
            p[0] = (left + p[0] * w) / 4096.;
            p[1] = (top + p[1] * h) / 4096.;
        }
        operations.push(json!({
            "op":"image","documentId":document,"action":"stroke","target":"pixels","layerId":layer,
            "stroke":{"uv":true,"stamps":b.stamps,"radius":radius,"color":b.color,
                "hardness":b.hardness.unwrap_or(0.8),"opacity":b.opacity.unwrap_or(1.),
                "flow":flow,"spacing":spacing,"erase":b.erase}
        }));
    }
    Ok(operations)
}

pub fn image(project: Option<&str>, configured: Option<PathBuf>, args: Image) -> Result<Value> {
    if let Image::Create {
        name,
        width,
        height,
    } = args
    {
        if project.is_some() {
            return Err("新建画布无需指定 --project".into());
        }
        let (data, _) = location(None, configured, true)?;
        let Access::Desktop(owner) = access(&data)? else {
            return Err("请先启动工作台服务".into());
        };
        let service = Workbench::from_url(&owner.url)?;
        let body = json!({"workflowType":"pbr_paint","projectTemplate":"drawing","name":name,"canvas":{"width":width,"height":height}});
        return summary(&service.post("/api/projects", serde_json::from_value(body)?)?);
    }
    let (service, id, _) = registered_scene::desktop_workbench(project, configured)?;
    let root = format!("/api/projects/{id}");
    // Query the same dependency graph as the properties panel. Do not fetch
    // megabytes of layer/stroke data to find a single binding.
    match &args {
        Image::Drawing(cmd) => return cmd.run(&service,&id),
        Image::Layers => return service.post(&format!("{root}/paint/image-index"),Default::default()),
        Image::Export { file,document,if_revision,comp,mask_layer } =>
            return drawing_cli::export(&service,&id,file,document.as_deref(),*if_revision,comp.as_deref(),mask_layer.as_deref(),"srgb"),
        Image::Users { document } => {
            let input = json!({"documentId":document});
            return Ok(service.post(
                &format!("{root}/paint/image-users"),
                serde_json::from_value(input)?,
            )?);
        }
        Image::Fork { document, slot, layer, channel, if_revision } => {
            let copy = Uuid::new_v4().to_string();
            let input = json!({"revision":if_revision,"operations":[{
                "op":"image","action":"forkBinding","documentId":document,
                "slot":slot,"materialLayerId":layer,"channel":channel,"newDocumentId":copy
            }]});
            let saved = service.post(
                &format!("{root}/paint/commands?receipt=1"),
                serde_json::from_value(input)?,
            )?;
            return Ok(json!({"action":"image.fork","project":id,
                "revision":saved["revision"],"document":copy}));
        }
        _ => {}
    }
    let doc = service.request(&root, None)?;
    let revision = doc["revision"].as_u64().ok_or("缺少工程修订号")?;
    let requested = match &args {
        Image::Stroke { document, .. }
        | Image::AddLayer { document, .. } => document,
        _ => unreachable!(),
    };
    let docs = doc["paint"]["imageDocuments"]
        .as_object()
        .ok_or("没有图像文档")?;
    let document = requested
        .as_ref()
        .or_else(|| (docs.len() == 1).then(|| docs.keys().next().unwrap()))
        .ok_or("请用 --document 指定文档 ID")?;
    let image = docs.get(document).ok_or("找不到指定文档")?;
    let route = format!("{root}/paint/commands?receipt=1");
    match args {
        Image::AddLayer {
            ref name,
            if_revision,
            ..
        } => {
            let layer = Uuid::new_v4().to_string();
            let body = json!({"revision":if_revision,"operations":[{"op":"image","action":"addLayer","kind":"pixel","documentId":document,"layerId":layer,"patch":{"name":name}}]});
            let saved = service.post(&route, serde_json::from_value(body)?)?;
            Ok(
                json!({"action":"image.add-layer","project":id,"revision":saved["revision"],"layer":layer}),
            )
        }
        Image::Stroke {
            ref from,
            ref layer,
            if_revision,
            ..
        } => {
            let layers = image["layers"].as_array().ok_or("没有图层")?;
            let target = layer
                .as_deref()
                .or_else(|| {
                    if layers.len() == 1 {
                        layers[0]["id"].as_str()
                    } else {
                        None
                    }
                })
                .ok_or("请用 --layer 指定像素图层 ID")?;
            if !layers.iter().any(|l| l["id"] == target) {
                return Err("图层不存在".into());
            }
            let ops = strokes(&fs::read(from)?, image, document, target)?;
            let key = Sha256::digest(serde_json::to_vec(&(&id, if_revision, &ops))?);
            let mut next = if_revision;
            let mut skipped = 0;
            for (index, batch) in ops.chunks(64).enumerate() {
                let hash = Sha256::new()
                    .chain_update(key)
                    .chain_update((index as u64).to_be_bytes())
                    .finalize();
                let request = Uuid::from_slice(&hash[..16])?.to_string();
                if next < revision {
                    // Skip only our exact committed prefix, never infer success from a revision alone.
                    if !doc["strokeSaveReceipts"].as_array().is_some_and(|rows| {
                        rows.iter()
                            .any(|r| r["id"] == request && r["revision"] == next + 1)
                    }) {
                        return Err("修订有其他改动或回执已过期，已停止，请核对图层".into());
                    }
                    skipped += batch.len();
                } else {
                    let body =
                        json!({"revision":next,"operations":batch,"strokeRequestId":request});
                    let saved = service.post(&route, serde_json::from_value(body)?)?;
                    if saved["revision"] != next + 1 {
                        return Err("提交后工程已变化，请核对图层".into());
                    }
                }
                next += 1;
            }
            if next < revision {
                return Err("笔触已提交，之后还有其他修改，请核对图层".into());
            }
            Ok(
                json!({"action":"image.stroke","project":id,"revision":next,"strokes":ops.len(),"skipped":skipped,"layer":target}),
            )
        }
        _ => unreachable!(),
    }
}
