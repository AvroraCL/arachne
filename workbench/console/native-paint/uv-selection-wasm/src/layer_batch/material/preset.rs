//! Portable smart material planning. Stroke and image data stay outside WASM.
use super::super::{Layer, Tree, LAYER_LIMIT};
use indexmap::{IndexMap, IndexSet};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};

const INVALID: &str = "智能材质格式无效";
const EXTERNAL: &str = "请将引用的锚点一并放入智能材质文件夹";
type Documents = IndexMap<String, Option<Vec<String>>>;

#[derive(Deserialize)]
#[serde(
    tag = "operation",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
enum Request {
    Capture {
        tree: Vec<Layer>,
        layers: Vec<CaptureLayer>,
        group_id: String,
        documents: Documents,
    },
    Assets {
        layers: Vec<LayerAssets>,
        materials: Vec<Vec<AssetNode>>,
        documents: Vec<Vec<String>>,
    },
    EmbeddedDependencies {
        documents: Documents,
        roots: Vec<String>,
    },
    Apply {
        layers: Vec<Layer>,
        preset: Vec<Layer>,
        references: Vec<References>,
        version: Value,
        layer_ids: Vec<String>,
        material_ids: HashMap<String, String>,
        documents: Vec<DocumentCopy>,
        existing_names: Vec<Vec<u16>>,
        document_limit: usize,
        placement: Option<Value>,
    },
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct CaptureLayer {
    label: Vec<u16>,
    space: Option<String>,
    strokes: Vec<Stroke>,
    #[serde(flatten)]
    references: References,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct References {
    material_id: Option<String>,
    document_maps: Option<IndexMap<String, String>>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Stroke {
    uv: bool,
    transform_uv: bool,
    clear_uv: bool,
    block: bool,
    has_bindings: bool,
}

#[derive(Deserialize)]
struct LayerAssets {
    image: Option<String>,
    mask: Option<String>,
    #[serde(default)]
    maps: Vec<Option<String>>,
}

#[derive(Deserialize)]
struct AssetNode {
    kind: String,
    asset: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct DocumentCopy {
    id: String,
    copy_id: String,
    name: Vec<u16>,
    embeds: Vec<(usize, String)>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct LayerCopy<'a> {
    id: &'a str,
    parent_id: Option<&'a str>,
    anchors: Vec<(usize, &'a str)>,
    #[serde(skip_serializing_if = "Option::is_none")]
    material_id: Option<&'a str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    document_maps: Option<IndexMap<&'a str, &'a str>>,
}

pub(crate) fn plan(bytes: &[u8]) -> Value {
    match serde_json::from_slice::<Request>(bytes)
        .map_err(|_| INVALID.to_owned())
        .and_then(run)
    {
        Ok(result) => result,
        Err(error) => json!({ "error": error }),
    }
}

fn run(request: Request) -> Result<Value, String> {
    match request {
        Request::Capture {
            tree,
            layers,
            group_id,
            documents,
        } => capture(&tree, &layers, &group_id, &documents),
        Request::Assets {
            layers,
            materials,
            documents,
        } => {
            let dependencies: IndexSet<_> = layers
                .iter()
                .flat_map(|layer| {
                    layer
                        .image
                        .iter()
                        .chain(layer.mask.iter())
                        .chain(layer.maps.iter().flatten())
                })
                .chain(
                    materials
                        .iter()
                        .flatten()
                        .filter(|node| node.kind == "image")
                        .filter_map(|node| node.asset.as_ref()),
                )
                .chain(documents.iter().flatten())
                .filter(|id| !id.is_empty())
                .collect();
            Ok(json!(dependencies))
        }
        Request::EmbeddedDependencies { documents, roots } => Ok(json!(embedded_dependencies(
            &documents,
            roots.iter().map(String::as_str)
        )?)),
        Request::Apply {
            layers,
            preset,
            references,
            version,
            layer_ids,
            material_ids,
            documents,
            existing_names,
            document_limit,
            placement,
        } => {
            if version.as_f64() != Some(1.0)
                || !preset.first().is_some_and(Layer::group)
                || preset.len() != references.len()
                || preset.len() != layer_ids.len()
            {
                return Err(INVALID.into());
            }
            if layers.len() + preset.len() > LAYER_LIMIT {
                return Err("应用智能材质后会超过 64 个材质图层".into());
            }
            if existing_names.len() + documents.len() > document_limit {
                return Err(format!("应用智能材质后会超过 {document_limit} 个贴图文档"));
            }
            let preset_tree = Tree::build(&preset, true).map_err(|error| error.error)?;
            let sources: Vec<_> = (0..preset.len()).collect();
            let anchors = preset_tree.anchor_copies(&sources);
            if preset_tree.has_outside_anchors(&sources, &anchors) {
                return Err(EXTERNAL.into());
            }
            let document_ids: HashMap<_, _> = documents
                .iter()
                .map(|copy| (copy.id.as_str(), copy.copy_id.as_str()))
                .collect();
            let embeds = documents
                .iter()
                .map(|document| {
                    document
                        .embeds
                        .iter()
                        .map(|&(index, ref id)| {
                            document_ids
                                .get(id.as_str())
                                .map(|&copy| (index, copy))
                                .ok_or("找不到内嵌对象源稿")
                        })
                        .collect::<Result<Vec<_>, _>>()
                })
                .collect::<Result<Vec<_>, _>>()?;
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
                                    .copied()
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
            let order = if let Some(placement) = placement {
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
                // Refer back to the host's concatenated original layers and copies.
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
                (0..layers.len() + preset.len()).collect()
            };
            Ok(
                json!({"layers":updates, "order":order, "documentNames":document_names(&documents, existing_names), "embeds":embeds}),
            )
        }
    }
}

fn capture(
    tree: &[Layer],
    layers: &[CaptureLayer],
    group_id: &str,
    documents: &Documents,
) -> Result<Value, String> {
    if tree.len() != layers.len() {
        return Err(INVALID.into());
    }
    let group = tree
        .iter()
        .position(|layer| layer.id == group_id && layer.group())
        .ok_or("请在材质图层中选择文件夹")?;
    let tree = Tree::build(tree, true).map_err(|error| error.error)?;
    let indices = tree.material_subtree(group);
    if indices.iter().all(|&index| tree.layers[index].group()) {
        return Err("请先在文件夹中添加材质图层".into());
    }
    let anchors = tree.anchor_copies(&indices);
    if tree.has_outside_anchors(&indices, &anchors) {
        return Err(EXTERNAL.into());
    }
    let mut material_ids = IndexSet::new();
    let mut document_ids = IndexSet::new();
    for &index in &indices {
        let layer = &layers[index];
        let spatial = tree.layers[index].kind == "decal" && layer.space.as_deref() != Some("uv")
            || layer.strokes.iter().any(|stroke| {
                if stroke.block {
                    stroke.has_bindings
                } else {
                    !stroke.uv && !stroke.transform_uv && !stroke.clear_uv
                }
            });
        if spatial {
            return Err(format!(
                "「{}」包含绑定原模型的笔触或投影。可用 UV 贴图或生成器制作可复用的图层。",
                String::from_utf16_lossy(&layer.label)
            ));
        }
        if let Some(id) = layer
            .references
            .material_id
            .as_ref()
            .filter(|id| !id.is_empty())
        {
            material_ids.insert(id);
        }
        for id in layer
            .references
            .document_maps
            .iter()
            .flat_map(|maps| maps.values())
        {
            if !documents.contains_key(id) {
                return Err(format!(
                    "「{}」引用的贴图已不存在",
                    String::from_utf16_lossy(&layer.label)
                ));
            }
            document_ids.insert(id);
        }
    }
    let nested = embedded_dependencies(
        documents,
        document_ids
            .iter()
            .flat_map(|id| documents[id.as_str()].iter().flatten().map(String::as_str)),
    )?;
    let document_ids: IndexSet<_> = document_ids
        .into_iter()
        .map(String::as_str)
        .chain(nested)
        .collect();
    Ok(json!({"indices":indices, "materialIds":material_ids, "documentIds":document_ids}))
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

fn document_names(documents: &[DocumentCopy], existing: Vec<Vec<u16>>) -> Vec<Vec<u16>> {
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
