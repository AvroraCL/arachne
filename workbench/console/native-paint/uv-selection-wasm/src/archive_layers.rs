//! Validate archived material layers before restoring a project.

use super::{
    layer_batch::{identifier, LAYER_LIMIT},
    material_stack::material_edit_field,
    paint_stroke,
    selection_command::saved_material_selection,
    stroke_payload, stroke_storage,
    texture_sets::{validate_stored, StoredSet},
};
use indexmap::IndexMap;
use serde::Deserialize;
use serde_json::{json, value::RawValue, Value};

type Result<T> = std::result::Result<T, &'static str>;
type Fields<'a> = IndexMap<String, &'a RawValue>;
const ATTRIBUTES: &str = "不支持的属性";
const STORAGE: &str = "图层笔触无效";
const BLOCK: &str = "无法读取压实笔触，原始工程未修改";
const LAYERS: &str = "图层数量无效";

fn stroke(value: Value, mask: bool) -> Result<()> {
    if !mask && (value.get("transformUV").is_some() || value.get("clearUV").is_some()) {
        saved_material_selection(&value)
    } else {
        paint_stroke::validate_saved_material(value, mask)
    }
}

fn stored_stroke(value: Value, mask: bool) -> Result<()> {
    let Some(fields) = value
        .as_object()
        .filter(|fields| fields.contains_key("strokeBlock"))
    else {
        return stroke(value, mask);
    };
    let encoded = fields["strokeBlock"].as_str();
    let mut header = json!({
        "fields": fields.keys().collect::<Vec<_>>(),
        "length": encoded.map(str::len), "count": fields.get("count"),
    });
    for key in ["bindings", "inverted"] {
        if let Some(value) = fields.get(key) {
            header[key] = value.clone();
        }
    }
    stroke_storage::block(&header, mask, true)?;
    let bindings = fields
        .get("bindings")
        .map(|bindings| serde_json::from_value(bindings.clone()))
        .transpose()
        .map_err(|_| BLOCK)?
        .unwrap_or_else(Vec::<String>::new);
    let bytes = stroke_payload::decode(
        encoded.ok_or(BLOCK)?.as_bytes(),
        fields["count"].as_u64().ok_or(BLOCK)? as usize,
        &bindings,
    )
    .ok_or(BLOCK)?;
    let strokes: Vec<Value> = serde_json::from_slice(&bytes).map_err(|_| BLOCK)?;
    for value in strokes {
        stroke(value, mask)?;
    }
    Ok(())
}

fn layers(input: Option<&RawValue>) -> Result<()> {
    let entries: Vec<&RawValue> =
        serde_json::from_str(input.ok_or(LAYERS)?.get()).map_err(|_| LAYERS)?;
    if entries.len() > LAYER_LIMIT {
        return Err(LAYERS);
    }
    for raw in entries {
        let layer: Fields<'_> = serde_json::from_str(raw.get()).map_err(|_| ATTRIBUTES)?;
        let kind = layer
            .get("kind")
            .and_then(|raw| serde_json::from_str::<String>(raw.get()).ok());
        let group = kind.as_deref() == Some("group");
        for key in layer.keys() {
            if !matches!(key.as_str(), "id" | "kind" | "parentId" | "maskStrokes")
                && !material_edit_field(key, group)
                && (group || !matches!(key.as_str(), "strokes" | "text" | "surfaceBinding"))
            {
                return Err(ATTRIBUTES);
            }
        }
        let valid_id = |value: &&RawValue| {
            serde_json::from_str::<String>(value.get()).is_ok_and(|id| identifier(&id))
        };
        if !layer.get("id").is_some_and(valid_id)
            || layer
                .get("parentId")
                .is_some_and(|id| id.get() != "null" && !valid_id(id))
        {
            return Err("图层编号无效");
        }
        for (key, mask) in [("strokes", false), ("maskStrokes", true)] {
            if let Some(raw) = layer.get(key) {
                if !mask && kind.as_deref() != Some("paint") {
                    return Err(STORAGE);
                }
                let values: Vec<&RawValue> =
                    serde_json::from_str(raw.get()).map_err(|_| STORAGE)?;
                for value in values {
                    stored_stroke(
                        serde_json::from_str(value.get()).map_err(|_| ATTRIBUTES)?,
                        mask,
                    )?;
                }
            }
        }
    }
    Ok(())
}

fn check(bytes: &[u8]) -> Result<()> {
    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct Request<'a> {
        #[serde(borrow)]
        layers: Option<&'a RawValue>,
        #[serde(borrow)]
        texture_sets: Option<&'a RawValue>,
    }
    let request: Request<'_> = serde_json::from_slice(bytes).map_err(|_| ATTRIBUTES)?;
    layers(request.layers)?;
    if let Some(raw) = request.texture_sets {
        let sets: Fields<'_> = serde_json::from_str(raw.get()).map_err(|_| "纹理集数据无效")?;
        let records: Vec<_> = sets
            .into_iter()
            .map(|(name, raw)| (name, serde_json::from_str::<Fields<'_>>(raw.get()).ok()))
            .collect();
        let descriptors = records
            .iter()
            .map(|(name, fields)| StoredSet {
                name: name.clone(),
                keys: fields
                    .as_ref()
                    .map(|fields| fields.keys().cloned().collect()),
                layers_array: fields
                    .as_ref()
                    .and_then(|fields| fields.get("layers"))
                    .is_some_and(|layers| layers.get().starts_with('[')),
            })
            .collect();
        validate_stored(None, Some(descriptors))?;
        for (_, fields) in records {
            layers(
                fields
                    .as_ref()
                    .and_then(|fields| fields.get("layers").copied()),
            )?;
        }
    }
    Ok(())
}

pub(super) fn process(bytes: &[u8]) -> Value {
    match check(bytes) {
        Ok(()) => Value::Null,
        Err(error) => json!({"error":error}),
    }
}
