//! Model import admission, shared with the HTTP session through WebAssembly.

use crate::document_command::is_editor_space;
use crate::gltf_input::{filename_key, MAX_MODEL_BYTES};
use serde::Deserialize;
use serde_json::{json, Value};
use std::collections::HashSet;

const MAX_ATTACHMENTS: usize = 24;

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
            "GLB 不能超过 128 MiB".into()
        } else {
            format!("{} 和配套文件合计不能超过 128 MiB", self.label())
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
}

#[derive(Deserialize)]
struct Upload {
    name: String,
    bytes: u64,
}

fn error(message: impl serde::Serialize, status: u16) -> Value {
    json!({"error":message,"status":status})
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
        content_type.is_some_and(|mime| mime.starts_with("multipart/form-data;"))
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
        Some(value) => {
            if (value != "0" && value.starts_with('0'))
                || value.is_empty()
                || !value.bytes().all(|byte| byte.is_ascii_digit())
            {
                return error("glTF 材质编号无效", 400);
            }
            match value.parse::<u64>() {
                Ok(value) if value <= 9_007_199_254_740_991 => json!(value),
                _ => return error("glTF 材质编号无效", 400),
            }
        }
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
        "maxBytes":MAX_MODEL_BYTES + if multipart { 64 * 1024 } else { 0 },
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
    if size > MAX_MODEL_BYTES as u64 {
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
        Err(_) => error("模型上传请求无效", 400),
    }
}
