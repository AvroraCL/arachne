//! A single revision covers all entries in a batch. Stream each PNG directly
//! into an unpublished ZIP, so a stale revision cannot leave a half-delivery.
use super::{json, Output, Result, Subcommand, Uuid, Value, Workbench};
use zip::ZipWriter;

#[derive(Subcommand)]
pub enum Drawing {
    /// 将 .psd 或 .ora 导入新画板，按文件扩展名识别格式，最大 512 MiB
    ImportLayered {
        #[arg(long)]
        from: std::path::PathBuf,
        /// 只打开文件内嵌的合成图，新建单层画板，保留原文件
        #[arg(long)]
        composite: bool,
        #[arg(long)]
        if_revision: u64,
    },
    /// 分层导出默认 sRGB 副本，PSD 和 ORA 支持画板原有 RGB 配置和 8 或 16 位深度
    ExportLayered {
        /// 默认 sRGB 兼容副本，document 嵌入画板原有 RGB 配置以保留宽色域
        #[arg(long, default_value = "srgb", value_parser = ["srgb", "document"])]
        color_space: String,
        /// 保留原尺寸、像素对齐的置入图层及其画板外内容。缩放、特效或变形层仍按画板裁切
        #[arg(long)]
        keep_placed: bool,
        /// 仅一个画板时可省略，使用 image layers 查询 ID
        #[arg(long)]
        document: Option<String>,
        #[arg(long)]
        if_revision: Option<u64>,
        #[command(flatten)]
        file: Output,
    },
    /// 导入静态 SVG，新建或放入指定画板，保留可编辑路径
    ImportSvg {
        #[arg(long)]
        from: std::path::PathBuf,
        #[arg(long)]
        document: Option<String>,
        #[arg(long)]
        if_revision: u64,
    },
    /// 将图层或整组复制到另一画板，保留可编辑结构
    CopyTo {
        #[arg(long)]
        document: String,
        #[arg(long)]
        target: String,
        #[arg(long, required = true, value_delimiter = ',')]
        layer: Vec<String>,
        #[arg(long)]
        if_revision: u64,
    },
    /// 将源画板置入目标画板，保持关联
    Place {
        #[arg(long)]
        document: String,
        #[arg(long)]
        target: String,
        #[arg(long)]
        if_revision: u64,
    },
    /// 查询多层 EXR 内本帧的物体和材质名称与 ID
    RenderIds {
        #[arg(long)]
        job: String,
    },
    /// 将已有渲染结果送至绘制，省略画板时新建，指定图层时替换
    Render {
        #[arg(long)]
        job: String,
        #[arg(long)]
        document: Option<String>,
        #[arg(long, requires = "document")]
        layer: Option<String>,
        /// 多层 EXR 通道，以逗号分隔。all 保留成图并放入全部辅助层。替换限单通道
        #[arg(long, value_delimiter=',', value_parser=["all","beauty","normal","depth","shadow","object","material"])]
        passes: Vec<String>,
        /// 按名称或本帧 ID 选物体，数字名称用 name: 前缀。可重复，最多共 64 个目标
        #[arg(long, conflicts_with_all = ["passes", "layer"])]
        object: Vec<String>,
        /// 按名称或本帧 ID 选材质，可重复，可与 --object 一起使用。见 image render-ids
        #[arg(long, conflicts_with_all = ["passes", "layer"])]
        material: Vec<String>,
        /// '#rrggbb'。单色用于全部目标，也可为每个目标重复指定，依次为物体、材质
        #[arg(long)]
        color: Vec<String>,
        /// 自动跟随后续完整单帧渲染
        #[arg(long)]
        link: bool,
        #[arg(long)]
        if_revision: u64,
    },
    /// 保留底图并取消关联
    UnlinkRender {
        #[arg(long)]
        document: String,
        #[arg(long)]
        layer: String,
        #[arg(long)]
        if_revision: u64,
    },
    /// 读取形状轮廓和锚点。坐标基于文档归一化网格，方向柄为相对位移
    Path {
        #[arg(long)]
        document: String,
        #[arg(long)]
        layer: String,
    },
    /// 修改节点。轮廓和序号从 0 开始，移动和方向柄使用绝对终点 --point U V
    Anchor {
        #[arg(long)]
        document: String,
        #[arg(long)]
        layer: String,
        #[arg(long, default_value_t = 0)]
        contour: u32,
        #[arg(long)]
        index: u32,
        #[arg(long,value_parser=["move","incoming","outgoing","smooth","corner","split","delete"])]
        edit: String,
        #[arg(long, num_args = 2, allow_negative_numbers = true)]
        point: Option<Vec<f64>>,
        #[arg(long)]
        if_revision: u64,
    },
    /// 两个闭合形状做布尔运算，差集按图层顺序下层减上层
    Boolean {
        #[arg(long)]
        document: String,
        #[arg(long, required = true, value_delimiter = ',')]
        layer: Vec<String>,
        #[arg(long,value_parser=["union","difference","intersect","xor"])]
        rule: String,
        #[arg(long)]
        if_revision: u64,
    },
    /// 导出可编辑的矢量路径，可重复 --layer 限定范围
    Svg {
        #[arg(long)]
        document: String,
        #[arg(long, value_delimiter = ',')]
        layer: Vec<String>,
        #[arg(long)]
        if_revision: Option<u64>,
        #[command(flatten)]
        file: Output,
    },
    /// 批量导出画板 PNG 到 ZIP，默认全部画板，--comps 同时包含图层复合
    ExportBatch {
        #[arg(long, value_delimiter = ',')]
        document: Vec<String>,
        #[arg(long)]
        comps: bool,
        #[arg(long)]
        if_revision: Option<u64>,
        #[command(flatten)]
        file: Output,
    },
    /// 保存、更新、应用或移除图层复合
    Comp {
        #[arg(long)]
        document: String,
        #[arg(long)]
        name: String,
        #[arg(long,value_parser=["save","update","apply","remove"])]
        action: String,
        #[arg(long)]
        if_revision: u64,
    },
}

