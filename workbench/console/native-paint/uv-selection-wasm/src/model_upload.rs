//! Model import admission, shared with the HTTP session through WebAssembly.

#[path = "../../material_upload_budget.rs"]
mod budget;

use crate::document_command::is_editor_space;
use crate::gltf_input::filename_key;
fn model_limit() -> usize { crate::capacity::workbench_limit(1, 0) }
use crate::icc_upload::UPLOAD_LIMIT;
use crate::material_graph::working_space_label;
use serde::Deserialize;
use serde_json::{json, Value};
use std::collections::HashSet;

const MAX_ATTACHMENTS: usize = 24;
const MAX_MATERIAL_IMAGES: usize = 16;
const MULTIPART_OVERHEAD: usize = 64 * 1024;
// Up to 384 brush, mask and output files with UTF-8 filenames.
const MATERIAL_OVERHEAD: u64 = 512 * 1024;

#[derive(Clone, Copy, Deserialize, PartialEq)]
#[serde(rename_all = "lowercase")]
enum Format {
    Glb,
    Gltf,
    Obj,
}

impl Format {
    fn label(self) -> &'static str {
        match self {
            Self::Glb => "GLB",
            Self::Gltf => "glTF",
            Self::Obj => "OBJ",
        }
    }

    fn suffix(self) -> &'static str {
        match self {
            Self::Glb => "glb",
            Self::Gltf => "gltf",
            Self::Obj => "obj",
        }
    }

    fn size_error(self) -> String {
        if self == Self::Glb {
            format!("本机 GLB 导入上限为 {} MiB", model_limit() >> 20)
        } else {
            format!("{} 和配套文件合计不能超过 {} MiB", self.label(), model_limit() >> 20)
        }
    }
}

#[derive(Deserialize)]
#[serde(
    tag = "operation",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
enum Request {
    Options {
        format: Format,
        content_type: Option<String>,
        name: Option<String>,
        material: Option<String>,
        textures: Option<String>,
        up_axis: Option<String>,
    },
    Files {
        format: Format,
        models: Vec<Option<Upload>>,
        attachments: Vec<Option<Upload>>,
    },
    MaterialOptions {
        content_type: Option<String>,
        revision: Option<String>,
    },
    MaterialFiles {
        #[serde(default)]
        layered: bool,
        images: Vec<Option<Upload>>,
    },
    PhotoOptions {
        open: bool,
        input_format: Value,
        has_name: bool,
        has_data: bool,
        #[serde(default)]
        target_exists: bool,
        #[serde(default)]
        pixel_size: Value,
        #[serde(default)]
        source: serde_json::Map<String, Value>,
    },
}

#[derive(Deserialize)]
struct Upload {
    name: String,
    bytes: u64,
}

fn error(message: impl serde::Serialize, status: u16) -> Value {
    json!({"error":message,"status":status})
}

fn decimal(value: &str) -> Option<u64> {
    if value.is_empty()
        || (value != "0" && value.starts_with('0'))
        || !value.bytes().all(|byte| byte.is_ascii_digit())
    {
        return None;
    }
    value
        .parse::<u64>()
        .ok()
        .filter(|n| *n <= 9_007_199_254_740_991)
}

fn multipart(content_type: Option<&str>) -> bool {
    content_type.is_some_and(|mime| mime.starts_with("multipart/form-data;"))
}

