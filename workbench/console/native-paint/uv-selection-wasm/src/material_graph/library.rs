use super::{exact, id, links, Action, Domain, ImageAsset, Request as GraphRequest, SCHEMA};
use indexmap::IndexSet;
use serde::Deserialize;
use serde_json::{json, Map, Value};
use std::collections::HashMap;

const COMMAND: &str = "资源命令无效";
const COLLECTION: &str = "每个资源库最多 64 项";
const RESOURCE: &str = "资源编号或名称无效";
const BRUSH_IMAGE: &str = "笔刷图片缺失或大于 1024 × 1024";

#[derive(Clone, Copy, Deserialize, PartialEq)]
#[serde(rename_all = "lowercase")]
pub(crate) enum Kind {
    Materials,
    Brushes,
}

#[derive(Deserialize)]
#[serde(tag = "operation", rename_all = "camelCase")]
enum Operation {
    Validate,
    Edit { command: Value, referenced: bool },
    Dependencies { kind: Kind, graph: Value },
    Thumbnail { graph: Value },
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Request {
    #[serde(skip, default = "material_validator")]
    material: GraphRequest,
    #[serde(skip, default = "brush_validator")]
    brush: GraphRequest,
    assets: HashMap<String, ImageAsset>,
    #[serde(default)]
    materials: Value,
    #[serde(default)]
    brushes: Value,
    #[serde(flatten)]
    operation: Operation,
}

fn material_validator() -> GraphRequest {
    GraphRequest {
        action: Action::Edit,
        domain: Domain::Material,
        graph: Value::Null,
        operation: None,
        assets: HashMap::new(),
        host_assets: false,
    }
}

fn brush_validator() -> GraphRequest {
    GraphRequest {
        action: Action::EvaluateBrush,
        domain: Domain::Brush,
        ..material_validator()
    }
}

pub(crate) fn process(bytes: &[u8]) -> Value {
    match serde_json::from_slice::<Request>(bytes)
        .map_err(|_| COMMAND.to_owned())
        .and_then(run)
    {
        Ok(value) => value,
        Err(error) => json!({ "error": error }),
    }
}

fn run(mut request: Request) -> Result<Value, String> {
    request.material.assets = request.assets.clone();

    let (command, referenced) = match &request.operation {
        Operation::Dependencies { kind, graph } => return request.dependencies(*kind, graph),
        Operation::Thumbnail { graph } => return Ok(material_thumbnail(graph)),
        Operation::Validate => return request.validate(),
        Operation::Edit {
            command,
            referenced,
        } => (command, *referenced),
    };
    let (kind, key, action) = command_fields(command)?;
    let collection = match kind {
        Kind::Materials => &mut request.materials,
        Kind::Brushes => &mut request.brushes,
    };
    if collection.is_null() {
        *collection = Value::Object(Map::new());
    }
    let entries = collection.as_object_mut().ok_or(COLLECTION)?;
    let current = entries.get(key).filter(|item| !item.is_null());
    if action == "remove" {
        if current.is_none() {
            return Err("资源不存在".into());
        }
        if kind == Kind::Materials && referenced {
            return Err("材质仍被填充层引用，请先解除引用".into());
        }
        return Ok(Value::Null);
    }
    let error = "资源已存在或不存在";
    if !matches!(action, "create" | "update") || (action == "create") == current.is_some() {
        return Err(error.into());
    }
    let patch = exact(&command["patch"], &["name", "graph"]).ok_or(error)?;
    let mut item = current
        .and_then(Value::as_object)
        .cloned()
        .unwrap_or_default();
    item.extend(patch.clone());
    let item = Value::Object(item);
    entries.insert(key.into(), item.clone());
    request.validate()?;
    Ok(item)
}

fn material_thumbnail(graph: &Value) -> Value {
    fn swatch(node: &Value) -> Option<&str> {
        node["params"]["color"]
            .as_str()
            .filter(|color| !color.is_empty())
    }
    let nodes = graph["nodes"].as_array().map_or(&[][..], Vec::as_slice);
    let node_of_type = |kind| nodes.iter().find(|node| node["type"] == kind);
    let pbr = node_of_type("pbr");
    let color = node_of_type("color")
        .and_then(swatch)
        .or_else(|| pbr.and_then(swatch))
        .unwrap_or("#808080");

    let texture = (|| {
        let connections = links(graph).ok()?;
        let pbr = pbr?["id"].as_str()?;
        let mut source = connections
            .iter()
            .find(|link| link.to.node == pbr && link.to.port == "color")?
            .from
            .node;
        for _ in nodes {
            let node = nodes.iter().find(|node| node["id"] == source)?;
            match node["type"].as_str()? {
                "image" => return node["params"]["asset"].as_str().filter(|id| !id.is_empty()),
                "reroute" => {
                    source = connections
                        .iter()
                        .find(|link| link.to.node == source)?
                        .from
                        .node;
                }
                _ => break,
            }
        }
        None
    })();
    json!({"color":color,"asset":texture})
}

fn command_fields(command: &Value) -> Result<(Kind, &str, &str), &'static str> {
    exact(command, &["op", "library", "id", "action", "patch"]).ok_or(COMMAND)?;
    let kind = match command["library"].as_str() {
        Some("materials") => Kind::Materials,
        Some("brushes") => Kind::Brushes,
        _ => return Err(COMMAND),
    };
    let key = command["id"]
        .as_str()
        .filter(|key| id(key))
        .ok_or(COMMAND)?;
    Ok((kind, key, command["action"].as_str().unwrap_or_default()))
}