fn post(service: &Workbench, id: &str, endpoint: &str, body: Value) -> Result<Value> {
    service.post(
        &format!("/api/projects/{id}/paint/{endpoint}"),
        serde_json::from_value(body)?,
    )
}

fn tint_request(
    body: &mut Value,
    objects: &[String],
    materials: &[String],
    colors: &[String],
) -> Result<()> {
    let count = objects.len() + materials.len();
    if count > 64 {
        return Err("每批最多选择 64 个物体和材质".into());
    }
    if count == 0 && !colors.is_empty() {
        return Err("请使用 --object 或 --material 选择上色区域".into());
    }
    if colors.len() > 1 && colors.len() != count {
        return Err("请指定一个共用颜色，或为每个物体和材质各指定一个颜色".into());
    }
    let mut picks = Vec::with_capacity(count);
    for (kind, values) in [("object", objects), ("material", materials)] {
        for value in values {
            picks.push(match value.parse::<u32>() {
                Ok(id) => json!({"kind":kind,"id":id}),
                Err(_) => json!({"kind":kind,"name":value.strip_prefix("name:").unwrap_or(value)}),
            });
        }
    }
    match picks.as_slice() {
        [] => (),
        [one] => body["pick"] = one.clone(),
        _ => body["picks"] = json!(picks),
    }
    match colors {
        [] => (),
        [one] => body["color"] = json!(one),
        _ => body["colors"] = json!(colors),
    }
    Ok(())
}

fn layered_format(path: &std::path::Path) -> Option<&'static str> {
    let extension = path.extension()?.to_str()?;
    ["psd", "ora"]
        .into_iter()
        .find(|format| extension.eq_ignore_ascii_case(format))
}

const LAYERED_EXTENSION: &str = "请使用 .psd 或 .ora 文件扩展名";

