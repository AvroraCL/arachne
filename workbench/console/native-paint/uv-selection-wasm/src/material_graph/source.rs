//! Imported maps feed the source fill before paint strokes and masks. A second
//! pass shades the resulting stack. Never sample the source twice.
use super::{
    schema::{self, SCHEMA},
    Domain, GRAPH,
};
use serde_json::{json, Map, Value};
use std::collections::HashSet;

fn link(from: &str, output: &str, to: &str, input: &str) -> Value {
    json!({"from":{"node":from,"port":output},"to":{"node":to,"port":input}})
}

pub(super) fn graph(
    values: &Map<String, Value>,
    channels: &[String],
    layer: Option<&Value>,
) -> Result<Value, &'static str> {
    let ports = SCHEMA.ui["channels"].as_object().unwrap();
    let mut nodes = Vec::new();
    let mut links = Vec::new();
    let maps = layer.and_then(|l| l["maps"].as_object());
    let mut row = 0;
    for (key, desc) in ports {
        let texture = maps.and_then(|m| m.get(key)).and_then(Value::as_str);
        if texture.is_none() && (layer.is_some() || !channels.contains(key)) {
            continue;
        }
        let id = format!("source-{key}");
        let y = 40. + row as f64 * 108.;
        let mut image = schema::node(Domain::Material, "image", &id, 40., y)?;
        image["params"] = json!({"asset":texture.unwrap_or(""),"colorSpace":if desc["srgb"]==true{"srgb"}else{"linear"}});
        image["ui"] = json!({"label":format!("{} · 图像纹理",desc["name"].as_str().unwrap())});
        nodes.push(image);
        if key == "normal" {
            nodes.push(schema::node(
                Domain::Material,
                "normalMap",
                "source-normal-map",
                310.,
                y - 50.,
            )?);
            links.push(link(&id, "color", "source-normal-map", "color"));
            links.push(link("source-normal-map", "normal", "paint", key));
        } else {
            links.push(link(
                &id,
                if desc["type"] == "scalar" {
                    "value"
                } else {
                    "color"
                },
                "paint",
                key,
            ));
        }
        row += 1;
    }
    let x = if nodes.iter().any(|n| n["type"] == "normalMap") {
        586.
    } else {
        330.
    };
    if row > 0 {
        let mut stack = schema::node(Domain::Material, "sourceStack", "paint", x, 62.)?;
        stack["params"]["layerId"] = json!(layer.and_then(|l| l["id"].as_str()).unwrap_or(""));
        nodes.push(stack);
        for key in ports.keys().filter(|k| channels.contains(k)) {
            links.push(link("paint", key, "pbr", key));
        }
    }
    let x = if row > 0 { x + 300. } else { 40. };
    let mut surface = schema::node(Domain::Material, "principled", "pbr", x, 40.)?;
    surface["params"]
        .as_object_mut()
        .unwrap()
        .extend(values.clone());
    nodes.push(surface);
    nodes.push(schema::node(
        Domain::Material,
        "output",
        "output",
        x + 290.,
        70.,
    )?);
    links.push(link("pbr", "surface", "output", "surface"));
    Ok(json!({"version":1,"material":Domain::Material.as_str(),"nodes":nodes,"links":links}))
}

// Secondary GLB slots are extracted lazily in the first editing transaction.
// Resolve by semantic channel, never by filename or global asset order.
pub(super) fn bind(mut graph: Value, layer: &Value) -> Result<Value, &'static str> {
    let nodes = graph["nodes"].as_array_mut().ok_or(GRAPH)?;
    let id = layer["id"].as_str().ok_or("缺少原始贴图层")?;
    for n in nodes {
        if n["type"] == "sourceStack" && n["params"]["layerId"] == "" {
            n["params"]["layerId"] = json!(id);
        }
        if n["type"] == "image" && n["params"]["asset"] == "" {
            if let Some(k) = n["id"].as_str().and_then(|s| s.strip_prefix("source-")) {
                let asset = layer["maps"][k].as_str().ok_or("原始贴图与材质槽不匹配")?;
                n["params"]["asset"] = json!(asset);
            }
        }
    }
    Ok(graph)
}

// Leaving the original wiring intact must keep the exact GLB sampler, even
// after the graph has been saved (e.g. by dragging a node).
pub(super) fn original(plan: &Value, maps: &Map<String, Value>) -> bool {
    let nodes = plan["nodes"].as_array().unwrap();
    let inputs = nodes[nodes.len() - 2]["inputs"].as_object().unwrap();
    let find = |link: &Value| nodes.iter().find(|n| n["id"] == link["node"]);
    inputs.len() == maps.len()
        && inputs.iter().all(|(key, link)| {
            let desc = &SCHEMA.ui["channels"][key];
            let link = if key == "normal" {
                let Some(n) = find(link) else { return false };
                if n["type"] != "normalMap"
                    || n["params"]["strength"].as_f64() != Some(1.)
                    || n["params"]["flipY"] != false
                    || n["inputs"].get("strength").is_some()
                {
                    return false;
                }
                &n["inputs"]["color"]
            } else {
                link
            };
            let Some(n) = find(link) else { return false };
            n["type"] == "image"
                && n["inputs"].get("uv").is_none()
                && link["port"]
                    == if desc["type"] == "scalar" {
                        "value"
                    } else {
                        "color"
                    }
                && maps.get(key) == Some(&n["params"]["asset"])
                && n["params"]["colorSpace"].as_str().unwrap_or("srgb")
                    == if desc["srgb"] == true {
                        "srgb"
                    } else {
                        "linear"
                    }
        })
}

// Nodes arrive in topological order. Retain shared branches in both passes.
fn upstream(nodes: &[Value], inputs: &Value) -> Vec<Value> {
    let mut ids = HashSet::<String>::new();
    let add = |ids: &mut HashSet<String>, values: &Value| {
        for v in values.as_object().into_iter().flat_map(|m| m.values()) {
            if let Some(id) = v["node"].as_str() {
                ids.insert(id.to_owned());
            }
        }
    };
    add(&mut ids, inputs);
    let mut result = Vec::new();
    for node in nodes.iter().rev() {
        if ids.contains(node["id"].as_str().unwrap()) {
            add(&mut ids, &node["inputs"]);
            result.push(node.clone());
        }
    }
    result.reverse();
    result
}

pub(super) fn lower(plan: &mut Value) -> Result<(), &'static str> {
    let output = plan["output"].clone();
    let nodes = plan["nodes"].as_array_mut().ok_or(GRAPH)?;
    let i = nodes
        .iter()
        .position(|n| n["type"] == "sourceStack")
        .ok_or(GRAPH)?;
    let inputs = nodes[i]["inputs"].clone();
    let id = nodes[i]["id"].clone();
    let layer = nodes[i]["params"]["layerId"].clone();
    let mut fill = upstream(&nodes[..i], &inputs);
    if fill
        .iter()
        .any(|n| n["type"] == "paint" || n["type"] == "sourceStack")
    {
        return Err("源贴图不能引用已合成的图层");
    }
    let defaults = SCHEMA.specs(Domain::Material)["pbr"].defaults.clone();
    fill.push(json!({"id":id,"type":"pbr","params":defaults,"inputs":inputs}));
    fill.push(json!({"id":output,"type":"output","params":{},"inputs":{"surface":{"node":id,"port":"surface"}}}));
    nodes[i] = json!({"id":id,"type":"paint","params":{},"inputs":{}});
    *nodes = upstream(nodes, &json!({"surface":{"node":output}}));
    plan["sourceFill"] = json!({"layer":layer,"plan":{"version":1,"nodes":fill,"output":output}});
    Ok(())
}
