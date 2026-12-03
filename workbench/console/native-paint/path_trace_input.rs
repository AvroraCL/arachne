//! Freeze the scene and the exact input URLs exposed to the render browser.

use crate::{
    path_trace_delivery::{prepare_scene, SceneOptions},
    registered_asset_files::AssetFiles,
    render_material_plan::{render_material_plan, RenderPlan, Report},
};
use indexmap::IndexMap;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    io::{Read, Write},
    path::PathBuf,
};

type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Request {
    settings: Value,
    bookmark: Option<Value>,
    options: SceneOptions,
    material: String,
    source_materials: Option<IndexMap<String, Value>>,
    modeling: Option<Value>,
    model: Model,
    default_visibility: Option<Value>,
    bake: Option<MainBake>,
    texture_set_bakes: IndexMap<String, SetBake>,
    texture_root: PathBuf,
    #[serde(flatten)]
    asset_files: AssetFiles,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Model {
    file: PathBuf,
    sha256: String,
    uv_sha256: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct MainBake {
    #[serde(flatten)]
    report: Report,
    material_fingerprint: Option<String>,
}

#[derive(Deserialize)]
struct SetBake {
    report: Report,
}

type Channels = IndexMap<String, String>;
type Sets = IndexMap<String, Channels>;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Renderer {
    settings: Value,
    #[serde(flatten)]
    scene: Value,
    material: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    source_materials: Option<IndexMap<String, Value>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    modeling: Option<Value>,
    default_visibility: Value,
    maps: Channels,
    texture_sets: Sets,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Proof {
    model_sha256: String,
    uv_sha256: String,
    material_fingerprint: Option<String>,
    textures: Channels,
    texture_sets: Sets,
}

#[derive(Serialize)]
struct Prepared {
    renderer: Renderer,
    files: IndexMap<String, PathBuf>,
    scene: Value,
    proof: Proof,
}

fn prepare(request: Request) -> Result<Prepared> {
    let scene = prepare_scene(&request.settings, request.options, request.bookmark)?;
    let sets = request
        .texture_set_bakes
        .into_iter()
        .map(|(name, bake)| (name, bake.report))
        .collect();
    let empty = Report {
        files: IndexMap::new(),
        active_channels: Some(Vec::new()),
    };
    let RenderPlan {
        maps,
        files,
        texture_sets,
        texture_set_hashes,
        textures,
    } = render_material_plan(request.bake.as_ref().map_or(&empty, |bake| &bake.report), &sets)?;
    let mut files: IndexMap<_, _> = files
        .into_iter()
        .map(|(url, file)| {
            let relative: PathBuf = file.split('/').collect();
            (url, request.texture_root.join(relative))
        })
        .collect();

    for source in request.source_materials.iter().flat_map(|set| set.values()) {
        let mark = &source["mark"];
        if mark.is_null() {
            continue;
        }
        let id = mark["coverage"].as_str().ok_or("投影标记指纹无效")?;
        files.insert(
            format!("/input/mark-{id}.png"),
            request.asset_files.mark(id)?,
        );
    }
    files.insert("/input/model.glb".into(), request.model.file);

    let mut renderer_scene = scene.clone();
    if renderer_scene["visibility"].is_null() {
        renderer_scene["visibility"] = json!({});
    }
    let renderer = Renderer {
        settings: request.settings,
        scene: renderer_scene,
        material: request.material,
        source_materials: request.source_materials,
        modeling: request.modeling,
        default_visibility: request.default_visibility.unwrap_or_else(|| json!({})),
        maps,
        texture_sets,
    };
    let proof = Proof {
        model_sha256: request.model.sha256,
        uv_sha256: request.model.uv_sha256,
        material_fingerprint: request.bake.and_then(|bake| bake.material_fingerprint),
        textures,
        texture_sets: texture_set_hashes,
    };
    Ok(Prepared {
        renderer,
        files,
        scene,
        proof,
    })
}

pub fn prepare_path_trace_input(input: impl Read, output: impl Write) -> Result<()> {
    let request = serde_json::from_reader(input)?;
    match prepare(request) {
        Ok(result) => serde_json::to_writer(output, &result)?,
        Err(error) => serde_json::to_writer(output, &json!({"error":error.to_string()}))?,
    }
    Ok(())
}