impl Drawing {
    pub(super) fn run(&self, service: &Workbench, id: &str) -> Result<Value> {
        let vector = |input| post(service, id, "image-vector", input);
        let command = |revision: u64, op: Value| -> Result<Value> {
            let saved = post(
                service,
                id,
                "commands?receipt=1",
                json!({"revision":revision,"operations":[op]}),
            )?;
            Ok(json!({"project":id,"revision":saved["revision"]}))
        };
        match self {
            Self::ImportLayered {
                from,
                if_revision,
                composite,
            } => {
                let format = layered_format(from).ok_or(LAYERED_EXTENSION)?;
                let name = from
                    .file_name()
                    .and_then(|n| n.to_str())
                    .ok_or("分层文件名无效")?;
                let metadata = std::fs::metadata(from)?;
                if !metadata.is_file() || !(1..=512 * 1024 * 1024).contains(&metadata.len()) {
                    return Err("请选择不超过 512 MiB 的非空分层图像文件".into());
                }
                let options = json!({"revision": if_revision, "format": format, "name": name, "composite":composite});
                let mut reply = service.upload_layered(id, std::fs::File::open(from)?, &options)?;
                let object = reply.as_object_mut().ok_or("分层导入回执无效")?;
                object.insert("project".into(), json!(id));
                object.insert("format".into(), json!(format));
                Ok(reply)
            }
            Self::ExportLayered {
                color_space,
                keep_placed,
                document,
                if_revision,
                file,
            } => {
                layered_format(&file.output).ok_or(LAYERED_EXTENSION)?;
                export(service, id, file, document.as_deref(), *if_revision, None, None, Some((color_space, *keep_placed)))
            }
            Self::ImportSvg {
                from,
                document,
                if_revision,
            } => {
                use std::io::Read;
                let mut svg = String::new();
                const LIMIT: u64 = 24 * 1024 * 1024;
                std::fs::File::open(from)?
                    .take(LIMIT + 1)
                    .read_to_string(&mut svg)?;
                if svg.len() as u64 > LIMIT {
                    return Err("SVG 不能超过 24 MiB".into());
                }
                let name = from
                    .file_name()
                    .and_then(|v| v.to_str())
                    .unwrap_or("图形.svg");
                let mut body =
                    json!({"action":"import","revision":if_revision,"name":name,"svg":svg});
                if let Some(id) = document {
                    body["documentId"] = json!(id);
                }
                vector(body)
            }
            Self::CopyTo {
                document,
                target,
                layer,
                if_revision,
            } => vector(json!({"action":"copy","documentId":document,
                "target":target,"layerIds":layer,"revision":if_revision})),
            Self::Place {
                document,
                target,
                if_revision,
            } => {
                let layer = Uuid::new_v4().to_string();
                let mut saved = command(
                    *if_revision,
                    json!({"op":"image","action":"placeDocument","documentId":document,
                    "target":target,"newLayerId":layer}),
                )?;
                saved["layer"] = json!(layer);
                Ok(saved)
            }
            Self::RenderIds { job } => post(
                service,
                id,
                "render-compose",
                json!({"jobId":job,"action":"labels"}),
            ),
            Self::Render {
                job,
                document,
                layer,
                passes,
                object,
                material,
                color,
                link,
                if_revision,
            } => {
                let mut body = json!({"jobId":job,"revision":if_revision});
                if let Some(doc) = document {
                    body["documentId"] = json!(doc);
                }
                if let Some(layer) = layer {
                    body["layerId"] = json!(layer);
                }
                tint_request(&mut body, object, material, color)?;
                if !passes.is_empty() {
                    body["passes"] = json!(passes);
                }
                if *link {
                    body["link"] = json!(true);
                }
                post(service, id, "render-to-image?receipt=1", body)
            }
            Self::UnlinkRender {
                document,
                layer,
                if_revision,
            } => command(
                *if_revision,
                json!({"op":"image",
                "action":"unlinkRender","documentId":document,"layerId":layer}),
            ),
            Self::Path { document, layer } => {
                vector(json!({"action":"path","documentId":document,"layerId":layer}))
            }
            Self::Anchor {
                document,
                layer,
                index,
                contour,
                edit,
                point,
                if_revision,
            } => {
                let needs_point = matches!(edit.as_str(), "move" | "incoming" | "outgoing");
                if needs_point != point.is_some() || point.iter().flatten().any(|v| !v.is_finite())
                {
                    return Err("仅移动锚点或调整方向柄需要 --point U V".into());
                }
                vector(
                    json!({"action":"anchor","documentId":document,"layerId":layer,"index":index,
                    "contour":contour,"edit":edit,"point":point,"revision":if_revision}),
                )
            }
            Self::Boolean {
                document,
                layer,
                rule,
                if_revision,
            } => vector(json!({"action":"boolean",
                "documentId":document,"layerIds":layer,"rule":rule,"revision":if_revision})),
            Self::Svg {
                document,
                layer,
                if_revision,
                file,
            } => {
                file.check()?;
                let mut body = json!({"action":"svg","documentId":document});
                if let Some(n) = if_revision {
                    body["revision"] = json!(n);
                }
                if !layer.is_empty() {
                    body["layerIds"] = json!(layer);
                }
                let result = vector(body)?;
                let svg = result["svg"].as_str().ok_or("没有可用的 SVG")?;
                file.write(svg.as_bytes())?;
                Ok(
                    json!({"project":id,"revision":result["revision"],"output":file.output,"bytes":svg.len()}),
                )
            }
            Self::ExportBatch {
                document,
                comps,
                if_revision,
                file,
            } => {
                file.check()?;
                let mut body = json!({"boards":document,"comps":comps});
                if let Some(n) = if_revision {
                    body["revision"] = json!(n);
                }
                let plan = post(service, id, "image-index", body)?;
                let entries = plan["files"].as_array().ok_or("缺少画板清单")?;
                let revision = plan["revision"].as_u64().ok_or("缺少工程修订号")?;
                let count = file.publish(|out| {
                    let mut zip = ZipWriter::new(out);
                    for entry in entries {
                        let name = entry["filename"].as_str().ok_or("缺少图片名称")?;
                        arachne_paint::board_archive::start_png(&mut zip, name)?;
                        let mut input =
                            json!({"documentId":entry["documentId"],"revision":revision});
                        if let Some(comp) = entry.get("comp") {
                            input["comp"] = comp.clone();
                        }
                        service.image_png_to(id, &input, &mut zip)?;
                    }
                    zip.finish()?;
                    Ok(entries.len())
                })?;
                Ok(json!({"project":id,"revision":revision,"output":file.output,"files":count}))
            }
            Self::Comp {
                document,
                name,
                action,
                if_revision,
            } => {
                let mut patch = json!({"name":name});
                if matches!(action.as_str(), "save" | "update") {
                    patch =
                        json!({"name":name,"visibility":true,"position":true,"appearance":true});
                }
                command(
                    *if_revision,
                    json!({"op":"image","documentId":document,
                   "action":format!("{action}Comp"),"patch":patch}),
                )
            }
        }
    }
}

