//! Offline preview of a saved stack using a verified native surface cache.
use super::{LiveFiles, MaterialPreview, PreviewResources, Result, Source, SurfaceSource};
use crate::{file_hash, material_rules};
use indexmap::IndexMap;
use serde::Deserialize;
use serde_json::{json, value::RawValue, Map, Value};
use std::{
    collections::HashMap,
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

mod geometry;
use super::direct_coverage::Registration as Inputs;
use geometry::{Geometry, GeometrySession};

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
        let mut input = json!({"id":layer["id"],"materialId":layer["materialId"],"channels":layer["channels"],"values":layer["values"]});
        if layer["maps"].is_object() {
            input["maps"] = layer["maps"].clone();
        }
        if !layer["documentMaps"].is_null() {
            input["documentMaps"] = layer["documentMaps"].clone();
        }
        inputs.push(input);
    }
    let assets = material_rules::asset_metadata(paint)?;
    let input = json!({"graph":paint["materialGraph"],"base":paint["base"],"baseChannels":paint["baseChannels"],"layers":inputs,"fills":fills,"assets":assets});
    let plan = material_rules::compile(&serde_json::to_vec(&input)?);
    if let Some(reason) = plan["error"].as_str() {
        return Err(reason.to_owned().into());
    }
    Ok(plan)
}

/// Reuse parsed material stacks, file stamps and decoded images only for
/// the lifetime of one locked project snapshot. Consume each frame before
/// starting the next so peak memory stays bounded as slots are added.
pub struct OfflinePreviews<'a> {
    data: &'a Path,
    tools: &'a Path,
    source: Source,
    inputs: Inputs,
    base: Map<String, Value>,
    sets: Map<String, Value>,
    dir: PathBuf,
    geometry: GeometrySession,
    resources: PreviewResources,
}

impl<'a> OfflinePreviews<'a> {
    pub fn open(
        doc: &RawValue,
        data: &'a Path,
        tools: &'a Path,
        revision: u64,
    ) -> Result<Option<Self>> {
        let Project {
            id,
            revision: current,
            source: raw,
            paint,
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
        let Ok(source) = serde_json::from_str::<Source>(raw.get()) else {
            return Ok(None);
        };
        if source.format.as_deref() != Some("glb") || source.preserved_surface {
            return Ok(None);
        }

        let Value::Object(mut base) = paint else {
            return Err("涂装工程无效".into());
        };
        let sets = match base.remove("textureSets") {
            Some(Value::Object(sets)) => sets,
            None | Some(Value::Null) => Map::new(),
            _ => return Err("纹理集无效".into()),
        };
        Ok(Some(Self {
            data,
            tools,
            source,
            inputs: serde_json::from_str(raw.get())?,
            base,
            sets,
            dir: data.join("projects").join(id).join("assets"),
            geometry: GeometrySession::default(),
            resources: PreviewResources::new(),
        }))
    }

    /// Reuse the parsed snapshot when the caller requests all texture sets.
    pub fn slots(&self) -> (&str, impl Iterator<Item = &str>) {
        (&self.source.material, self.sets.keys().map(String::as_str))
    }

    pub fn frame(&mut self, slot: &str, side: u32) -> Result<Option<Vec<u8>>> {
        if !super::PREVIEW_SIDES.contains(&(side as usize)) {
            return Err("预览分辨率无效".into());
        }
        let mut source = self.source.clone();
        let secondary = source.material != slot;
        let mut fields = self.base.clone();
        if secondary {
            // A named GLB material can be paintable before the first user
            // edit. Let the workbench validate the slot and resolve its
            // embedded source maps without adding layers to this project.
            let Some(value) = self.sets.get(slot) else {
                return Ok(None);
            };
            let stack = value
                .as_object()
                .ok_or("纹理集无效")?;
            for name in ["materialGraph", "baseChannels", "sourceMaterials"] {
                fields.remove(name);
            }
            fields.extend(stack.clone());
        }
        if let Some(Value::Array(changes)) = fields.get_mut("uvTransfers") {
            changes.retain(|entry| entry["material"] == slot);
        }
        source.material = slot.to_owned();
        let mut paint = Value::Object(fields);
        let mut plan = compile(&paint)?;
        if let Some(binding) = plan.get("sourceLayer") {
            for layer in paint["layers"].as_array_mut().ok_or("缺少图层")? {
                if layer["id"] == binding["id"] {
                    layer["materialId"] = binding["materialId"].clone();
                }
            }
        }
        if plan["bindings"]
            .as_array()
            .is_some_and(|list| !list.is_empty())
        {
            return Ok(None);
        }
        let dir = &self.dir;
        let mut assets = IndexMap::<String, PathBuf>::new();
        for (id, asset) in paint["assets"].as_object().ok_or("工程没有素材清单")? {
            let file = format!("paint-{id}.png");
            if !file_hash::valid_sha256(id) || asset["file"] != file {
                return Err("涂装素材登记无效".into());
            }
            let path = dir.join(file);
            self.geometry.verified.check(&path, id)?;
            assets.insert(id.clone(), path);
        }
        let preview = MaterialPreview {
            source,
            paint: serde_json::from_value(paint)?,
            assets,
            material_plan: serde_json::from_value(plan["materialPlan"].take())?,
            fill_material_plans: serde_json::from_value(plan["fillMaterialPlans"].take())?,
            surface_sources: HashMap::new(),
            model_fingerprint: None,
            inspect_mask: None,
            isolated_layer: None,
            uv_guide: false,
            live_resolution: side as usize,
            live_format: "pbr8".into(),
        };
        let mut prepared = preview.prepare(Some(&mut self.resources))?;
        let (detail, _) = prepared.stack.surface_requirements("original", false);
        let preview_side = (detail == super::AtlasDetail::Coverage).then_some(side as usize);
        let coverage = match self.geometry.resolve(
            self.data,
            self.tools,
            &mut prepared.source,
            &self.inputs,
            secondary,
            preview_side,
        )? {
            Geometry::Direct(atlas) => Some(std::sync::Arc::new(atlas)),
            Geometry::Cached => None,
            Geometry::Workbench => return Ok(None),
        };
        prepared.surface_sources.insert(
            "original".into(),
            SurfaceSource {
                source: prepared.source.clone(),
            },
        );
        let mut bytes = Vec::new();
        prepared.emit(Some(&mut self.resources), coverage, super::PreviewTarget::Frame(&mut bytes))?;
        Ok(Some(bytes))
    }
}
pub fn preview_cached_material(
    doc: &RawValue,
    data: &Path,
    tools: &Path,
    slot: &str,
    side: u32,
    revision: u64,
) -> Result<Option<Vec<u8>>> {
    match OfflinePreviews::open(doc, data, tools, revision)? {
        Some(mut batch) => batch.frame(slot, side),
        None => Ok(None),
    }
}