fn options(
    format: Format,
    content_type: Option<&str>,
    name: Option<&str>,
    material: Option<&str>,
    textures: Option<&str>,
    up_axis: Option<&str>,
) -> Value {
    let accepted = if format == Format::Glb {
        content_type == Some("model/gltf-binary")
    } else {
        multipart(content_type)
    };
    if !accepted {
        return error(
            match format {
                Format::Glb => "请选择 GLB 模型",
                Format::Gltf => "请选择 glTF 及配套文件",
                Format::Obj => "请选择 OBJ 及配套文件",
            },
            415,
        );
    }

    let name = name
        .map(|name| name.trim_matches(is_editor_space))
        .filter(|name| !name.is_empty())
        .unwrap_or("导入模型 · PBR 涂装");
    if name.encode_utf16().count() > 100 {
        return error("工程名称不能超过 100 字", 400);
    }

    let material = match material {
        Some(value) if format == Format::Obj => {
            if value.trim_matches(is_editor_space).is_empty() || value.encode_utf16().count() > 250
            {
                return error("OBJ 材质名称无效", 400);
            }
            json!(value)
        }
        Some("default") => json!("default"),
        Some(value) if value.starts_with("name:") => {
            let label = &value["name:".len()..];
            if label.trim_matches(is_editor_space).is_empty()
                || label.chars().any(char::is_control)
                || label.encode_utf16().count() > 250
            {
                return error("glTF 材质名称无效，请指定名称或使用材质编号", 400);
            }
            json!({"name":label})
        }
        Some(value) => match decimal(value) {
            Some(value) => json!(value),
            None => return error("glTF 材质编号无效", 400),
        },
        None => Value::Null,
    };
    let up_axis = up_axis.unwrap_or("y");
    let textures = textures.unwrap_or("preserve");
    if format == Format::Obj && !matches!(up_axis, "y" | "z")
        || !matches!(textures, "preserve" | "blank")
    {
        return error(
            if format == Format::Obj {
                "请选择有效的 OBJ 导入设置"
            } else {
                "请选择有效的源贴图导入方式"
            },
            400,
        );
    }
    let multipart = format != Format::Glb;
    json!({
        "name":name, "material":material, "upAxis":up_axis, "preserveTextures":textures == "preserve",
        "maxBytes":model_limit() + if multipart { MULTIPART_OVERHEAD } else { 0 },
        "sizeError":format.size_error(), "attachmentLimit":MAX_ATTACHMENTS,
        "formatError":format!("{} 上传数据不完整，请重新选择文件",format.label())
    })
}

fn extension(name: &str) -> String {
    name.rsplit_once('.')
        .map(|(_, ext)| ext.to_ascii_lowercase())
        .unwrap_or_default()
}

fn files(format: Format, models: &[Option<Upload>], attachments: &[Option<Upload>]) -> Value {
    let [Some(model)] = models else {
        return error(format!("请选择一个 {} 模型", format.label()), 400);
    };
    if extension(&model.name) != format.suffix() {
        return error(format!("请选择一个 {} 模型", format.label()), 400);
    }
    let dependency = if format == Format::Obj { "mtl" } else { "bin" };
    if attachments.len() > MAX_ATTACHMENTS
        || attachments.iter().any(|entry| {
            entry.as_ref().is_none_or(|file| {
                let ext = extension(&file.name);
                file.name.encode_utf16().count() > 250
                    || !(ext == dependency
                        || matches!(ext.as_str(), "png" | "jpg" | "jpeg" | "webp"))
            })
        })
    {
        return error(
            format!(
                "最多选择 {MAX_ATTACHMENTS} 个 {}、PNG、JPEG 或 WebP 配套文件",
                dependency.to_ascii_uppercase()
            ),
            400,
        );
    }
    let mut locations = Vec::with_capacity(attachments.len());
    let attachments = attachments.iter().flatten();
    let size = attachments
        .clone()
        .fold(model.bytes, |total, file| total.saturating_add(file.bytes));
    if size > model_limit() as u64 {
        return error(format.size_error(), 413);
    }
    let mut names = HashSet::new();
    for (index, file) in attachments.enumerate() {
        if format == Format::Obj && !names.insert(filename_key(&file.name)) {
            return error(format!("配套文件中有重名项：{}", file.name), 400);
        }
        locations.push(json!({"name":file.name,"file":format!("attachment-{index}")}));
    }
    json!({"input":format!("incoming.{}", format.suffix()),"attachments":locations})
}

fn material_options(content_type: Option<&str>, revision: Option<&str>) -> Value {
    if !multipart(content_type) {
        return error("请选择材质贴图文件", 415);
    }
    let Some(revision) = revision.and_then(decimal) else {
        return error("工程修订无效", 400);
    };
    json!({
        "revision":revision, "maxBytes":budget::batch() + MATERIAL_OVERHEAD,
        "sizeError":budget::batch_error(),
        "formatError":"贴图上传数据不完整，请重新选择文件",
        "fileLimit":MAX_MATERIAL_IMAGES,
    })
}

