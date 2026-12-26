//! Capture and apply portable smart materials without decoding stroke payloads.
use super::super::{Layer, Tree};
use crate::material_stack::LAYER_LIMIT;
use crate::material_graph::{library, ImageAsset};
use indexmap::{IndexMap, IndexSet};
use serde::{Deserialize, Serialize};
use serde_json::{json, value::RawValue, Value};
use std::collections::{HashMap, HashSet};

const INVALID: &str = "智能材质格式无效";
const EXTERNAL: &str = "请将引用的锚点一并放入智能材质文件夹";
type Documents = IndexMap<String, Option<Vec<String>>>;
type Records<'a> = IndexMap<String, &'a RawValue>;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ApplyRequest<'a> {
    #[serde(borrow)]
    layers: Vec<&'a RawValue>,
    #[serde(borrow)]
    preset: Preset<'a>,
    #[serde(borrow)]
    name: &'a RawValue,
    layer_ids: Vec<String>,
    material_ids: HashMap<String, String>,
    document_ids: HashMap<String, String>,
    #[serde(borrow)]
    project_documents: Records<'a>,
    placement: Option<Value>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct PersonalCapture<'a> {
    #[serde(borrow)]
    kind: Option<&'a RawValue>,
    resource_id: String,
    #[serde(borrow)]
    paint: Records<'a>,
    asset_metadata: HashMap<String, ImageAsset>,
}

#[derive(Default, Serialize)]
#[serde(rename_all = "camelCase")]
struct CapturePlan<'a> {
    preset: Option<Preset<'a>>,
    source_record: Option<&'a RawValue>,
    dependencies: IndexSet<String>,
}

