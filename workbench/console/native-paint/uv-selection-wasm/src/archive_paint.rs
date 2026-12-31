//! Prepare archived paint and render state for project restoration.

use super::{
    material_stack::{identifier, LAYER_LIMIT},
    material_stack::material_edit_field,
    paint_stroke,
    render_options::Catalog,
    render_project,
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
            // Instance membership is authored by the host, not a patchable
            // material attribute. Restore it for folders and their children.
            if !matches!(key.as_str(), "id" | "kind" | "parentId" | "maskStrokes" | "instanceId")
                && !material_edit_field(key, group)
                && (group || !matches!(key.as_str(), "strokes" | "text" | "surfaceBinding"))
            {
                return Err(ATTRIBUTES);
            }
        }
        let valid_id = |value: &&RawValue| {
            serde_json::from_str::<String>(value.get()).is_ok_and(|id| identifier(&id))
        };
        if layer.get("instanceId").is_some_and(|id| !valid_id(id)) {
            return Err("图层实例编号无效");
        }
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

fn check(paint: &Fields<'_>) -> Result<()> {
    layers(paint.get("layers").copied())?;
    if let Some(raw) = paint.get("textureSets") {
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

pub(super) fn restore(bytes: &[u8]) -> std::result::Result<Vec<u8>, String> {
    #[derive(Deserialize)]
    struct Request<'a> {
        #[serde(borrow)]
        paint: Fields<'a>,
        catalog: Catalog,
        #[serde(rename = "checkedPanorama")]
        checked_panorama: Option<String>,
    }
    let Request { paint, catalog, checked_panorama } = serde_json::from_slice(bytes).map_err(|_| ATTRIBUTES)?;
    check(&paint)?;

    let mut render = serde_json::Map::new();
    for (_, field, _) in render_project::FIELDS {
        if let Some(raw) = paint.get(field) {
            let value = serde_json::from_str(raw.get()).map_err(|_| "工程渲染设置无效")?;
            render.insert(field.into(), value);
        }
    }
    let render = render_project::normalize_archive(render, &catalog, checked_panorama.as_deref())?;
    let rendered: IndexMap<_, _> = render
        .into_iter()
        .map(|(name, value)| serde_json::value::to_raw_value(&value).map(|raw| (name, raw)))
        .collect::<serde_json::Result<_>>()
        .map_err(|_| "工程渲染设置无效")?;

    // Keep the authored layer, asset and document records in their saved order.
    let mut restored = IndexMap::new();
    for (name, omit_falsey) in [
        ("base", false),
        ("textFonts", true),
        ("imageDocuments", true),
        ("workingColorSpace", true),
        ("baseChannels", false),
        ("layers", false),
        ("assets", false),
        ("materials", true),
        ("brushes", true),
        ("drawingPalette", true),
        ("materialGraph", true),
        ("surfaceBindings", true),
        ("uvTransfers", true),
        ("textureSets", false),
        ("sourceMaterials", false),
        ("objectNames", false),
        ("objectShading", false),
        ("assetLinks", false),
        ("sceneCollections", false),
    ] {
        if let Some(raw) = paint.get(name).copied() {
            if !omit_falsey || !matches!(raw.get(), "null" | "false" | "0" | "\"\"") {
                restored.insert(name, raw);
            }
        }
    }
    restored.extend(
        rendered
            .iter()
            .map(|(name, raw)| (name.as_str(), raw.as_ref())),
    );
    serde_json::to_vec(&restored).map_err(|_| ATTRIBUTES.into())
}
