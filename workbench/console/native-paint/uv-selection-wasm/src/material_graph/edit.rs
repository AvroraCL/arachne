use super::{
    id, links, schema, texture_maps, Domain, Endpoint, GraphNodes, Link, NodeSpec, Request, GRAPH,
    NODE, SCHEMA,
};
use indexmap::IndexMap;
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};
use std::collections::{HashMap, HashSet};

const CLIPBOARD_PREFIX: &str = "arachne-material-nodes/v1\n";
const CLIPBOARD: &str = "剪贴板中的材质节点格式无效";
const INSERT: &str = "节点不能插入此连线";
const NO_PORTS: &str = "没有兼容且空闲的插口，无法自动插入";

#[derive(Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub(super) enum Operation {
    SyncGroup { source: Value, group: String },
    ImportedGraph {
        values: Map<String, Value>,
        channels: Vec<String>,
        layer: Option<Value>,
    },
    BindSource { layer: Value },
    DirectSource,
    LayeredSource { stack:Value, channels:Vec<String> },
    Links {
        remove: Vec<Value>,
        add: Vec<Value>,
    },
    StartDrag {
        endpoint: Value,
        output: bool,
        replace_sources: bool,
    },
    LinkTargets {
        drag: LinkDrag,
        swap: bool,
        candidates: Vec<Value>,
    },
    DropLink {
        drag: LinkDrag,
        swap: bool,
        end: Option<Value>,
    },
    Copy {
        selection: Vec<String>,
    },
    Clipboard {
        text: String,
    },
    CreateNode {
        node_type: String,
        id: String,
        x: f64,
        y: f64,
    },
    DefaultGraph {
        preset: schema::Preset,
        #[serde(default)]
        values: Map<String, Value>,
        channels: Option<Vec<String>>,
    },
    Paste {
        fragment: Value,
        ids: Vec<String>,
        position: Option<Point>,
        include_dependencies: bool,
    },
    Remove {
        selection: Vec<String>,
    },
    DeleteReconnect {
        selection: Vec<String>,
    },
    Position {
        nodes: Vec<PlacementNode>,
        point: Point,
        sizes: HashMap<String, f64>,
    },
    Insert {
        node_id: String,
        link: Value,
    },
    FirstInsert {
        node_id: String,
        candidates: Vec<String>,
    },
    CutWires {
        keys: Vec<String>,
    },
    MuteWires { keys: Vec<String> },
    #[cfg(target_arch = "wasm32")]
    Ramp {
        params: super::ramp_edit::Ramp,
        edit: super::ramp_edit::Edit,
    },
    Reroute {
        crossings: Vec<Crossing>,
    },
    GroupMaterialMaps {
        assets: IndexMap<String, texture_maps::Asset>,
        aliases: Vec<texture_maps::Alias>,
    },
    MaterialMapSelection {
        request: texture_maps::dialog::Selection,
    },
    BuildMappedMaterial {
        #[serde(flatten)]
        options: texture_maps::MapOptions,
    },
}

#[derive(Deserialize, Serialize)]
#[serde(tag = "kind", rename_all = "kebab-case")]
enum LinkRoute {
    Link { from: Value },
    ReverseLink { to: Value },
    OutputLink { tos: Vec<Value> },
}

#[derive(Deserialize, Serialize)]
pub(super) struct LinkDrag {
    #[serde(flatten)]
    route: LinkRoute,
    detached: Vec<Value>,
}

#[derive(Deserialize, Serialize)]
pub(super) struct Point {
    x: f64,
    y: f64,
}

#[derive(Deserialize)]
pub(super) struct PlacementNode {
    id: String,
    #[serde(flatten)]
    point: Point,
}

#[derive(Deserialize)]
pub(super) struct Crossing {
    key: String,
    point: Point,
    id: String,
}

