//! Compile the graphs and channel metadata used by an entire paint stack.

use super::{schema::SCHEMA, Action, Domain, ImageAsset, Request, GRAPH};
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};
use std::collections::{BTreeSet, HashMap};

#[derive(Default, Deserialize)]
#[serde(default, rename_all = "camelCase")]
struct Layer {
    id: Option<String>,
    material_id: Option<String>,
    channels: Value,
    document_maps: Map<String, Value>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Input {
    #[serde(default)]
    graph: Value,
    #[serde(default)]
    base: Value,
    #[serde(default)]
    base_channels: Value,
    layers: Vec<Layer>,
    #[serde(default)]
    fills: Map<String, Value>,
    #[serde(default)]
    assets: HashMap<String, ImageAsset>,
    #[serde(default)]
    host_assets: bool,
    #[serde(default)]
    channels_only: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Binding<'a> {
    #[serde(skip_serializing_if = "Option::is_none")]
    id: Option<&'a str>,
    document_maps: &'a Map<String, Value>,
}

#[cfg(not(target_arch = "wasm32"))]
pub(crate) fn asset_metadata(paint: &Value) -> Result<Map<String, Value>, &'static str> {
    let assets = paint["assets"].as_object().ok_or("素材列表无效")?;
    assets
        .iter()
        .map(|(id, asset)| {
            if !asset.is_object() {
                return Err("涂装素材登记无效");
            }
            let metadata = json!({
                "width":asset["width"], "height":asset["height"],
                "selection":asset["purpose"]=="selection"
            });
            Ok((id.clone(), metadata))
        })
        .collect()
}

fn active_channels(input: &Input) -> Vec<&'static str> {
    let nodes = input.graph["nodes"].as_array().into_iter().flatten();
    let links = input.graph["links"].as_array().into_iter().flatten();
    SCHEMA.ui["channels"]
        .as_object()
        .unwrap()
        .keys()
        .map(String::as_str)
        .filter(|&key| {
            matches!(key, "color" | "metallic" | "roughness")
                || input.base_channels[key] != false
                    && (input.base.get(key).is_some() || input.base_channels[key] == true)
                || input.layers.iter().any(|layer| layer.channels[key] == true)
                || nodes
                    .clone()
                    .any(|node| matches!(node["type"].as_str(), Some("transparent"|"emission"|"addSurface"|"mixSurface"))
                        || (node["type"] == "pbr" || node["type"]=="principled") && node["params"].get(key).is_some()
                        || node["type"] == "glass" && key == "normal" && node["params"][key] != "#8080ff")
                || links
                    .clone()
                    .any(|link| link["muted"] != true && link["to"]["port"] == key)
        })
        .collect()
}

fn compile(input: Input) -> Result<Value, String> {
    let channels = active_channels(&input);
    if input.channels_only {
        return Ok(json!(channels));
    }
    let compiler = Request {
        domain: Domain::Material,
        action: Action::Compile,
        graph: Value::Null,
        operation: None,
        assets: input.assets,
        host_assets: input.host_assets,
    };
    let material_plan = compiler.compile(&input.graph)?;
    let mut fills = Map::new();
    for id in input
        .layers
        .iter()
        .filter_map(|layer| layer.material_id.as_deref())
        .filter(|id| !id.is_empty())
        .collect::<BTreeSet<_>>()
    {
        let graph = input.fills.get(id).ok_or("填充层引用的材质不存在")?;
        fills.insert(id.to_owned(), compiler.compile_library(graph)?);
    }
    let bindings = input
        .layers
        .iter()
        .filter(|layer| !layer.document_maps.is_empty())
        .map(|layer| Binding {
            id: layer.id.as_deref(),
            document_maps: &layer.document_maps,
        })
        .collect::<Vec<_>>();
    Ok(
        json!({ "activeChannels": channels, "materialPlan": material_plan, "fillMaterialPlans": fills, "bindings": bindings }),
    )
}

pub(crate) fn process(bytes: &[u8]) -> Value {
    serde_json::from_slice(bytes)
        .map_err(|_| GRAPH.to_owned())
        .and_then(compile)
        .unwrap_or_else(|error| json!({ "error": error }))
}