#[derive(Deserialize, Serialize)]
struct Preset<'a> {
    version: u8,
    #[serde(borrow)]
    layers: Vec<&'a RawValue>,
    #[serde(borrow)]
    materials: Records<'a>,
    #[serde(borrow)]
    documents: Records<'a>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct CaptureLayer<'a> {
    #[serde(borrow)]
    name: Option<&'a RawValue>,
    space: Option<String>,
    #[serde(borrow)]
    strokes: Option<Vec<&'a RawValue>>,
    #[serde(borrow)]
    mask_strokes: Option<Vec<&'a RawValue>>,
    material_id: Option<String>,
    document_maps: Option<IndexMap<String, String>>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct References {
    material_id: Option<String>,
    document_maps: Option<IndexMap<String, String>>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct PresetTreeLayer {
    id: String,
    kind: String,
    parent_id: Option<String>,
    #[serde(default)]
    locked: bool,
    mask_effects: Option<Vec<Option<MaskEffect>>>,
}

#[derive(Deserialize)]
struct MaskEffect {
    kind: Option<String>,
    source: Option<Value>,
}

impl PresetTreeLayer {
    fn into_layer(self) -> Layer {
        let anchor_sources = self
            .mask_effects
            .into_iter()
            .flatten()
            .map(|effect| {
                let effect = effect?;
                if effect.kind.as_deref() != Some("anchor") {
                    return None;
                }
                effect.source?.as_str().map(str::to_owned)
            })
            .collect();
        Layer {
            id: self.id,
            kind: self.kind,
            parent_id: self.parent_id,
            locked: self.locked,
            anchor_sources,
            ..Layer::default()
        }
    }
}

struct DocumentCopy<'a> {
    source: &'a RawValue,
    copy_id: &'a str,
    name: Vec<u16>,
    embeds: Vec<(usize, &'a str)>,
}

struct LayerCopy<'a> {
    id: &'a str,
    parent_id: Option<&'a str>,
    anchors: Vec<(usize, &'a str)>,
    material_id: Option<&'a str>,
    document_maps: Option<IndexMap<&'a str, &'a str>>,
}

pub(crate) fn plan(bytes: &[u8]) -> Vec<u8> {
    match run(bytes) {
        Ok(result) => result,
        Err(error) => {
            serde_json::to_vec(&json!({ "error": error })).expect("serialize smart material error")
        }
    }
}

fn parse<'a, T: Deserialize<'a>>(raw: &'a RawValue) -> Result<T, &'static str> {
    serde_json::from_str(raw.get()).map_err(|_| INVALID)
}

fn serialize(value: impl Serialize) -> Result<Vec<u8>, String> {
    serde_json::to_vec(&value).map_err(|_| INVALID.to_owned())
}

fn run(bytes: &[u8]) -> Result<Vec<u8>, String> {
    #[derive(Deserialize)]
    struct Envelope<'a> {
        operation: &'a str,
        #[serde(borrow)]
        payload: Option<&'a RawValue>,
    }
    let request: Envelope<'_> = serde_json::from_slice(bytes).map_err(|_| INVALID)?;
    match request.operation {
        "personalCapture" => personal_capture(parse(request.payload.ok_or(INVALID)?)?),
        "apply" => apply(parse(request.payload.ok_or(INVALID)?)?),
        "drawingConsumers" => {
            #[derive(Deserialize)]
            struct Usage {
                documents: Documents,
                source: String,
                roots: IndexSet<String>,
            }
            let Usage { documents, source, roots } =
                serde_json::from_slice(bytes).map_err(|_| INVALID)?;
            // One closure per unique material source, even when shared by many layers.
            // Keep the postorder so a fork can copy every child exactly once before its parent.
            let mut consumers = IndexMap::new();
            for root in &roots {
                let branch = embedded_dependencies(&documents, [root.as_str()])?;
                if branch.contains(source.as_str()) {
                    consumers.insert(root, branch);
                }
            }
            serialize(consumers)
        }
        "embeddedDependencies" | "materialImageSources" => {
            #[derive(Deserialize)]
            struct SourcesRequest {
                documents: Documents,
                roots: Vec<String>,
            }
            let sources: SourcesRequest = serde_json::from_slice(bytes).map_err(|_| INVALID)?;
            let roots = sources.roots.iter().map(String::as_str);
            if request.operation == "embeddedDependencies" {
                return serialize(embedded_dependencies(&sources.documents, roots)?);
            }
            let mut roots = roots.collect::<Vec<_>>();
            roots.sort_unstable();
            roots.dedup();
            let children = roots
                .iter()
                .map(|id| {
                    sources
                        .documents
                        .get(*id)
                        .and_then(Option::as_ref)
                        .ok_or("找不到材质通道绑定的图像文档")
                })
                .collect::<Result<Vec<_>, _>>()?;
            let nested = embedded_dependencies(
                &sources.documents,
                children.into_iter().flatten().map(String::as_str),
            )?;
            let mut documents = roots.into_iter().collect::<IndexSet<_>>();
            documents.extend(nested);
            serialize(documents)
        }
        _ => Err(INVALID.into()),
    }
}

fn read_layer(raw: &RawValue) -> Result<Layer, &'static str> {
    parse::<PresetTreeLayer>(raw).map(PresetTreeLayer::into_layer)
}

fn personal_capture(request: PersonalCapture<'_>) -> Result<Vec<u8>, String> {
    let PersonalCapture {
        kind,
        resource_id,
        paint,
        asset_metadata,
    } = request;
    let kind = kind.and_then(|kind| parse::<String>(kind).ok());
    let records = |key: &str| {
        paint
            .get(key)
            .filter(|raw| raw.get() != "null")
            .map_or_else(|| Ok(Records::new()), |raw| parse(raw))
    };
    match kind.as_deref() {
        Some("smartMasks") => {
            let layers: Vec<Value> = parse(paint.get("layers").ok_or(INVALID)?)?;
            let layer = layers.iter().find(|l| l["id"]==resource_id).ok_or("请选择蒙版")?;
            let effects = layer["maskEffects"].as_array().filter(|items|!items.is_empty()).ok_or("请先添加蒙版效果")?;
            if effects.iter().any(|e|e["kind"]=="anchor"){
                return Err("蒙版包含工程锚点，请先移除引用再保存".into());
            }
            let dependencies: IndexSet<_>=effects.iter().filter_map(|e|e["asset"].as_str()).collect();
            serialize(serde_json::json!({"preset":{"layers":[{"kind":"fill","name":layer["name"],"maskEffects":effects}]},
                "dependencies":dependencies.into_iter().collect::<Vec<_>>()}))
        }
        Some("smartMaterials") => capture(
            &parse::<Vec<&RawValue>>(paint.get("layers").ok_or(INVALID)?)?,
            &resource_id,
            &records("materials")?,
            &records("imageDocuments")?,
            &asset_metadata,
        ),
        Some(kind @ ("materials" | "brushes")) => {
            let entries = records(kind)?;
            let Some(&source_record) = entries.get(&resource_id) else {
                return serialize(CapturePlan::default());
            };
            let domain = if kind == "materials" {
                library::Kind::Materials
            } else {
                library::Kind::Brushes
            };
            let graph = graph(source_record)?;
            serialize(CapturePlan {
                source_record: Some(source_record),
                dependencies: library::graph_dependencies(domain, &graph, &asset_metadata)?
                    .into_iter()
                    .map(str::to_owned)
                    .collect(),
                ..CapturePlan::default()
            })
        }
        _ => serialize(CapturePlan::default()),
    }
}

fn graph(resource: &RawValue) -> Result<Value, &'static str> {
    let fields: Records<'_> = parse(resource)?;
    parse(fields.get("graph").copied().unwrap_or(RawValue::NULL))
}