pub(super) fn export(
    service: &Workbench,
    id: &str,
    file: &Output,
    document: Option<&str>,
    revision: Option<u64>,
    comp: Option<&str>,
    mask_layer: Option<&str>,
    layer_options: Option<(&str, bool)>,
) -> Result<Value> {
    file.check()?;
    let layered = layered_format(&file.output);
    if mask_layer.is_some() && !file.output.extension().is_some_and(|ext| ext.eq_ignore_ascii_case("png")) {
        return Err("单独导出图层蒙版请使用 .png 文件".into());
    }
    if layered.is_some() && comp.is_some() {
        return Err("图层复合仅支持导出 PNG，请移除 --comp 或改用 .png 文件".into());
    }
    let mut input = if let (Some(board), Some(n)) = (document, revision) {
        json!({"documentId":board,"revision":n})
    } else {
        let mut body = json!({"boards":document.into_iter().collect::<Vec<_>>()});
        if let Some(n) = revision {
            body["revision"] = json!(n);
        }
        let plan = post(service, id, "image-index", body)?;
        let [one] = plan["files"].as_array().ok_or("没有画板")?.as_slice() else {
            return Err("请用 --document 指定画板 ID".into());
        };
        json!({"documentId":one["documentId"],"revision":plan["revision"]})
    };
    if let Some(format) = layered {
        let (color_space, keep_placed) = layer_options.unwrap_or(("srgb", false));
        input["format"] = json!(format);
        if keep_placed {
            input["keepPlaced"] = json!(true);
        }
        if color_space != "srgb" {
            input["colorSpace"] = json!(color_space);
        }
        let (bytes, space, count) = file.publish(|out| service.image_layered_to(id, &input, out))?;
        return Ok(
            json!({"action":"image.export-layered","project":id,"revision":input["revision"],
            "documentId":input["documentId"],"format":format,"colorSpace":space,"keptPlaced":count,"output":file.output,"bytes":bytes}),
        );
    }
    if let Some(name) = comp {
        input["comp"] = json!(name);
    }
    if let Some(layer) = mask_layer {
        input["maskLayerId"] = json!(layer);
    }
    let bytes = file.publish(|out| service.image_png_to(id, &input, out))?;
    if let Some(layer) = mask_layer {
        return Ok(json!({"action":"image.export-mask","project":id,"revision":input["revision"],
            "documentId":input["documentId"],"layer":layer,"output":file.output,"bytes":bytes}));
    }
    Ok(
        json!({"action":"image.export","project":id,"revision":input["revision"],"output":file.output,"bytes":bytes}),
    )
}

#[cfg(test)]
mod tint_tests {
    use super::*;

    #[test]
    fn single_request_is_backward_compatible_and_batch_keeps_colors_in_order() {
        let ids = ["5".into()];
        let colors = ["#ffffff".into(), "#ee1122".into()];
        let mut one = json!({});
        tint_request(&mut one, &ids, &[], &colors[..1]).unwrap();
        assert_eq!(
            one,
            json!({"pick":{"kind":"object","id":5},"color":"#ffffff"})
        );
        let mut many = json!({});
        tint_request(&mut many, &ids, &["name:8".into()], &colors).unwrap();
        assert_eq!(
            many,
            json!({"picks":[{"kind":"object","id":5},{"kind":"material","name":"8"}],"colors":colors})
        );
        assert!(tint_request(&mut one, &ids, &[], &colors).is_err());
        assert!(tint_request(&mut one, &vec![String::new(); 65], &[], &[]).is_err());
    }
}