pub(super) fn apply(request: &Request, mut graph: Value) -> Result<Value, String> {
    match request.operation.as_ref().ok_or(GRAPH)? {
        Operation::SyncGroup { source, group } => super::shared::synchronize(request, graph, source, group),
        Operation::Links { remove, add } => edit_links(request, graph, remove, add),
        Operation::GroupMaterialMaps { assets, aliases } => {
            Ok(texture_maps::group(assets, aliases))
        }
        Operation::MaterialMapSelection { request } => Ok(texture_maps::dialog::plan(request)),
        Operation::BuildMappedMaterial { options } => texture_maps::build(request, options),
        Operation::StartDrag {
            endpoint,
            output,
            replace_sources,
        } => start_drag(&graph, endpoint, *output, *replace_sources),
        Operation::LinkTargets {
            drag,
            swap,
            candidates,
        } => {
            let previous = links(&graph)?;
            let nodes = request.prepare_nodes(&graph)?;
            let removed = removed_keys(&drag.detached)?;
            let valid: Vec<_> = candidates
                .iter()
                .map(|end| {
                    let probe = || -> Result<Value, String> {
                        let add = drag_additions(drag, &previous, Some(end), *swap)?;
                        let add = add.iter().map(Link::parse).collect::<Result<Vec<_>, _>>()?;
                        request.compile_links(&nodes, &replace_links(&previous, &removed, add))
                    };
                    probe().is_ok()
                })
                .collect();
            Ok(json!(valid))
        }
        Operation::DropLink { drag, swap, end } => {
            let add = drag_additions(drag, &links(&graph)?, end.as_ref(), *swap)?;
            edit_links(request, graph, &drag.detached, &add)
        }
        Operation::Copy { selection } => copy_nodes(&graph, selection).map_err(str::to_owned),
        Operation::Clipboard { text } => clipboard(text),
        Operation::CreateNode {
            node_type,
            id,
            x,
            y,
        } => schema::node(request.domain, node_type, id, *x, *y).map_err(str::to_owned),
        Operation::ImportedGraph { values, channels, layer } => {
            super::source::graph(values,channels,layer.as_ref()).map_err(str::to_owned)
        }
        Operation::BindSource { layer } => super::source::bind(graph,layer).map_err(str::to_owned),
        Operation::DirectSource => super::source::direct(graph).map_err(str::to_owned),
        Operation::LayeredSource{stack,channels} => super::source::layered(graph,stack,channels).map_err(str::to_owned),
        Operation::DefaultGraph { preset, values, channels } => {
            Ok(schema::default_graph(preset, values, channels.as_deref()))
        }
        Operation::Paste {
            fragment,
            ids,
            position,
            include_dependencies,
        } => paste_nodes(
            request,
            graph,
            fragment,
            ids,
            position.as_ref(),
            *include_dependencies,
        ),
        Operation::Remove { selection } | Operation::DeleteReconnect { selection } => {
            let selected: HashSet<_> = selection.iter().map(String::as_str).collect();
            let nodes = graph["nodes"].as_array().ok_or(GRAPH)?;
            if nodes
                .iter()
                .any(|n| n["type"] == "output" && selected.contains(node_id(n)))
            {
                return Err("材质输出不能删除".into());
            }
            if matches!(request.operation, Some(Operation::DeleteReconnect { .. })) {
                graph["links"] = reconnect(request, &graph, &selected)?;
            } else {
                graph["links"].as_array_mut().ok_or(GRAPH)?.retain(|link| {
                    !selected.contains(link["from"]["node"].as_str().unwrap_or_default())
                        && !selected.contains(link["to"]["node"].as_str().unwrap_or_default())
                });
            }
            graph["nodes"].as_array_mut().ok_or(GRAPH)?.retain(|node| !selected.contains(node_id(node)));
            request.compile(&graph)?;
            Ok(graph)
        }
        Operation::Position {
            nodes,
            point,
            sizes,
        } => vacant_position(nodes, point, sizes)
            .map(|point| json!(point))
            .map_err(str::to_owned),
        Operation::Insert { node_id, link } => insert_node(request, graph, node_id, link),
        Operation::FirstInsert {
            node_id,
            candidates,
        } => {
            let plan = Insertion::new(request, &graph, node_id)?;
            for candidate in candidates {
                let key: [&str; 4] =
                    serde_json::from_str(candidate).map_err(|_| "待插入连线已变化")?;
                if let Some(index) = plan.find(key) {
                    if plan.replace(index).is_ok() {
                        return Ok(json!(index));
                    }
                }
            }
            Ok(Value::Null)
        }
        Operation::CutWires { keys } => {
            let removed = keys
                .iter()
                .map(|key| serde_json::from_str::<[&str; 4]>(key).map_err(|_| "待切断连线已变化"))
                .collect::<Result<_, _>>()?;
            edit_parsed_links(request, graph, &removed, Vec::new())
        }
        Operation::MuteWires { keys } => {
            let crossed = keys.iter().map(|id| serde_json::from_str::<[&str; 4]>(id))
                .collect::<Result<HashSet<_>, _>>().map_err(|_| "待屏蔽连线已变化")?;
            for value in graph["links"].as_array_mut().ok_or(GRAPH)? {
                if crossed.contains(&key(&Link::parse(value)?)) {
                    if value["muted"] == true { value.as_object_mut().unwrap().remove("muted"); }
                    else { value["muted"] = json!(true); }
                }
            }
            request.compile(&graph)?;
            Ok(graph)
        }
        #[cfg(target_arch = "wasm32")]
        Operation::Ramp { params, edit } => Ok(json!(params.apply(edit))),
        Operation::Reroute { crossings } => {
            for crossing in crossings {
                let crossing_key: [&str; 4] =
                    serde_json::from_str(&crossing.key).map_err(|_| "待重定向连线已变化")?;
                let values = graph["links"].as_array().ok_or(GRAPH)?;
                let link = links(&graph)?
                    .iter()
                    .position(|link| key(link) == crossing_key)
                    .map(|index| values[index].clone())
                    .ok_or("待重定向连线已变化")?;
                graph["nodes"].as_array_mut().ok_or(GRAPH)?.push(json!({
                    "id": crossing.id, "type": "reroute",
                    "x": crossing.point.x - 10.0, "y": crossing.point.y - 10.0, "params": {}
                }));
                graph = insert_node(request, graph, &crossing.id, &link)?;
            }
            Ok(graph)
        }
    }
}