fn apply(request: ApplyRequest<'_>) -> Result<Vec<u8>, String> {
    let ApplyRequest {
        layers: project_layers,
        preset: recipe,
        name,
        layer_ids,
        material_ids,
        document_ids,
        mut project_documents,
        placement,
    } = request;
    let limit = crate::document_command::LIMIT;
    if recipe.version != 1 || recipe.layers.len() != layer_ids.len() {
        return Err(INVALID.into());
    }
    if project_layers.len() + recipe.layers.len() > LAYER_LIMIT {
        return Err(format!("应用智能材质后会超过 {LAYER_LIMIT} 个材质图层").into());
    }
    if project_documents.len() + recipe.documents.len() > limit {
        return Err(format!("应用智能材质后会超过 {limit} 个贴图文档"));
    }
    let preset = recipe
        .layers
        .iter()
        .map(|raw| read_layer(raw))
        .collect::<Result<Vec<_>, _>>()?;
    if !preset.first().is_some_and(Layer::group) {
        return Err(INVALID.into());
    }
    let references = recipe
        .layers
        .iter()
        .map(|raw| parse::<References>(raw))
        .collect::<Result<Vec<_>, _>>()?;
    let documents = recipe
        .documents
        .iter()
        .map(|(id, raw)| describe_document(id, raw, &document_ids))
        .collect::<Result<Vec<_>, _>>()?;
    let existing_names = project_documents
        .values()
        .map(|raw| {
            let doc: Records<'_> = parse(raw)?;
            utf16(doc.get("name").copied().unwrap_or(RawValue::NULL))
        })
        .collect::<Result<Vec<_>, _>>()?;
    let preset_tree = Tree::build(&preset, true).map_err(|error| error.error)?;
    let sources: Vec<_> = (0..preset.len()).collect();
    let anchors = preset_tree.anchor_copies(&sources);
    if preset_tree.has_outside_anchors(&sources, &anchors) {
        return Err(EXTERNAL.into());
    }
    let mut updates = Vec::with_capacity(preset.len());
    for (i, refs) in references.iter().enumerate() {
        let material_id = refs
            .material_id
            .as_deref()
            .filter(|id| !id.is_empty())
            .map(|id| {
                material_ids
                    .get(id)
                    .map(String::as_str)
                    .ok_or("智能材质引用的库材质不存在")
            })
            .transpose()?;
        let document_maps = refs
            .document_maps
            .as_ref()
            .map(|maps| {
                maps.iter()
                    .map(|(channel, id)| {
                        document_ids
                            .get(id.as_str())
                            .map(String::as_str)
                            .map(|copy_id| (channel.as_str(), copy_id))
                            .ok_or("智能材质引用的贴图文档不存在")
                    })
                    .collect::<Result<IndexMap<_, _>, _>>()
            })
            .transpose()?;
        updates.push(LayerCopy {
            id: &layer_ids[i],
            parent_id: preset_tree.parents[i].map(|parent| layer_ids[parent].as_str()),
            anchors: anchors[i]
                .iter()
                .map(|&(effect, layer)| (effect, layer_ids[layer].as_str()))
                .collect(),
            material_id,
            document_maps,
        });
    }
    let layers;
    let order = if let Some(placement) = placement {
        layers = project_layers
            .iter()
            .map(|raw| {
                let layer: PresetTreeLayer = parse(raw)?;
                Ok(Layer {
                    id: layer.id,
                    kind: layer.kind,
                    parent_id: layer.parent_id,
                    locked: layer.locked,
                    ..Layer::default()
                })
            })
            .collect::<Result<Vec<_>, &str>>()?;
        let tree = Tree::build(&layers, true).map_err(|error| error.error)?;
        let destination = placement
            .get("targetId")
            .zip(placement["zone"].as_str())
            .and_then(|(target, zone)| tree.material_destination(target, zone))
            .ok_or("材质的放置位置已变化或被锁定")?;
        let (index, parent) = destination;
        updates[0].parent_id = parent.map(|parent| layers[parent].id.as_str());
        let copies = preset.iter().zip(&updates).map(|(layer, update)| {
            let mut copy = layer.clone();
            copy.id = update.id.to_owned();
            copy.parent_id = update.parent_id.map(str::to_owned);
            copy
        });
        let existing = layers.len();
        let mut combined = layers.clone();
        combined.splice(index..index, copies);
        let tree = Tree::build(&combined, true).map_err(|error| error.error)?;
        // Map the ordered tree to the original records and appended copies.
        tree.ordered
            .into_iter()
            .map(|i| {
                if i < index {
                    i
                } else if i < index + preset.len() {
                    existing + i - index
                } else {
                    i - preset.len()
                }
            })
            .collect::<Vec<_>>()
    } else {
        (0..project_layers.len() + preset.len()).collect()
    };
    let layers = recipe
        .layers
        .iter()
        .zip(&updates)
        .enumerate()
        .map(|(index, (&raw, update))| copy_layer(raw, update, (index == 0).then_some(name), true))
        .collect::<Result<Vec<_>, _>>()?;
    let documents = document_names(&documents, existing_names)
        .iter()
        .zip(&documents)
        .map(|(name, document)| Ok((document.copy_id, copy_document(document, name)?)))
        .collect::<Result<IndexMap<_, _>, &str>>()?;
    let has_documents = !documents.is_empty();
    project_documents.extend(
        documents
            .iter()
            .map(|(&id, doc)| (id.to_owned(), doc.as_ref())),
    );
    let combined: Vec<_> = project_layers
        .into_iter()
        .chain(layers.iter().map(Box::as_ref))
        .collect();
    #[derive(Serialize)]
    struct Applied<'a> {
        layers: Vec<&'a RawValue>,
        documents: Option<Records<'a>>,
    }
    serialize(Applied {
        layers: order.into_iter().map(|index| combined[index]).collect(),
        documents: has_documents.then_some(project_documents),
    })
}