fn material_files(images: &[Option<Upload>], layered: bool) -> Value {
    if images.is_empty()
        || images.len() > if layered { 3 * 16 * 8 } else { MAX_MATERIAL_IMAGES }
        || images.iter().any(|image| {
            image.as_ref().is_none_or(|image| {
                image.bytes == 0
                    || image.name.encode_utf16().count() > 250
                    || !matches!(
                        extension(&image.name).as_str(),
                        "png" | "jpg" | "jpeg" | "webp" | "tga"
                    )
            })
        })
    {
        return error("请选择 1–16 张 PNG、JPEG、WebP 或 TGA 贴图", 400);
    }
    let files = images.iter().flatten();
    let mut total = 0_u64;
    for image in files.clone() {
        if image.bytes > budget::source(extension(&image.name) == "png") {
            return error(budget::source_error(), 413);
        }
        total = total.saturating_add(image.bytes);
    }
    if total > budget::batch() {
        return error(budget::batch_error(), 413);
    }
    json!(files
        .enumerate()
        .map(|(i, image)| json!({
            "name":image.name, "source":format!("source-{i}"), "destination":format!("map-{i}.png"),
        }))
        .collect::<Vec<_>>())
}

fn photo_options(
    open: bool,
    input_format: &Value,
    has_name: bool,
    has_data: bool,
    target_exists: bool,
    pixel_size: &Value,
    source: &serde_json::Map<String, Value>,
) -> Value {
    let format = input_format.as_str().unwrap_or("");
    let standard_photo = matches!(format, "jpeg" | "webp" | "tiff");
    let usable = has_name && has_data;
    let valid_space = |value: &Value| {
        value
            .as_str()
            .is_some_and(|space| working_space_label(space).is_some())
    };
    if open {
        let working = source.get("working");
        let valid_working = working.is_some_and(|value| value == "auto" || valid_space(value));
        if !usable || !(format == "png" || standard_photo) || !valid_working {
            return error("图片格式或文档颜色空间无效", 400);
        }
        let profile = source.get("profileLength");
        if source
            .get("space")
            .is_some_and(|space| !valid_space(space) || space == "linear" || profile.is_some())
        {
            return error("请选择一种源配置", 400);
        }
        if profile.is_some_and(|length| {
            length
                .as_u64()
                .is_none_or(|n| n > (UPLOAD_LIMIT.div_ceil(3) * 4) as u64)
        }) {
            return error("源 ICC 配置无效", 400);
        }
    } else if !usable || !standard_photo || !target_exists || !pixel_size.is_boolean() {
        return error("请选择图像文档以及有效的 JPEG、WebP 或 TIFF 图片", 400);
    }
    json!({"fileName":format!("{}.{format}", if open { "image" } else { "photo" }),"maxBytes":UPLOAD_LIMIT})
}

pub(super) fn process(bytes: &[u8]) -> Value {
    match serde_json::from_slice::<Request>(bytes) {
        Ok(Request::Options {
            format,
            content_type,
            name,
            material,
            textures,
            up_axis,
        }) => options(
            format,
            content_type.as_deref(),
            name.as_deref(),
            material.as_deref(),
            textures.as_deref(),
            up_axis.as_deref(),
        ),
        Ok(Request::Files {
            format,
            models,
            attachments,
        }) => files(format, &models, &attachments),
        Ok(Request::MaterialOptions {
            content_type,
            revision,
        }) => material_options(content_type.as_deref(), revision.as_deref()),
        Ok(Request::MaterialFiles { images, layered }) => material_files(&images, layered),
        Ok(Request::PhotoOptions {
            open,
            input_format,
            has_name,
            has_data,
            target_exists,
            pixel_size,
            source,
        }) => photo_options(
            open,
            &input_format,
            has_name,
            has_data,
            target_exists,
            &pixel_size,
            &source,
        ),
        Err(_) => error("模型上传请求无效", 400),
    }
}