fn node_id(node: &Value) -> &str {
    node["id"].as_str().unwrap_or_default()
}

fn key<'a>(link: &Link<'a>) -> [&'a str; 4] {
    [link.from.node, link.from.port, link.to.node, link.to.port]
}

fn start_drag(
    graph: &Value,
    socket: &Value,
    output: bool,
    replace_sources: bool,
) -> Result<Value, String> {
    let socket_endpoint = Endpoint::parse(socket)?;
    let connections = links(graph)?;
    let values = graph["links"].as_array().unwrap();
    let matches = |endpoint: &Endpoint| {
        endpoint.node == socket_endpoint.node && endpoint.port == socket_endpoint.port
    };
    let mut detached = Vec::new();
    let route = if output {
        let outgoing: Vec<_> = connections
            .iter()
            .zip(values)
            .filter(|(edge, _)| matches(&edge.from))
            .collect();
        if replace_sources && !outgoing.is_empty() {
            detached.extend(outgoing.iter().map(|(_, value)| (*value).clone()));
            LinkRoute::OutputLink {
                tos: outgoing
                    .iter()
                    .map(|(edge, _)| edge.to.value.clone())
                    .collect(),
            }
        } else {
            LinkRoute::Link {
                from: socket.clone(),
            }
        }
    } else if let Some((edge, value)) = connections
        .iter()
        .zip(values)
        .find(|(edge, _)| matches(&edge.to))
    {
        detached.push(value.clone());
        LinkRoute::Link {
            from: edge.from.value.clone(),
        }
    } else {
        LinkRoute::ReverseLink { to: socket.clone() }
    };
    Ok(json!(LinkDrag { route, detached }))
}

fn drag_additions(
    drag: &LinkDrag,
    previous: &[Link<'_>],
    end: Option<&Value>,
    swap: bool,
) -> Result<Vec<Value>, &'static str> {
    let Some(end) = end else {
        return Ok(Vec::new());
    };
    let mut add = match &drag.route {
        LinkRoute::OutputLink { tos } => {
            tos.iter().map(|to| json!({"from":end, "to":to})).collect()
        }
        LinkRoute::ReverseLink { to } => vec![json!({"from":end, "to":to})],
        LinkRoute::Link { from } => vec![json!({"from":from, "to":end})],
    };
    // start_drag records detached branches in the same order as the new
    // targets. Moving an endpoint must not silently enable a muted branch.
    for (wire, old) in add.iter_mut().zip(&drag.detached) {
        if let Some(muted) = old.get("muted") {
            wire["muted"] = muted.clone();
        }
    }
    if swap && matches!(drag.route, LinkRoute::Link { .. }) {
        if let [original] = drag.detached.as_slice() {
            let original = Link::parse(original)?;
            let end = Endpoint::parse(end)?;
            if let Some(other) = previous
                .iter()
                .find(|edge| edge.to.node == end.node && edge.to.port == end.port)
            {
                if key(other) != key(&original) {
                    let mut swapped = other.value.clone();
                    swapped["to"] = original.to.value.clone();
                    add.push(swapped);
                }
            }
        }
    }
    Ok(add)
}

