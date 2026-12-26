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
    // Node Wrangler's Principled setup puts occlusion first and normal last.
    // Keep the GLB's actual channel assignment instead of guessing from filenames.
    let mut row = 0;
    let keys = [
        ("ao", "Ambient Occlusion"),
        ("color", "Base Color"),
        ("metallic", "Metallic"),
        ("roughness", "Roughness"),
        ("alpha", "Alpha"),
        ("emission", "Emission Color"),
        ("height", "Height"),
        ("normal", "Normal"),
    ];
    for (key, label) in keys {
        let desc = &ports[key];
        let texture = maps.and_then(|m| m.get(key)).and_then(Value::as_str);
        if texture.is_none() && (layer.is_some() || !channels.iter().any(|c| c == key)) {
            continue;
        }
        let id = format!("source-{key}");
        let y = 40. + row as f64 * 256.;
        let mut image = schema::node(Domain::Material, "image", &id, 680., y)?;
        image["params"] = json!({"asset":texture.unwrap_or(""),"colorSpace":if desc["srgb"]==true{"srgb"}else{"linear"}});
        image["ui"] =
            json!({"label":label,"frame":true,"group":"source-textures","title":"Textures"});
        nodes.push(image);
        if key == "normal" {
            nodes.push(schema::node(
                Domain::Material,
                "normalMap",
                "source-normal-map",
                958.,
                y,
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
    if row > 0 {
        let y = if row == 1 { 60. } else { 216. };
        for (kind, x) in [("coordinates", 40.), ("mapping", 232.)] {
            let mut n = schema::node(Domain::Material, kind, &format!("source-{kind}"), x, y)?;
            n["ui"] = json!({"frame":true,"group":"source-mapping-frame","title":"Mapping"});
            nodes.push(n);
        }
        links.push(link("source-coordinates", "uv", "source-mapping", "uv"));
        let (from, port) = if row > 1 {
            let mut dot = schema::node(
                Domain::Material,
                "reroute",
                "source-fan",
                634.,
                30. + row as f64 * 128.,
            )?;
            dot["ui"] = json!({"frame":true,"group":"source-textures","title":"Textures"});
            nodes.push(dot);
            links.push(link("source-mapping", "uv", "source-fan", "input"));
            ("source-fan", "output")
        } else {
            ("source-mapping", "uv")
        };
        for n in nodes.iter().filter(|n| n["type"] == "image") {
            links.push(link(from, port, n["id"].as_str().unwrap(), "uv"));
        }
        let mut stack = schema::node(Domain::Material, "sourceStack", "paint", 1150., 150.)?;
        stack["params"]["layerId"] = json!(layer.and_then(|l| l["id"].as_str()).unwrap_or(""));
        nodes.push(stack);
        for key in ports.keys().filter(|k| channels.contains(k)) {
            links.push(link("paint", key, "pbr", key));
        }
    }
    let x = if row > 0 { 1430. } else { 40. };
    let y = if row > 0 { 96. } else { 40. };
    let mut surface = schema::node(Domain::Material, "principled", "pbr", x, y)?;
    surface["params"]
        .as_object_mut()
        .unwrap()
        .extend(values.clone());
    nodes.push(surface);
    nodes.push(schema::node(
        Domain::Material,
        "output",
        "output",
        x + 266.,
        y,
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

// With no paint to composite, edit the direct texture -> BSDF wires. Only
// collapse one-to-one routes. Custom stack wiring must always stay visible.
pub(super) fn direct(mut graph: Value) -> Result<Value, &'static str> {
    let nodes = graph["nodes"].as_array().ok_or(GRAPH)?;
    let Some(stack) = nodes
        .iter()
        .find(|n| n["type"] == "sourceStack" && n["id"] == "paint")
    else {
        return Ok(Value::Null);
    };
    if stack.get("ui").is_some() || !nodes.iter().any(|n| n["id"] == "source-mapping") {
        return Ok(Value::Null);
    }
    let stack = stack.clone();
    let links = graph["links"].as_array_mut().ok_or(GRAPH)?;
    let mut routes = Vec::new();
    for l in links.iter().filter(|l| l["from"]["node"] == "paint") {
        let key = &l["from"]["port"];
        if l["muted"] == true || l["to"]["node"] != "pbr" || l["to"]["port"] != *key {
            return Ok(Value::Null);
        }
        let Some(src) = links
            .iter()
            .find(|s| s["to"]["node"] == "paint" && s["to"]["port"] == *key)
        else {
            return Ok(Value::Null);
        };
        let mut wire = src.clone();
        wire["to"] = l["to"].clone();
        routes.push(wire);
    }
    if routes.len() != links.iter().filter(|l| l["to"]["node"] == "paint").count() {
        return Ok(Value::Null);
    }
    links.retain(|l| l["to"]["node"] != "paint" && l["from"]["node"] != "paint");
    links.extend(routes);
    let nodes = graph["nodes"].as_array_mut().unwrap();
    nodes.retain(|n| n["id"] != "paint");
    for n in nodes
        .iter_mut()
        .filter(|n| n["id"] == "pbr" || n["id"] == "output")
    {
        n["x"] = json!(n["x"].as_f64().ok_or(GRAPH)? - 220.);
    }
    Ok(json!({"graph":graph,"stack":stack}))
}

// Restore the editable layer boundary before each draft and save, so painting
// later still affects the material, including after an undo or a file reload.
pub(super) fn layered(
    mut graph: Value,
    stack: &Value,
    channels: &[String],
) -> Result<Value, &'static str> {
    let nodes = graph["nodes"].as_array_mut().ok_or(GRAPH)?;
    if !nodes.iter().any(|n| n["id"] == "pbr") {
        return Ok(graph);
    }
    for n in nodes
        .iter_mut()
        .filter(|n| n["id"] == "pbr" || n["id"] == "output")
    {
        n["x"] = json!(n["x"].as_f64().ok_or(GRAPH)? + 220.);
    }
    nodes.push(stack.clone());
    let links = graph["links"].as_array_mut().ok_or(GRAPH)?;
    let mut outputs = Vec::new();
    for wire in links.iter_mut().filter(|l| l["to"]["node"] == "pbr") {
        let port = wire["to"]["port"].as_str().ok_or(GRAPH)?;
        if !channels.iter().any(|c| c == port) {
            continue;
        }
        outputs.push(link("paint", port, "pbr", port));
        wire["to"]["node"] = json!("paint");
    }
    links.extend(outputs);
    Ok(graph)
}

fn identity_uv(nodes: &[Value], image: &Value) -> bool {
    let mut input = &image["inputs"]["uv"];
    for _ in 0..=nodes.len() {
        if input.is_null() {
            return true;
        }
        let Some(n) = nodes.iter().find(|n| n["id"] == input["node"]) else {
            return false;
        };
        match n["type"].as_str() {
            // An unconnected image or mapping uses the mesh UV. A typed
            // reroute with its incoming wire muted instead supplies (0, 0).
            Some("reroute") if !n["inputs"]["input"].is_null() => input = &n["inputs"]["input"],
            Some("uv" | "coordinates") => return input["port"] == "uv",
            Some("mapping")
                if ["x", "y", "rotation"]
                    .iter()
                    .all(|k| n["params"][*k].as_f64() == Some(0.))
                    && n["params"]["scale"].as_f64() == Some(1.) =>
            {
                input = &n["inputs"]["uv"]
            }
            _ => return false,
        }
    }
    false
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
                && identity_uv(nodes, n)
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
    // UV-only branches do not require constructing a 3D position atlas.
    for i in 0..fill.len() {
        if fill[i]["type"] == "coordinates"
            && !fill.iter().any(|n| {
                n["inputs"]
                    .as_object()
                    .into_iter()
                    .flat_map(|m| m.values())
                    .any(|p| p["node"] == fill[i]["id"] && p["port"] != "uv")
            })
        {
            fill[i]["type"] = json!("uv");
            fill[i]["params"] = json!({});
        }
    }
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