fn raw(value: impl Serialize) -> Result<Box<RawValue>, &'static str> {
    serde_json::value::to_raw_value(&value).map_err(|_| INVALID)
}

fn replace_records<'a>(
    source: &'a RawValue,
    replacements: &[(&str, &'a RawValue)],
) -> Result<Box<RawValue>, &'static str> {
    let mut record: Records<'_> = parse(source)?;
    record.extend(
        replacements
            .iter()
            .map(|(key, value)| (key.to_string(), *value)),
    );
    raw(record)
}

fn rewrite_sources(
    source: &RawValue,
    updates: &[(usize, &str)],
    update: impl Fn(&RawValue, &str) -> Result<Box<RawValue>, &'static str>,
) -> Result<Box<RawValue>, &'static str> {
    let mut items: Vec<&RawValue> = parse(source)?;
    let originals = items.as_slice();
    let edits = updates
        .iter()
        .map(|&(index, target)| {
            let item = originals.get(index).ok_or(INVALID)?;
            Ok((index, update(item, target)?))
        })
        .collect::<Result<Vec<_>, &'static str>>()?;
    for (index, item) in &edits {
        items[*index] = item;
    }
    raw(items)
}

fn copy_layer(
    source: &RawValue,
    update: &LayerCopy<'_>,
    name: Option<&RawValue>,
    set_parent: bool,
) -> Result<Box<RawValue>, &'static str> {
    let mut record: Records<'_> = parse(source)?;
    // Copies and shelf presets are independent from the originating UV sets.
    record.shift_remove("instanceId");
    let id = raw(update.id)?;
    let parent = raw(update.parent_id)?;
    let material = update.material_id.map(raw).transpose()?;
    let maps = update.document_maps.as_ref().map(raw).transpose()?;
    let mask = if update.anchors.is_empty() {
        None
    } else {
        Some(rewrite_sources(
            record.get("maskEffects").ok_or(INVALID)?,
            &update.anchors,
            |effect, id| replace_records(effect, &[("source", &raw(id)?)]),
        )?)
    };
    record.insert("id".into(), &id);
    if set_parent {
        record.insert("parentId".into(), &parent);
    }
    for (key, value) in [
        ("materialId", material.as_deref()),
        ("documentMaps", maps.as_deref()),
        ("maskEffects", mask.as_deref()),
        ("name", name),
    ] {
        if let Some(value) = value {
            record.insert(key.into(), value);
        }
    }
    raw(record)
}