fn edit_links(
    request: &Request,
    graph: Value,
    remove: &[Value],
    add: &[Value],
) -> Result<Value, String> {
    let removed = removed_keys(remove)?;
    let add = add.iter().map(Link::parse).collect::<Result<Vec<_>, _>>()?;
    edit_parsed_links(request, graph, &removed, add)
}

fn edit_parsed_links(
    request: &Request,
    mut graph: Value,
    removed: &HashSet<[&str; 4]>,
    add: Vec<Link<'_>>,
) -> Result<Value, String> {
    let previous = links(&graph)?;
    let replacement = replace_links(&previous, removed, add);
    request.compile_links(&request.prepare_nodes(&graph)?, &replacement)?;
    let old_keys: HashSet<_> = previous.iter().map(key).collect();
    if replacement.len() != previous.len()
        || replacement
            .iter()
            .any(|link| !old_keys.contains(&key(link)))
    {
        graph["links"] = Value::Array(replacement.iter().map(|link| link.value.clone()).collect());
    }
    Ok(graph)
}

fn removed_keys(remove: &[Value]) -> Result<HashSet<[&str; 4]>, &'static str> {
    remove
        .iter()
        .map(|value| Link::parse(value).map(|link| key(&link)))
        .collect()
}

fn replace_links<'a>(
    previous: &[Link<'a>],
    removed: &HashSet<[&str; 4]>,
    add: Vec<Link<'a>>,
) -> Vec<Link<'a>> {
    let targets: HashSet<_> = add
        .iter()
        .map(|link| (link.to.node, link.to.port))
        .collect();
    previous
        .iter()
        .copied()
        .filter(|link| {
            !removed.contains(&key(link)) && !targets.contains(&(link.to.node, link.to.port))
        })
        .chain(add)
        .collect()
}

// Walk from each surviving consumer to the first surviving producer. Use
// resolved socket types (including reroutes) and refuse the entire edit
// when a connection is missing or more than one input could replace it.
fn reconnect(request: &Request, graph: &Value, selected: &HashSet<&str>) -> Result<Value, String> {
    let nodes = request.prepare_nodes(graph)?;
    let wires = links(graph)?;
    request.compile_links(&nodes, &wires)?;
    let specs = request.types();
    let types = super::socket_types(&nodes.kinds, &wires, specs)?;
    let mut inputs = HashMap::new();
    for wire in &wires {
        if selected.contains(wire.to.node) {
            let id = wire.to.node;
            let ty = super::socket(nodes.kinds[id], id, wire.to.port, false, &types, specs);
            // None records an ambiguous type. Never choose a branch based
            // on the graph's storage order or revive a muted input.
            inputs.entry((id, ty)).and_modify(|v| *v = None).or_insert(Some(wire));
        }
    }
    let mut result = Vec::with_capacity(wires.len());
    for wire in &wires {
        if selected.contains(wire.to.node) {
            continue;
        }
        let mut value = wire.value.clone();
        let mut from = wire.from;
        while selected.contains(from.node) {
            let id = from.node;
            let ty = super::socket(nodes.kinds[id], id, from.port, true, &types, specs);
            let replacement = inputs.get(&(id, ty))
                .ok_or("缺少同类型的输入连线，无法重连，已保留所选节点")?
                .ok_or("有多个同类型的输入，无法确定重连来源，已保留所选节点")?;
            if replacement.value["muted"] == true {
                value["muted"] = json!(true);
            }
            from = replacement.from;
        }
        if from.node != wire.from.node {
            value["from"] = from.value.clone();
        }
        result.push(value);
    }
    Ok(Value::Array(result))
}

