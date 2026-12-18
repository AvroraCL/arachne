//! Convert an uploaded model, register it and prepare the editable project.

#[path = "rig_import.rs"]
mod rig_import;
use crate::glb_registration::{register_import, Selection, TextureImport};
use crate::model_source_install::Target;
use crate::{gltf_embed, obj_import};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};

#[derive(Deserialize)]
pub(crate) struct Attachment {
    pub(crate) name: String,
    pub(crate) path: PathBuf,
}

#[derive(Deserialize)]
#[serde(
    tag = "format",
    rename_all = "lowercase",
    rename_all_fields = "camelCase"
)]
enum Model {
    Glb {
        material: Option<Selection>,
    },
    Gltf {
        material: Option<Selection>,
        attachments: Vec<Attachment>,
    },
    Obj {
        material: Option<String>,
        attachments: Vec<Attachment>,
        up_axis: String,
    },
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Request {
    input: PathBuf,
    scratch: PathBuf,
    data: PathBuf,
    preserve_textures: bool,
    #[serde(default)]
    repeat_uv: bool,
    #[serde(flatten)]
    model: Model,
}

#[derive(Serialize)]
struct ImportError {
    error: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    status: Option<u16>,
}

impl ImportError {
    fn stage(error: Box<dyn std::error::Error>, fallback: &str) -> Self {
        let message = error.to_string();
        let reason = message.trim();
        if reason.is_empty() || reason.contains(['\r', '\n']) {
            return Self {
                error: fallback.into(),
                status: None,
            };
        }
        let status = (reason == gltf_embed::TOO_LARGE).then_some(413);
        Self {
            error: reason.chars().take(400).collect(),
            status,
        }
    }
}

fn prepare(request: Request) -> Result<(Target, PathBuf, Value), ImportError> {
    let Request {
        input,
        scratch,
        data,
        preserve_textures,
        repeat_uv,
        model,
    } = request;
    let converted = scratch.join("converted.glb");
    let (input, material) = match model {
        Model::Glb { material } => (input, material),
        Model::Gltf {
            material,
            attachments,
        } => {
            gltf_embed::embed(gltf_embed::Config {
                input,
                out: converted.clone(),
                attachments,
            })
            .map_err(|error| ImportError::stage(error, "glTF 转换失败，请检查配套文件"))?;
            (converted, material)
        }
        Model::Obj {
            material,
            attachments,
            up_axis,
        } => {
            let material = obj_import::convert(obj_import::Config {
                obj: input,
                out: converted.clone(),
                material,
                attachments,
                up_axis,
                preserve_textures,
            })
            .map_err(|error| ImportError::stage(error, "OBJ 转换失败，请检查模型、MTL 和贴图"))?;
            (converted, material.map(Selection::Index))
        }
    };
    let staging = scratch.join("registration");
    let fallback = "GLB 登记失败，请检查文件格式和原 UV";
    fs::create_dir(&staging).map_err(|error| ImportError::stage(error.into(), fallback))?;
    let textures = preserve_textures.then(|| TextureImport {
        out: scratch.join("paint-maps"),
        layer_id: uuid::Uuid::new_v4().to_string(),
    });
    let static_glb = scratch.join("bind-geometry.glb");
    let animation = rig_import::extract(&input, &static_glb)
        .map_err(|error| ImportError::stage(error, "角色数据读取失败"))?;
    let input = if animation.is_some() { static_glb } else { input };
    let paint = register_import(input, staging.clone(), material, textures, repeat_uv)
        .map_err(|error| ImportError::stage(error, fallback))?;
    let target = Target::unique(&data);
    let mut document = target
        .document(&staging)
        .map_err(|error| ImportError::stage(error, fallback))?;
    if let Some(clip) = animation { document["paint"]["animation"] = clip; }
    if let Some(paint) = paint {
        let mut paint = serde_json::to_value(paint)
            .map_err(|error| ImportError::stage(error.into(), fallback))?;
        document["paint"]["assets"] = paint["assets"].take();
        document["paint"]["layers"] = json!([paint["layer"].take()]);
    }
    Ok((target, staging, document))
}

pub fn prepare_model_import(
    config: &Path,
    mut output: impl Write,
) -> Result<(), Box<dyn std::error::Error>> {
    let request = serde_json::from_reader(fs::File::open(config)?)?;
    match prepare(request) {
        Ok((target, staging, document)) => target.publish(&staging, &document, &mut output)?,
        Err(error) => serde_json::to_writer(&mut output, &error)?,
    }
    output.flush()?;
    Ok(())
}