pub(super) fn duplicate_layer(
    source: &RawValue,
    id: &str,
    parent_id: Option<&str>,
    anchors: Vec<(usize, &str)>,
    name: Option<&RawValue>,
) -> Result<Box<RawValue>, &'static str> {
    copy_layer(
        source,
        &LayerCopy {
            id,
            parent_id,
            anchors,
            material_id: None,
            document_maps: None,
        },
        name,
        parent_id.is_some(),
    )
}

fn describe_document<'a>(
    id: &str,
    source: &'a RawValue,
    ids: &'a HashMap<String, String>,
) -> Result<DocumentCopy<'a>, &'static str> {
    #[derive(Deserialize)]
    struct Document<'a> {
        #[serde(borrow)]
        name: &'a RawValue,
        layers: Vec<EmbeddedLayer>,
    }
    let document: Document<'_> = parse(source)?;
    let copy_id = ids.get(id).ok_or(INVALID)?;
    let embeds = document
        .layers
        .into_iter()
        .enumerate()
        .filter_map(|(index, layer)| layer.embedded.map(|embedded| (index, embedded)))
        .map(|(index, embedded)| {
            let id = embedded
                .document_id
                .and_then(|id| ids.get(&id))
                .ok_or("找不到内嵌对象源稿")?;
            Ok((index, id.as_str()))
        })
        .collect::<Result<Vec<_>, &'static str>>()?;
    Ok(DocumentCopy {
        source,
        copy_id,
        name: utf16(document.name)?,
        embeds,
    })
}

