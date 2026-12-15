//! Append-only edits on registered, flat fill stacks. Keep complex authoring,
//! surface pinning and the first import of a secondary slot in the workbench.
use super::super::{material_graph, texture_sets};
use super::{initial_layer, material_edit_field, validate, Stack};
use crate::{project_patch, read_registered_material_slots};
use serde_json::{json, value::RawValue, Map, Value};
use std::{collections::HashSet, error::Error, path::Path};
use uuid::Uuid;

type Result<T> = std::result::Result<T, Box<dyn Error>>;

fn simple_layer(layer: &Value) -> bool {
    // A single UV rectangle neither needs a surface binding nor compaction.
    let mask = layer.get("maskStrokes").is_none_or(|strokes| {
        match strokes.as_array().map(Vec::as_slice) {
            Some([]) => true,
            Some([stroke]) => {
                let Ok([left, top, right, bottom]) =
                    serde_json::from_value::<[f64; 4]>(stroke["rect"].clone())
                else {
                    return false;
                };
                let min_extent = 1.0 / crate::document_dimensions::GRID;
                stroke["uv"] == true
                    && stroke.as_object().is_some_and(|fields| fields.len() == 4)
                    && super::unit(&stroke["value"])
                    && super::unit(&stroke["opacity"])
                    && 0.0 <= left
                    && right - left >= min_extent
                    && right <= 1.0
                    && 0.0 <= top
                    && bottom - top >= min_extent
                    && bottom <= 1.0
            }
            _ => false,
        }
    });
    mask && layer["kind"] == "fill"
        && layer["parentId"].is_null()
        && [
            "text",
            "strokes",
            "surfaceBinding",
            "materialId",
            "documentMaps",
            "projector",
        ]
        .iter()
        .all(|key| layer.get(*key).is_none())
        && !layer["maskEffects"]
            .as_array()
            .is_some_and(|effects| effects.iter().any(|e| e["kind"] == "anchor"))
}

fn validate_flat(
    stack: &Value,
    assets: &Map<String, Value>,
    added: Option<&Value>,
) -> Result<bool> {
    let layers = stack["layers"].as_array().ok_or("图层列表无效")?;
    if added.is_some() && layers.len() >= crate::material_layer_budget() {
        return Err(super::STACK.into());
    }
    if !layers.iter().all(simple_layer) {
        return Ok(false);
    }
    let mut properties = Vec::with_capacity(layers.len() + 1);
    for layer in layers.iter().chain(added) {
        let name = layer["name"].as_str().ok_or("图层属性无效")?;
        let mut fields = layer.as_object().ok_or("图层属性无效")?.clone();
        fields.remove("maskStrokes");
        fields.insert(
            "name".into(),
            json!(name.encode_utf16().take(101).collect::<Vec<_>>()),
        );
        properties.push(Value::Object(fields));
    }
    let input = Stack {
        base: stack["base"].clone(),
        base_channels: match stack.get("baseChannels") {
            None => Map::new(),
            Some(channels) => channels.as_object().ok_or("底层通道开关无效")?.clone(),
        },
        layers: properties,
        assets: assets.keys().cloned().collect(),
        materials: HashSet::new(),
    };
    validate(input, |layers| {
        let mut ids = HashSet::new();
        for layer in layers {
            if !ids.insert(layer["id"].as_str().ok_or("图层编号无效")?) {
                return Err("图层编号重复");
            }
        }
        // No folders or anchor dependencies, so storage order is draw order.
        Ok(((0..layers.len()).collect(), vec![false; layers.len()]))
    })?;
    if !stack["materialGraph"].is_null() {
        let request = json!({"layers":[],"graph":stack["materialGraph"],"assets":assets});
        let reply = material_graph::paint::process(&serde_json::to_vec(&request)?);
        if let Some(error) = reply["error"].as_str() {
            return Err(error.to_owned().into());
        }
    }
    Ok(true)
}

