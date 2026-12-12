//! Offline preview of a saved stack. A cache miss delegates geometry generation
//! to the workbench. Never substitute an unverified or out-of-date atlas.
use super::{LiveFiles, MaterialPreview, PreviewResources, Result, Source, SurfaceSource};
use crate::{file_hash, model_cache_report, model_surface_key, preview_rules};
use indexmap::IndexMap;
use serde::Deserialize;
use serde_json::{json, value::RawValue, Map, Value};
use std::{
    collections::HashMap,
    fs,
    path::{Path, PathBuf},
};

#[derive(Deserialize)]
struct Project<'a> {
    id: String,
    revision: u64,
    #[serde(borrow)]
    source: &'a RawValue,
    paint: Value,
    #[serde(borrow)]
    modeling: Option<&'a RawValue>,
}

#[derive(Deserialize)]
struct Inputs {
    // Order participates in the identity used by the browser.
    files: IndexMap<String, String>,
}

fn cached_source(
    data: &Path,
    tools: &Path,
    source: &mut Source,
    files: &IndexMap<String, String>,
    secondary: bool,
    verified: &mut LiveFiles,
) -> Result<bool> {
    let Some(model) = source.review_source.as_deref().and_then(Path::to_str) else {
        return Ok(false);
    };
    let expected = files.get(model).ok_or("工程缺少模型指纹")?;
    let Some(folder) = source.cache_run.parent() else {
        return Ok(false);
    };
    let local = folder != data && folder.starts_with(data);
    let path =
        match model_surface_key::model_geometry_cache_kind(false, secondary, true, false, local) {
            1 => folder.to_owned(),
            2 => {
                if !tools.is_file() {
                    return Ok(false);
                }
                let worker = file_hash::file_sha256(tools)?;
                let key = model_surface_key::surface_key(
                    &source.material,
                    files.iter().collect::<Vec<_>>(),
                    None,
                    &[&worker],
                )?;
                data.join("model-geometry").join(key)
            }
            _ => return Ok(false),
        };
    let report = path.join("report.json");
    if !report.try_exists()? {
        return Ok(false);
    }
    let members = model_cache_report::checked_files(&fs::read(report)?, None, expected)?;
    for (name, sha) in members {
        verified.check(&path.join(name), &sha)?;
    }
    for (file, sha) in files {
        verified.check(Path::new(file), sha)?;
    }
    source.cache_run = path.join("cache");
    source.bundle = path.join("guides");
    Ok(true)
}

fn scope(paint: &mut Map<String, Value>, slot: &str, secondary: bool) -> Result<()> {
    let mut sets = paint.remove("textureSets").unwrap_or_default();
    if secondary {
        let stack = sets
            .as_object_mut()
            .and_then(|sets| sets.remove(slot))
            .ok_or("找不到指定的纹理集")?;
        for name in ["materialGraph", "baseChannels", "sourceMaterials"] {
            paint.remove(name);
        }
        let Value::Object(fields) = stack else {
            return Err("纹理集无效".into());
        };
        paint.extend(fields);
    }
    if let Some(Value::Array(changes)) = paint.get_mut("uvTransfers") {
        changes.retain(|entry| entry["material"] == slot);
    }
    Ok(())
}

fn compile(paint: &Value) -> Result<Value> {
    let layers = paint["layers"].as_array().ok_or("图层列表无效")?;
    let mut fills = Map::new();
    let mut inputs = Vec::with_capacity(layers.len());
    for layer in layers {
        if let Some(key) = layer["materialId"].as_str() {
            if let Some(graph) = paint["materials"][key].get("graph") {
                fills.entry(key).or_insert_with(|| graph.clone());
            }
        }
        let mut input =
            json!({"id":layer["id"],"materialId":layer["materialId"],"channels":layer["channels"]});
        if !layer["documentMaps"].is_null() {
            input["documentMaps"] = layer["documentMaps"].clone();
        }
        inputs.push(input);
    }
    let mut assets = Map::new();
    for (id, asset) in paint["assets"].as_object().ok_or("工程没有素材清单")? {
        assets.insert(id.clone(),json!({"width":asset["width"],"height":asset["height"],"selection":asset["purpose"]=="selection"}));
    }
    let input = json!({"graph":paint["materialGraph"],"base":paint["base"],"baseChannels":paint["baseChannels"],"layers":inputs,"fills":fills,"assets":assets});
    let plan = preview_rules::compile(&serde_json::to_vec(&input)?);
    if let Some(reason) = plan["error"].as_str() {
        return Err(reason.to_owned().into());
    }
    Ok(plan)
}

pub fn preview_cached_material(
    doc: &RawValue,
    data: &Path,
    tools: &Path,
    slot: &str,
    side: u32,
    revision: u64,
) -> Result<Option<Vec<u8>>> {
    let Project {
        id,
        revision: current,
        source: raw,
        mut paint,
        modeling,
    } = serde_json::from_str(doc.get())?;
    if current != revision || !arachne_project_transaction::valid_project_id(&id) {
        return Err("工程修订已变化".into());
    }
    // Historical surfaces and drawing documents require the workbench's
    // reference resolution and color-space conversion before compositing.
    if modeling.is_some()
        || !paint["surfaceBindings"].is_null()
        || !paint["imageDocuments"].is_null()
    {
        return Ok(None);
    }
    let Ok(mut source) = serde_json::from_str::<Source>(raw.get()) else {
        return Ok(None);
    };
    if source.format.as_deref() != Some("glb") || source.preserved_surface {
        return Ok(None);
    }
    let secondary = source.material != slot;
    scope(
        paint.as_object_mut().ok_or("涂装工程无效")?,
        slot,
        secondary,
    )?;
    source.material = slot.to_owned();
    let Inputs { files } = serde_json::from_str(raw.get())?;
    let mut verified = LiveFiles::default();
    if !cached_source(data, tools, &mut source, &files, secondary, &mut verified)? {
        return Ok(None);
    }
    let mut plan = compile(&paint)?;
    if plan["bindings"]
        .as_array()
        .is_some_and(|list| !list.is_empty())
    {
        return Ok(None);
    }
    let dir = data.join("projects").join(id).join("assets");
    let mut assets = IndexMap::<String, PathBuf>::new();
    for (id, asset) in paint["assets"].as_object().ok_or("工程没有素材清单")? {
        let file = format!("paint-{id}.png");
        if !file_hash::valid_sha256(id) || asset["file"] != file {
            return Err("涂装素材登记无效".into());
        }
        let path = dir.join(file);
        verified.check(&path, id)?;
        assets.insert(id.clone(), path);
    }
    let surface_sources = HashMap::from([(
        "original".into(),
        SurfaceSource {
            source: source.clone(),
        },
    )]);
    let preview = MaterialPreview {
        source,
        paint: serde_json::from_value(paint)?,
        assets,
        material_plan: serde_json::from_value(plan["materialPlan"].take())?,
        fill_material_plans: serde_json::from_value(plan["fillMaterialPlans"].take())?,
        surface_sources,
        model_fingerprint: None,
        inspect_mask: None,
        isolated_layer: None,
        uv_guide: false,
        live_resolution: side as usize,
        live_format: "pbr8".into(),
    };
    let mut bytes = Vec::new();
    preview.write(Some(&mut PreviewResources::new()), &mut bytes)?;
    Ok(Some(bytes))
}