pub(super) fn utf16_json(name: &[u16]) -> Result<Box<RawValue>, &'static str> {
    if let Ok(text) = String::from_utf16(name) {
        return raw(text);
    }
    use std::fmt::Write as _;
    let mut json = String::with_capacity(2 + name.len() * 6);
    json.push('"');
    for unit in name {
        write!(json, r"\u{unit:04x}").expect("write JSON escape to String");
    }
    json.push('"');
    RawValue::from_string(json).map_err(|_| INVALID)
}

fn copy_document(document: &DocumentCopy<'_>, name: &[u16]) -> Result<Box<RawValue>, &'static str> {
    let mut fields: Records<'_> = parse(document.source)?;
    let name = utf16_json(name)?;
    let layers = if document.embeds.is_empty() {
        None
    } else {
        Some(rewrite_sources(
            fields.get("layers").ok_or(INVALID)?,
            &document.embeds,
            |layer, id| {
                let mut fields: Records<'_> = parse(layer)?;
                let reference = replace_records(
                    fields.get("embedded").ok_or(INVALID)?,
                    &[("documentId", &raw(id)?)],
                )?;
                fields.insert("embedded".into(), &reference);
                raw(fields)
            },
        )?)
    };
    fields.insert("name".into(), &name);
    if let Some(layers) = &layers {
        fields.insert("layers".into(), layers);
    }
    raw(fields)
}

fn capture(
    layers: &[&RawValue],
    group_id: &str,
    materials: &Records<'_>,
    document_records: &Records<'_>,
    asset_metadata: &HashMap<String, ImageAsset>,
) -> Result<Vec<u8>, String> {
    let metadata = layers
        .iter()
        .map(|raw| read_layer(raw))
        .collect::<Result<Vec<_>, _>>()?;
    let group = metadata
        .iter()
        .position(|layer| layer.id == group_id && layer.group())
        .ok_or("请在材质图层中选择文件夹")?;
    let tree = Tree::build(&metadata, true).map_err(|error| error.error)?;
    let indices = tree.material_subtree(group);
    if indices.iter().all(|&index| tree.layers[index].group()) {
        return Err("请先在文件夹中添加材质图层".into());
    }
    let anchors = tree.anchor_copies(&indices);
    if tree.has_outside_anchors(&indices, &anchors) {
        return Err(EXTERNAL.into());
    }
    let mut captured = Preset {
        version: 1,
        layers: Vec::with_capacity(indices.len()),
        materials: Records::new(),
        documents: Records::new(),
    };
    let mut document_ids = IndexSet::new();
    for &index in &indices {
        let layer: CaptureLayer<'_> = parse(layers[index])?;
        let mut spatial =
            tree.layers[index].kind == "decal" && layer.space.as_deref() != Some("uv");
        for stroke in layer.strokes.iter().chain(&layer.mask_strokes).flatten() {
            spatial |= spatial_stroke(stroke)?;
            if spatial {
                break;
            }
        }
        let label = || {
            layer
                .name
                .and_then(|name| utf16(name).ok())
                .map(|units| String::from_utf16_lossy(&units))
                .unwrap_or_default()
        };
        if spatial {
            return Err(format!(
                "「{}」包含绑定原模型的笔触或投影。可用 UV 贴图或生成器制作可复用的图层。",
                label()
            ));
        }
        if let Some(id) = layer.material_id.filter(|id| !id.is_empty()) {
            let value = materials.get(&id).ok_or("智能材质引用的库材质不存在")?;
            captured.materials.insert(id, value);
        }
        for id in layer
            .document_maps
            .into_iter()
            .flat_map(|maps| maps.into_values())
        {
            if !document_records.contains_key(&id) {
                return Err(format!("「{}」引用的贴图已不存在", label()));
            }
            document_ids.insert(id);
        }
    }
    if !document_ids.is_empty() {
        let documents = document_index(document_records);
        let nested = embedded_dependencies(
            &documents,
            document_ids
                .iter()
                .flat_map(|id| documents[id.as_str()].iter().flatten().map(String::as_str)),
        )?;
        for id in document_ids.iter().map(String::as_str).chain(nested) {
            captured.documents.insert(id.into(), document_records[id]);
        }
    }
    let mut root: Records<'_> = parse(layers[group])?;
    let no_parent = RawValue::NULL;
    root.insert("parentId".into(), no_parent);
    let root = serde_json::value::to_raw_value(&root).map_err(|_| INVALID)?;
    captured.layers.push(&root);
    captured
        .layers
        .extend(indices.into_iter().skip(1).map(|index| layers[index]));
    let dependencies = assets(&captured)?;
    for resource in captured.materials.values() {
        library::compile_material(&graph(resource)?, asset_metadata)?;
    }
    serialize(CapturePlan {
        preset: Some(captured),
        dependencies,
        ..CapturePlan::default()
    })
}

fn spatial_stroke(raw: &RawValue) -> Result<bool, &'static str> {
    let stroke: Records<'_> = parse(raw)?;
    let enabled = |key: &str| {
        stroke
            .get(key)
            .is_some_and(|value| !matches!(value.get(), "false" | "null" | "0" | r#""""#))
    };
    Ok(if stroke.contains_key("strokeBlock") {
        stroke
            .get("bindings")
            .is_some_and(|values| values.get().starts_with('[') && values.get() != "[]")
    } else {
        !stroke.get("uv").is_some_and(|value| value.get() == "true")
            && !enabled("transformUV")
            && !enabled("clearUV")
    })
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Embed {
    document_id: Option<String>,
}

#[derive(Deserialize)]
struct EmbeddedLayer {
    embedded: Option<Embed>,
}

fn document_index(records: &Records<'_>) -> Documents {
    #[derive(Deserialize)]
    struct Document {
        layers: Vec<Option<EmbeddedLayer>>,
    }
    records
        .iter()
        .map(|(id, raw)| {
            let dependencies = parse::<Document>(raw).ok().map(|doc| {
                doc.layers
                    .into_iter()
                    .flatten()
                    .filter_map(|layer| layer.embedded)
                    .map(|embed| embed.document_id.unwrap_or_default())
                    .collect()
            });
            (id.clone(), dependencies)
        })
        .collect()
}

fn utf16(raw: &RawValue) -> Result<Vec<u16>, &'static str> {
    if let Ok(value) = parse::<String>(raw) {
        return Ok(value.encode_utf16().collect());
    }
    // JSON emitted by the project can retain isolated UTF-16 surrogates.
    let mut rest = raw
        .get()
        .strip_prefix('"')
        .and_then(|s| s.strip_suffix('"'))
        .ok_or(INVALID)?;
    let mut units = Vec::new();
    while let Some((plain, escape)) = rest.split_once('\\') {
        units.extend(plain.encode_utf16());
        let unit = match escape.as_bytes().first() {
            Some(b'u') => {
                let unit = u16::from_str_radix(escape.get(1..5).ok_or(INVALID)?, 16)
                    .map_err(|_| INVALID)?;
                units.push(unit);
                rest = &escape[5..];
                continue;
            }
            Some(b'n') => b'\n',
            Some(b'r') => b'\r',
            Some(b't') => b'\t',
            Some(b'b') => 8,
            Some(b'f') => 12,
            Some(byte @ (b'"' | b'/' | b'\\')) => *byte,
            _ => return Err(INVALID),
        };
        units.push(u16::from(unit));
        rest = &escape[1..];
    }
    units.extend(rest.encode_utf16());
    Ok(units)
}

#[derive(Deserialize)]
struct LayerAssets {
    #[serde(rename="maskEffects",default)]
    effects: Vec<Value>,
    image: Option<String>,
    mask: Option<String>,
    maps: Option<IndexMap<String, Option<String>>>,
}

#[derive(Deserialize)]
struct MaterialAsset {
    graph: AssetGraph,
}
#[derive(Deserialize)]
struct AssetGraph {
    nodes: Vec<AssetNode>,
}
#[derive(Deserialize)]
struct AssetNode {
    #[serde(rename = "type")]
    kind: String,
    params: AssetParams,
}
#[derive(Deserialize)]
struct AssetParams {
    asset: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct DocumentLayerAssets {
    asset: Option<String>,
    raster: Option<String>,
    clone_sources: Option<Vec<Option<String>>>,
    selection_sources: Option<Vec<Option<String>>>,
    brush_sources: Option<Vec<Option<String>>>,
}
#[derive(Deserialize)]
struct DocumentSelection {
    coverage: Option<String>,
}
#[derive(Deserialize)]
struct DocumentAssets {
    layers: Vec<DocumentLayerAssets>,
    selections: Option<Vec<DocumentSelection>>,
}

fn assets(preset: &Preset<'_>) -> Result<IndexSet<String>, &'static str> {
    let mut result = IndexSet::new();
    for &raw in &preset.layers {
        let layer: LayerAssets = parse(raw)?;
        result.extend(layer.effects.iter().filter_map(|e| e["asset"].as_str().map(str::to_owned)));
        result.extend(
            layer.image.into_iter().chain(layer.mask).chain(
                layer
                    .maps
                    .into_iter()
                    .flat_map(IndexMap::into_values)
                    .flatten(),
            ),
        );
    }
    for raw in preset.materials.values() {
        let material: MaterialAsset = parse(raw)?;
        result.extend(
            material
                .graph
                .nodes
                .into_iter()
                .filter(|node| node.kind == "image")
                .filter_map(|node| node.params.asset),
        );
    }
    for raw in preset.documents.values() {
        let document: DocumentAssets = parse(raw)?;
        for layer in document.layers {
            result.extend(
                layer.asset.into_iter().chain(layer.raster).chain(
                    [
                        layer.clone_sources,
                        layer.selection_sources,
                        layer.brush_sources,
                    ]
                    .into_iter()
                    .flatten()
                    .flatten()
                    .flatten(),
                ),
            );
        }
        result.extend(
            document
                .selections
                .into_iter()
                .flatten()
                .filter_map(|selection| selection.coverage),
        );
    }
    result.shift_remove("");
    Ok(result)
}

fn embedded_dependencies<'a>(
    documents: &'a Documents,
    roots: impl IntoIterator<Item = &'a str>,
) -> Result<IndexSet<&'a str>, &'static str> {
    fn visit<'a>(
        documents: &'a Documents,
        id: &'a str,
        stack: &mut HashSet<&'a str>,
        finished: &mut IndexSet<&'a str>,
    ) -> Result<(), &'static str> {
        if finished.contains(id) {
            return Ok(());
        }
        if !stack.insert(id) {
            return Err("内嵌对象不能循环引用");
        }
        let children = documents
            .get(id)
            .and_then(Option::as_ref)
            .ok_or("找不到内嵌对象源稿")?;
        for child in children {
            visit(documents, child, stack, finished)?;
        }
        stack.remove(id);
        finished.insert(id);
        Ok(())
    }
    let (mut stack, mut found) = (HashSet::new(), IndexSet::new());
    for id in roots {
        visit(documents, id, &mut stack, &mut found)?;
    }
    Ok(found)
}

fn document_names(documents: &[DocumentCopy<'_>], existing: Vec<Vec<u16>>) -> Vec<Vec<u16>> {
    let mut used: HashSet<_> = existing.into_iter().collect();
    documents
        .iter()
        .map(|document| {
            let mut name = document.name.clone();
            let mut sequence = 2;
            while !used.insert(name.clone()) {
                let suffix: Vec<_> = format!(" · {sequence}").encode_utf16().collect();
                let prefix = document.name.len().min(100 - suffix.len());
                name = document.name[..prefix]
                    .iter()
                    .chain(&suffix)
                    .copied()
                    .collect();
                sequence += 1;
            }
            name
        })
        .collect()
}