pub fn append_registered_fill(
    source: &RawValue,
    slot: &str,
    patch: &Value,
    revision: u64,
) -> Result<Option<(Box<RawValue>, Value)>> {
    let Ok(doc) = serde_json::from_str::<Value>(source.get()) else {
        return Ok(None);
    };
    let model = &doc["source"];
    let paint = &doc["paint"];
    if doc["workflowType"] != "pbr_paint"
        || model["format"] != "glb"
        || doc["revision"] != revision
        || !doc["modeling"].is_null()
        || [
            "surfaceBindings",
            "uvTransfers",
            "imageDocuments",
            "materials",
            "fonts",
        ]
        .iter()
        .any(|field| paint.get(*field).is_some())
    {
        return Ok(None);
    }
    let primary = model["material"].as_str().ok_or("缺少主材质名称")?;
    if let Some(records) = paint.get("sourceMaterials") {
        crate::check_source_materials(records, Some(primary), None)?;
        if records
            .as_object()
            .is_some_and(|items| items.values().any(|material| !material["mark"].is_null()))
        {
            return Ok(None);
        }
    }
    let command = json!({"keys":["op","name","edit"],"name":slot,"editOp":"add","kind":"fill"});
    let main = texture_sets::edit(primary, &command)? == true;
    let sets = paint
        .get("textureSets")
        .map(|sets| sets.as_object().ok_or("纹理集数据无效"))
        .transpose()?;
    if !main {
        if !sets.is_some_and(|sets| sets.contains_key(slot)) {
            return Ok(None);
        }
        let file = model["reviewSource"].as_str().ok_or("缺少登记模型")?;
        let sha = model["files"][file].as_str().ok_or("缺少登记模型摘要")?;
        let (slots, _) =
            read_registered_material_slots(&Path::new(file).with_file_name("model.glb"), sha)?;
        if !slots.contains(slot) {
            return Err("该材质槽没有可绘制的原 UV".into());
        }
    }
    let mut layer = initial_layer(&json!(Uuid::new_v4().to_string()), "fill", &Value::Null)?;
    let fields = patch.as_object().ok_or("填充层属性无效")?;
    for (key, value) in fields {
        if !material_edit_field(key, false)
            || !matches!(
                key.as_str(),
                "name" | "channels" | "values" | "maskEnabled" | "maskEffects"
            )
        {
            return Err("不支持的属性".into());
        }
        layer[key] = value.clone();
    }
    if !simple_layer(&layer) {
        return Ok(None);
    }
    let assets = material_graph::paint::asset_metadata(paint)?;
    if let Some(sets) = sets {
        let metadata = sets
            .iter()
            .map(|(name, stack)| texture_sets::StoredSet {
                name: name.clone(),
                keys: stack
                    .as_object()
                    .map(|fields| fields.keys().cloned().collect()),
                layers_array: stack["layers"].is_array(),
            })
            .collect();
        texture_sets::validate_stored(Some(primary), Some(metadata))?;
        for (name, stack) in sets {
            if !validate_flat(stack, &assets, (name == slot).then_some(&layer))? {
                return Ok(None);
            }
        }
    }
    if !validate_flat(paint, &assets, main.then_some(&layer))? {
        return Ok(None);
    }
    let path: &[&str] = if main {
        &["paint", "layers"]
    } else {
        &["paint", "textureSets", slot, "layers"]
    };
    Ok(Some((project_patch::append(source, path, &layer)?, layer)))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::value::to_raw_value;

    #[test]
    fn flat_appends_preserve_masks_and_defer_structural_operations() {
        let mask = json!({"uv":true,"rect":[0,0.1,0.9,1],"value":1,"opacity":0.5});
        let mut layer = initial_layer(&json!("a"), "fill", &Value::Null).unwrap();
        layer["maskStrokes"] = json!([mask]);
        let mut doc = json!({
            "workflowType":"pbr_paint","revision":5,"source":{"format":"glb","material":"Shell"},
            "paint":{"base":layer["values"],"layers":[layer],"assets":{}}
        });
        let add = |doc: &Value, slot: &str, name: &str| {
            append_registered_fill(&to_raw_value(doc).unwrap(), slot, &json!({"name":name}), 5)
        };
        let (edited, new) = add(&doc, "Shell", &"🦊".repeat(50)).unwrap().unwrap();
        let saved: Value = serde_json::from_str(edited.get()).unwrap();
        assert_eq!(saved["paint"]["layers"], json!([layer, new]));
        assert!(add(&doc, "Shell", &"🦊".repeat(51)).is_err());
        assert!(add(&doc, "Unseeded", "test").unwrap().is_none());
        assert!(add(&doc, "__proto__", "test").is_err());
        doc["paint"]["layers"] = json!(vec![layer.clone(); super::super::LAYER_LIMIT]);
        assert_eq!(
            add(&doc, "Shell", "test").unwrap_err().to_string(),
            super::super::STACK
        );
        for patch in [
            json!({"parentId":"folder"}),
            json!({"kind":"paint"}),
            json!({"maskStrokes":[mask,mask]}),
            json!({"maskStrokes":[{"uv":false}]}),
            json!({"maskEffects":[{"kind":"anchor","source":"id"}]}),
        ] {
            let mut changed = layer.clone();
            changed
                .as_object_mut()
                .unwrap()
                .extend(patch.as_object().unwrap().clone());
            doc["paint"]["layers"] = json!([changed]);
            assert!(add(&doc, "Shell", "test").unwrap().is_none());
        }
    }
}