fn name_ok(value: &Value) -> bool {
    let Some(units) = value
        .as_array()
        .filter(|units| (1..=100).contains(&units.len()))
    else {
        return false;
    };
    // The project format counts UTF-16 units, including isolated surrogates.
    let mut has_content = false;
    for unit in units {
        let Some(unit) = unit.as_u64().and_then(|unit| u16::try_from(unit).ok()) else {
            return false;
        };
        has_content |= !matches!(unit, 0x9..=0xd | 0x20 | 0xa0 | 0x1680 | 0x2000..=0x200a
            | 0x2028..=0x2029 | 0x202f | 0x205f | 0x3000 | 0xfeff);
    }
    has_content
}

impl Request {
    fn validate(&self) -> Result<Value, String> {
        for (kind, collection) in [
            (Kind::Materials, &self.materials),
            (Kind::Brushes, &self.brushes),
        ] {
            if collection.is_null() {
                continue;
            }
            let entries = collection
                .as_object()
                .filter(|items| items.len() <= 64)
                .ok_or(COLLECTION)?;
            for (key, item) in entries {
                if !id(key) || exact(item, &["name", "graph"]).is_none() || !name_ok(&item["name"])
                {
                    return Err(RESOURCE.into());
                }
                self.validate_graph(kind, &item["graph"])?;
                if kind == Kind::Brushes {
                    self.image_ids(kind, &item["graph"])?;
                }
            }
        }
        Ok(Value::Null)
    }

    fn validate_graph(&self, kind: Kind, graph: &Value) -> Result<(), String> {
        match kind {
            Kind::Materials => self.material.compile_library(graph)?,
            Kind::Brushes => self.brush.compile(graph)?,
        };
        Ok(())
    }

    fn dependencies(&self, kind: Kind, graph: &Value) -> Result<Value, String> {
        Ok(json!(graph_dependencies(kind, graph, &self.assets)?))
    }

    fn image_ids<'a>(&self, kind: Kind, graph: &'a Value) -> Result<IndexSet<&'a str>, String> {
        image_ids(kind, graph, &self.assets)
    }
}

pub(crate) fn compile_material(
    graph: &Value,
    assets: &HashMap<String, ImageAsset>,
) -> Result<(), String> {
    GraphRequest {
        assets: assets.clone(),
        ..material_validator()
    }
    .compile_library(graph)?;
    Ok(())
}

pub(crate) fn graph_dependencies<'a>(
    kind: Kind,
    graph: &'a Value,
    assets: &HashMap<String, ImageAsset>,
) -> Result<IndexSet<&'a str>, String> {
    match kind {
        Kind::Materials => compile_material(graph, assets)?,
        Kind::Brushes => {
            brush_validator().compile(graph)?;
        }
    }
    image_ids(kind, graph, assets)
}

fn image_ids<'a>(
    kind: Kind,
    graph: &'a Value,
    assets: &HashMap<String, ImageAsset>,
) -> Result<IndexSet<&'a str>, String> {
    let (node_type, fields) = match kind {
        Kind::Materials => ("image", vec!["asset"]),
        Kind::Brushes => (
            "brush",
            SCHEMA.brush_images.iter().map(String::as_str).collect(),
        ),
    };
    let ids: IndexSet<_> = graph["nodes"]
        .as_array()
        .expect("validated library graph")
        .iter()
        .filter(|node| node["type"] == node_type)
        .flat_map(|node| {
            fields
                .iter()
                .filter_map(|key| node["params"][*key].as_str())
        })
        .filter(|id| !id.is_empty())
        .collect();
    if kind == Kind::Brushes
        && ids
            .iter()
            .any(|id| !assets.get(*id).is_some_and(|asset| asset.valid_brush()))
    {
        return Err(BRUSH_IMAGE.into());
    }
    Ok(ids)
}