fn copy_nodes(graph: &Value, selection: &[String]) -> Result<Value, &'static str> {
    let selected: HashSet<_> = selection.iter().map(String::as_str).collect();
    let nodes: Vec<_> = graph["nodes"]
        .as_array()
        .ok_or(GRAPH)?
        .iter()
        .filter(|node| node["type"] != "output" && selected.contains(node_id(node)))
        .collect();
    let ids: HashSet<_> = nodes.iter().map(|node| node_id(node)).collect();
    let internal: Vec<_> = links(graph)?
        .iter()
        .zip(graph["links"].as_array().unwrap())
        .filter(|(link, _)| ids.contains(link.from.node) && ids.contains(link.to.node))
        .map(|(_, value)| value)
        .collect();
    Ok(json!({"version": 1, "nodes": nodes, "links": internal}))
}

fn clipboard(text: &str) -> Result<Value, String> {
    let json = text
        .strip_prefix(CLIPBOARD_PREFIX)
        .filter(|_| text.encode_utf16().count() <= 128 * 1024)
        .ok_or("剪贴板中没有阿拉克涅材质节点")?;
    let data: Value = serde_json::from_str(json).map_err(|_| CLIPBOARD)?;
    let nodes = data["nodes"].as_array().ok_or(CLIPBOARD)?;
    let links = data["links"].as_array().ok_or(CLIPBOARD)?;
    let mut seen = HashSet::new();
    if data["version"].as_f64() != Some(1.0)
        || !(1..crate::capacity::NODES).contains(&nodes.len())
        || links.len() > 1024
        || nodes.iter().any(|node| {
            let id_value = node_id(node);
            !id(id_value)
                || !seen.insert(id_value)
                || node["type"] == "output"
                || !node["type"].as_str().is_some_and(|kind| {
                    SCHEMA.specs(Domain::Material).contains_key(kind)
                        || SCHEMA.specs(Domain::Brush).contains_key(kind)
                })
        })
    {
        return Err(CLIPBOARD.into());
    }
    Ok(data)
}

fn paste_nodes(
    request: &Request,
    mut graph: Value,
    fragment: &Value,
    ids: &[String],
    position: Option<&Point>,
    include_dependencies: bool,
) -> Result<Value, String> {
    let nodes = fragment["nodes"].as_array().ok_or(CLIPBOARD)?;
    if nodes.len() != ids.len() {
        return Err(CLIPBOARD.into());
    }
    let mapping: IndexMap<_, _> = nodes.iter().map(node_id).zip(ids).collect();
    let coordinate = |node: &Value, axis: &str| node[axis].as_f64().ok_or(NODE);
    let offset = |axis, target| -> Result<f64, &'static str> {
        nodes
            .iter()
            .try_fold(f64::INFINITY, |best, node| {
                Ok(best.min(coordinate(node, axis)?))
            })
            .map(|minimum| target - minimum)
    };
    let (dx, dy) = match position {
        Some(point) => (offset("x", point.x)?, offset("y", point.y)?),
        None => (32.0, 32.0),
    };
    let graph_nodes = graph["nodes"].as_array_mut().ok_or(GRAPH)?;
    let mut groups = std::collections::HashMap::new();
    for original in nodes {
        let mut node = original.clone();
        if let Some(group)=original["ui"]["group"].as_str() {
            let new_id=groups.entry(group).or_insert(&mapping[node_id(original)]);
            node["ui"]["group"]=json!(new_id);
        }
        node["id"] = json!(mapping[node_id(original)]);
        node["x"] = json!(coordinate(original, "x")? + dx);
        node["y"] = json!(coordinate(original, "y")? + dy);
        graph_nodes.push(node);
    }
    let mut new_links = Vec::new();
    for link in links(fragment)? {
        let (Some(from), Some(to)) = (mapping.get(link.from.node), mapping.get(link.to.node))
        else {
            return Err("节点副本包含外部连线".into());
        };
        let mut copy = link.value.clone();
        copy["from"]["node"] = json!(from);
        copy["to"]["node"] = json!(to);
        new_links.push(copy);
    }
    if include_dependencies {
        for link in links(&graph)? {
            if let Some(to) = mapping
                .get(link.to.node)
                .filter(|_| !mapping.contains_key(link.from.node))
            {
                let mut copy = link.value.clone();
                copy["to"]["node"] = json!(to);
                new_links.push(copy);
            }
        }
    }
    graph["links"]
        .as_array_mut()
        .ok_or(GRAPH)?
        .extend(new_links);
    request.compile(&graph)?;
    Ok(json!({"graph":graph, "selection":mapping.values().collect::<Vec<_>>()}))
}

fn vacant_position(
    nodes: &[PlacementNode],
    point: &Point,
    sizes: &HashMap<String, f64>,
) -> Result<Point, &'static str> {
    let overlaps = |p: &Point| {
        nodes.iter().any(|node| {
            let height = sizes
                .get(&node.id)
                .copied()
                .filter(|&size| size != 0.0)
                .unwrap_or(240.0);
            p.x < node.point.x + 248.0
                && p.x + 248.0 > node.point.x
                && p.y < node.point.y + height + 24.0
                && p.y + 264.0 > node.point.y
        })
    };
    let snap = |value: f64| {
        let units = value / 20.0;
        let floor = units.floor();
        (floor + if units - floor >= 0.5 { 1.0 } else { 0.0 }) * 20.0
    };
    let anchor = Point {
        x: snap(point.x),
        y: snap(point.y),
    };
    if !overlaps(&anchor) {
        return Ok(anchor);
    }
    for ring in 1..50 {
        for side in 0..4 {
            for step in -ring..=ring {
                let (x, y) = match side {
                    0 => (step, ring),
                    1 => (step, -ring),
                    2 => (-ring, step),
                    _ => (ring, step),
                };
                let candidate = Point {
                    x: anchor.x + f64::from(x) * 260.0,
                    y: anchor.y + f64::from(y) * 280.0,
                };
                if candidate.x.abs() < 9500.0 && candidate.y.abs() < 9500.0 && !overlaps(&candidate)
                {
                    return Ok(candidate);
                }
            }
        }
    }
    Err("节点画布没有可放置空间")
}

struct Insertion<'a> {
    request: &'a Request,
    id: &'a str,
    spec: &'a NodeSpec,
    nodes: GraphNodes<'a>,
    previous: Vec<Link<'a>>,
    occupied: HashSet<&'a str>,
}

impl<'a> Insertion<'a> {
    fn new(request: &'a Request, graph: &'a Value, id: &'a str) -> Result<Self, String> {
        let nodes = request.prepare_nodes(graph)?;
        let spec = nodes
            .nodes
            .get(id)
            .and_then(|node| request.types().get(node.kind))
            .ok_or(INSERT)?;
        let previous = links(graph)?;
        let occupied = previous
            .iter()
            .filter(|link| link.to.node == id)
            .map(|link| link.to.port)
            .collect();
        Ok(Self {
            request,
            id,
            spec,
            nodes,
            previous,
            occupied,
        })
    }

    fn find(&self, edge: [&str; 4]) -> Option<usize> {
        self.previous.iter().position(|link| key(link) == edge)
    }

    fn replace(&self, index: usize) -> Result<Vec<Value>, String> {
        let edge = self.previous[index];
        if edge.from.node == self.id || edge.to.node == self.id {
            return Err(INSERT.into());
        }
        let removed = HashSet::from([key(&edge)]);
        for input in self
            .spec
            .inputs
            .keys()
            .filter(|key| !self.occupied.contains(key.as_str()))
        {
            for output in self.spec.outputs.keys() {
                let mut add = [
                    json!({"from": edge.from.value, "to":{"node":self.id, "port":input}}),
                    json!({"from":{"node":self.id, "port":output}, "to":edge.to.value}),
                ];
                if edge.value["muted"] == true { add[1]["muted"] = json!(true); }
                let add = add.iter().map(Link::parse).collect::<Result<Vec<_>, _>>()?;
                let links = replace_links(&self.previous, &removed, add);
                if self.request.compile_links(&self.nodes, &links).is_ok() {
                    return Ok(links.iter().map(|link| link.value.clone()).collect());
                }
            }
        }
        Err(NO_PORTS.into())
    }
}

fn insert_node(
    request: &Request,
    mut graph: Value,
    id: &str,
    link: &Value,
) -> Result<Value, String> {
    let plan = Insertion::new(request, &graph, id)?;
    let index = plan.find(key(&Link::parse(link)?)).ok_or(INSERT)?;
    graph["links"] = Value::Array(plan.replace(index)?);
    Ok(graph)
}
