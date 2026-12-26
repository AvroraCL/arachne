//! Compile the same material and brush graph in the editor and project service.
use indexmap::IndexMap;
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};
use std::collections::{HashMap, HashSet};

mod edit;
mod shared;
pub(super) mod library;
pub(super) mod paint;
mod ramp_edit;
#[path = "../../material_scalar.rs"]
mod scalar;
mod schema;
mod source;
mod texture_maps;

use schema::{NodeSpecs, SCHEMA};

pub(super) fn working_space_label(space: &str) -> Option<&'static str> {
    SCHEMA.ui["colorGroups"]
        .as_array()?
        .iter()
        .flat_map(|group| group[1].as_array().into_iter().flatten())
        .find(|choice| choice[0] == space)?[1]
        .as_str()
}

pub(super) fn valid_paint_channel(key: &str) -> bool {
    SCHEMA.ui["channels"].get(key).is_some()
}

pub(super) fn paint_channels() -> &'static Map<String, Value> {
    SCHEMA.ui["channels"].as_object().expect("material channel schema")
}

pub(super) fn paint_channel_type(key: &str) -> Option<&'static str> {
    SCHEMA.ui["channels"][key]["type"].as_str()
}

pub(super) fn valid_brush_image(asset: &Value) -> bool {
    ImageAsset {
        width: asset["width"].as_f64(),
        height: asset["height"].as_f64(),
        selection: asset["purpose"] == "selection",
    }
    .valid_brush()
}

const GRAPH: &str = "节点材质格式无效（最多 768 个节点）";
const NODE: &str = "节点编号或参数无效";
const LINK: &str = "节点连线无效";
const SOCKET: &str = "节点插口类型不匹配或输入重复";

#[derive(Clone, Copy, Default, Deserialize)]
#[serde(default)]
pub(crate) struct ImageAsset {
    width: Option<f64>,
    height: Option<f64>,
    selection: bool,
}

impl ImageAsset {
    fn area(self) -> f64 {
        self.width.unwrap_or(0.0) * self.height.unwrap_or(0.0)
    }

    fn valid_brush(self) -> bool {
        let [width, height] = [self.width, self.height].map(|value| value.unwrap_or(0.0));
        !self.selection
            && width > 0.0
            && height > 0.0
            && width.max(height) <= SCHEMA.brush_image_max_size
    }
}

#[cfg(target_arch = "wasm32")]
#[link(wasm_import_module = "arachne_material")]
extern "C" {
    fn asset_dimensions(id: *const u8, length: usize, dimensions: &mut [f64; 2]) -> i32;
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Request {
    action: Action,
    domain: Domain,
    #[serde(default)]
    graph: Value,
    operation: Option<edit::Operation>,
    #[serde(default)]
    assets: HashMap<String, ImageAsset>,
    #[serde(default)]
    host_assets: bool,
}

#[derive(Clone, Copy, Deserialize, PartialEq)]
enum Domain {
    #[serde(rename = "f_16xl")]
    Material,
    #[serde(rename = "brush")]
    Brush,
}

impl Domain {
    fn as_str(self) -> &'static str {
        match self {
            Self::Material => "f_16xl",
            Self::Brush => "brush",
        }
    }
}

#[derive(Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
enum Action {
    Schema,
    Compile,
    CompileLibrary,
    Sockets,
    EvaluateBrush,
    Edit,
}

#[derive(Clone, Deserialize, Serialize)]
struct NodeSpec {
    name: String,
    inputs: IndexMap<String, String>,
    outputs: IndexMap<String, String>,
    defaults: Map<String, Value>,
}

struct Node<'a> {
    muted: bool,
    id: &'a str,
    kind: &'a str,
    params: &'a Map<String, Value>,
}

struct GraphNodes<'a> {
    nodes: IndexMap<&'a str, Node<'a>>,
    kinds: IndexMap<&'a str, &'a str>,
    output_index: usize,
}

#[derive(Clone, Copy)]
struct Endpoint<'a> {
    node: &'a str,
    port: &'a str,
    value: &'a Value,
}

impl<'a> Endpoint<'a> {
    fn parse(value: &'a Value) -> Result<Self, &'static str> {
        exact(value, &["node", "port"]).ok_or(LINK)?;
        Ok(Self {
            node: value["node"].as_str().ok_or(SOCKET)?,
            port: value["port"].as_str().ok_or(SOCKET)?,
            value,
        })
    }
}

#[derive(Clone, Copy)]
struct Link<'a> {
    from: Endpoint<'a>,
    to: Endpoint<'a>,
    value: &'a Value,
}

impl<'a> Link<'a> {
    fn parse(link: &'a Value) -> Result<Self, &'static str> {
        exact(link, &["from", "to", "muted"]).ok_or(LINK)?;
        if link.get("muted").is_some_and(|v| !v.is_boolean()) { return Err(LINK); }
        Ok(Self {
            from: Endpoint::parse(&link["from"])?,
            to: Endpoint::parse(&link["to"])?,
            value: link,
        })
    }
}

#[derive(Serialize)]
struct PlanNode<'a> {
    id: &'a str,
    #[serde(rename = "type")]
    kind: &'a str,
    params: Map<String, Value>,
    inputs: IndexMap<&'a str, &'a Value>,
}

fn scalar_math(operation: &str, a: f64, b: f64) -> f64 {
    match operation {
        "add" => a + b,
        "subtract" => a - b,
        "multiply" => a * b,
        "divide" => if b.abs() > 1e-12 { a / b } else { 0.0 },
        "minimum" | "maximum" if a.is_nan() || b.is_nan() => f64::NAN,
        "minimum" => a.min(b),
        "maximum" => a.max(b),
        "power" => { let v=a.powf(b); if v.is_finite(){v}else{0.} },
        "abs"=>a.abs(),"sqrt"=>a.max(0.).sqrt(),"sin"=>a.sin(),"cos"=>a.cos(),
        "floor"=>a.floor(),"ceil"=>a.ceil(),"fract"=>a-a.floor(),
        "less"=>f64::from(a<b),"greater"=>f64::from(a>b),
        "modulo"=> if b.abs()>1e-12 {a%b}else{0.},
        _ => unreachable!(),
    }
}

// Resolve optical parameters per surface. The baker still follows every wire
// for per-texel inputs, and the original graph retains its authored defaults.
fn fold_optical_inputs<'a>(
    plan: &mut [PlanNode<'a>],
) -> Result<(Option<f64>, Option<&'a str>), &'static str> {
    let mut branches = HashMap::new();
    let mut selected = None;
    let mut glass_ior = None;
    let mut values = HashMap::new();
    for node in plan {
        let scalar = |key: &str| match node.inputs.get(key) {
            Some(link) => values.get(link["node"].as_str()?).copied(),
            None => node.params.get(key)?.as_f64(),
        };
        let branch = |key: &str| branches.get(node.inputs.get(key)?["node"].as_str()?).copied();
        let mut glass = None;
        let value = match node.kind {
            "value" => scalar("value"),
            "mapRange" => (|| Some(scalar::map_range(
                scalar("value")?, scalar("fromMin")?, scalar("fromMax")?,
                scalar("toMin")?, scalar("toMax")?, node.params["clamp"] == true,
            )))(),
            "clamp" => (|| Some(scalar::clamp(scalar("value")?, scalar("lower")?, scalar("upper")?)))(),
            "fresnel" => scalar("ior").zip(scalar("cosine")).map(|(n, c)| scalar::fresnel(n, c)),
            "math" => scalar("a").zip(scalar("b")).map(|(a, b)| {
                scalar_math(node.params["operation"].as_str().unwrap(), a, b)
            }),
            "reroute" if node.params["dataType"] == "scalar" => {
                if node.inputs.contains_key("input") { scalar("input") } else { Some(0.) }
            }
            "reroute" => {
                glass = branch("input");
                None
            }
            "output" => {
                selected = branch("surface");
                None
            }
            "glass" => {
                glass_ior = scalar("ior");
                if let Some(ior) = glass_ior {
                    glass = Some(node.id);
                    if !(0.0..=1000.0).contains(&ior) {
                        return Err("玻璃折射率须在 0 到 1000 之间");
                    }
                    if node.inputs.contains_key("ior") {
                        node.params.insert("ior".into(), json!(ior));
                    }
                }
                None
            }
            "mixSurface" => {
                if let Some(factor) = scalar("factor").filter(|f| f.is_finite()) {
                    let factor = factor.clamp(0.0, 1.0);
                    if factor == 0.0 || factor == 1.0 {
                        glass = branch(if factor == 0.0 { "first" } else { "second" });
                    }
                    if node.inputs.contains_key("factor") {
                        node.params.insert("factor".into(), json!(factor));
                    }
                }
                None
            }
            _ => None,
        };
        if let Some(value) = value {
            values.insert(node.id, value);
        }
        if let Some(id) = glass {
            branches.insert(node.id, id);
        }
    }
    Ok((glass_ior, selected))
}

pub(super) fn process(bytes: &[u8]) -> Value {
    match serde_json::from_slice::<Request>(bytes)
        .map_err(|_| GRAPH.to_owned())
        .and_then(|mut request| match request.action {
            Action::Schema => Ok(SCHEMA.ui.clone()),
            Action::Sockets => request.sockets().map_err(str::to_owned),
            Action::CompileLibrary => request.compile_library(&request.graph),
            Action::Edit => {
                let graph = std::mem::take(&mut request.graph);
                edit::apply(&request, graph)
            }
            _ => request.compile(&request.graph),
        }) {
        Ok(value) => value,
        Err(error) => json!({ "error": error }),
    }
}

pub(super) fn brush_settings(graph: Value) -> Result<Value, String> {
    let request = Request {
        action: Action::EvaluateBrush,
        domain: Domain::Brush,
        graph,
        operation: None,
        assets: HashMap::new(),
        host_assets: false,
    };
    request.compile(&request.graph)
}

fn exact<'a>(value: &'a Value, names: &[&str]) -> Option<&'a Map<String, Value>> {
    value
        .as_object()
        .filter(|map| map.keys().all(|key| names.contains(&key.as_str())))
}

fn bounded(value: &Value) -> bool {
    value.as_f64().is_some_and(|number| number.abs() <= 10000.0)
}

fn id(value: &str) -> bool {
    (1..=100).contains(&value.len())
        && value
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || c == b'_' || c == b'-')
}

pub(super) fn color(value: &Value) -> bool {
    value
        .as_str()
        .and_then(|s| s.strip_prefix('#'))
        .is_some_and(|s| s.len() == 6 && s.bytes().all(|c| c.is_ascii_hexdigit()))
}

pub(super) use crate::file_hash::valid_sha256 as asset_id;

fn in_range(value: &Value, min: f64, max: f64) -> bool {
    value.as_f64().is_some_and(|n| (min..=max).contains(&n))
}

impl Request {
    fn image_asset(&self, id: &str) -> Option<ImageAsset> {
        if let Some(asset) = self.assets.get(id) {
            return Some(*asset);
        }
        #[cfg(target_arch = "wasm32")]
        if self.host_assets {
            let mut dimensions = [0.0; 2];
            // The synchronous host import only reads the ID and writes the
            // two dimensions to this separate buffer in Wasm memory.
            if unsafe { asset_dimensions(id.as_ptr(), id.len(), &mut dimensions) } != 0 {
                return Some(ImageAsset {
                    width: Some(dimensions[0]),
                    height: Some(dimensions[1]),
                    selection: false,
                });
            }
        }
        None
    }

    fn types(&self) -> &'static NodeSpecs {
        SCHEMA.specs(self.domain)
    }

    fn sockets(&self) -> Result<Value, &'static str> {
        let nodes = self.graph["nodes"].as_array().ok_or(GRAPH)?;
        let kinds = nodes
            .iter()
            .map(|node| {
                Ok::<_, &'static str>((
                    node["id"].as_str().ok_or(NODE)?,
                    node["type"].as_str().ok_or(NODE)?,
                ))
            })
            .collect::<Result<IndexMap<_, _>, _>>()?;
        let links = links(&self.graph)?;
        Ok(json!(socket_types(&kinds, &links, self.types())?))
    }

    fn compile(&self, graph: &Value) -> Result<Value, String> {
        if graph.is_null() {
            return if self.action == Action::EvaluateBrush {
                Err("笔刷需要节点图".into())
            } else {
                Ok(Value::Null)
            };
        }
        if graph["links"].as_array().ok_or(GRAPH)?.len() > 1024 {
            return Err(GRAPH.into());
        }
        self.compile_links(&self.prepare_nodes(graph)?, &links(graph)?)
    }

    fn compile_library(&self, graph: &Value) -> Result<Value, String> {
        let plan = self.compile(graph)?;
        if graph["nodes"].as_array().is_some_and(|nodes| nodes.iter().any(|node| node["type"] == "glass")) {
            return Err("玻璃 BSDF 需要连接物体材质输出，不能用作填充层".into());
        }
        if graph.is_null()
            || graph["nodes"]
                .as_array()
                .is_some_and(|nodes| nodes.iter().any(|node| node["type"] == "paint" || node["type"] == "sourceStack"))
        {
            return Err("库材质不能引用整份涂装结果".into());
        }
        Ok(plan)
    }

    fn prepare_nodes<'a>(&self, graph: &'a Value) -> Result<GraphNodes<'a>, String> {
        exact(graph, &["version", "material", "nodes", "links"]).ok_or(GRAPH)?;
        let raw_nodes = graph["nodes"].as_array().ok_or(GRAPH)?;
        if graph["version"].as_f64() != Some(1.0)
            || graph["material"] != self.domain.as_str()
            || !(2..=crate::capacity::NODES).contains(&raw_nodes.len())
        {
            return Err(GRAPH.into());
        }
        let mut nodes = IndexMap::new();
        for value in raw_nodes {
            let node = self.node(value, &nodes)?;
            nodes.insert(node.id, node);
        }
        let brush = self.domain == Domain::Brush;
        let mut outputs = nodes
            .values()
            .enumerate()
            .filter(|(_, n)| n.kind == "output");
        let output_index = match (outputs.next(), outputs.next()) {
            (Some((index, _)), None) => index,
            _ if brush => return Err("节点笔刷需要一个笔刷输出".into()),
            _ => return Err("节点材质需要一个材质输出".into()),
        };
        let kinds = nodes.iter().map(|(&id, node)| (id, node.kind)).collect();
        Ok(GraphNodes {
            nodes,
            kinds,
            output_index,
        })
    }

    fn compile_links(&self, graph: &GraphNodes<'_>, links: &[Link<'_>]) -> Result<Value, String> {
        if links.len() > 1024 {
            return Err(GRAPH.into());
        }
        let nodes = &graph.nodes;
        let output_index = graph.output_index;
        let brush = self.domain == Domain::Brush;
        let specs = self.types();
        let types = socket_types(&graph.kinds, links, specs)?;
        let mut inputs = vec![IndexMap::new(); nodes.len()];
        for link in links {
            let from = nodes.get_index_of(link.from.node).ok_or(SOCKET)?;
            let to = nodes.get_index_of(link.to.node).ok_or(SOCKET)?;
            let source = socket(
                nodes[from].kind,
                link.from.node,
                link.from.port,
                true,
                &types,
                specs,
            );
            let target = socket(
                nodes[to].kind,
                link.to.node,
                link.to.port,
                false,
                &types,
                specs,
            );
            if source.is_none()
                || source != target
                || inputs[to].insert(link.to.port, &link.from).is_some()
            {
                return Err(SOCKET.into());
            }
        }
        let mut order = Vec::new();
        let mut states = vec![Visit::New; nodes.len()];
        // Disconnected graphs must also be acyclic.
        for i in 0..nodes.len() {
            visit(i, nodes, &inputs, &mut states, &mut order)?;
        }
        // Keep physical wires typed and acyclic, including muted ones. Evaluation
        // follows only enabled wires, so the destination uses its authored default.
        for link in links.iter().filter(|link| link.value["muted"] == true) {
            inputs[nodes.get_index_of(link.to.node).unwrap()].shift_remove(link.to.port);
        }
        // Inputs are already acyclic. Resolve bypasses upstream first so a
        // chain of muted nodes never changes the stored physical wires.
        for &i in &order {
            let ports: Vec<_> = inputs[i].keys().copied().collect();
            for port in ports {
                let src=inputs[i][port];
                let j=nodes.get_index_of(src.node).ok_or(SOCKET)?;
                if !nodes[j].muted {continue;}
                let kind=nodes[j].kind;
                let ty=socket(kind,src.node,src.port,true,&types,specs);
                let replacement=specs[kind].inputs.keys().find_map(|key|{
                    let value=inputs[j].get(key.as_str())?;
                    (socket(kind,src.node,key,false,&types,specs)==ty).then_some(*value)
                });
                if let Some(r)=replacement {inputs[i].insert(port,r);}
                else {inputs[i].shift_remove(port);}
            }
        }
        if !inputs[output_index].contains_key(if brush { "brush" } else { "surface" }) {
            return Err(if brush {
                "笔刷输出需要连接笔刷参数"
            } else {
                "材质输出需要连接基础 PBR 或玻璃 BSDF"
            }
            .into());
        }
        for (&id, &kind) in &types {
            if matches!(kind, "surface" | "brush")
                && !inputs[nodes.get_index_of(id).unwrap()].contains_key("input")
            {
                return Err("表面或笔刷重定向需要连接来源".into());
            }
        }
        states.fill(Visit::New);
        let mut reachable = Vec::new();
        visit(output_index, nodes, &inputs, &mut states, &mut reachable)?;
        let mut images = HashSet::new();
        let area = order
            .iter()
            .filter_map(|&i| {
                let node = &nodes[i];
                (states[i] == Visit::Done && node.kind == "image")
                    .then(|| node.params["asset"].as_str())
                    .flatten()
                    .filter(|asset| images.insert(*asset))
                    .and_then(|asset| self.image_asset(asset))
                    .map(|asset| asset.area())
            })
            .sum::<f64>();
        if area > f64::from(64 * 1024 * 1024) {
            return Err("材质图像总像素超过 64 Mi 像素，请缩小素材或减少图像节点".into());
        }
        if nodes.values().filter(|n|n.kind=="sourceStack").count()>1 {
            return Err("每个材质只能绑定一个源贴图合成节点".into());
        }
        if self.action == Action::Edit {
            return Ok(Value::Null);
        }
        let mut plan = Vec::new();
        for i in order.into_iter().filter(|&i| states[i] == Visit::Done) {
            let node = &nodes[i];
            plan.push(PlanNode {
                id: node.id,
                kind: node.kind,
                params: self.canonical_params(node, &types),
                inputs: inputs[i]
                    .iter()
                    .map(|(&port, source)| (port, source.value))
                    .collect(),
            });
        }
        if self.action == Action::EvaluateBrush {
            return self.evaluate_brush(&plan);
        }
        let glass = plan.iter().any(|node| node.kind == "glass");
        let mixed = plan.iter().any(|node| matches!(node.kind, "mixSurface" | "addSurface"));
        let (ior, selected) = if glass || mixed { fold_optical_inputs(&mut plan)? } else { (None, None) };
        let mut result = json!({ "version": 1, "output": nodes[output_index].id, "nodes": plan });
        if plan.iter().any(|node|node.kind=="sourceStack"){source::lower(&mut result)?;}
        // Uniform endpoints keep all properties of the selected glass. A
        // spatial blend or mapped IOR cannot use this uniform shortcut.
        if mixed {
            if let Some(id) = selected {
                result["glassSurface"] = json!(id);
            }
        }
        // A single global IOR only describes an unmixed glass output.
        if glass && !mixed {
            match ior {
                Some(ior) => result["glassIor"] = json!(ior),
                None => result["glassIorMap"] = json!(true),
            }
        }
        Ok(result)
    }

    fn node<'a>(
        &self,
        value: &'a Value,
        nodes: &IndexMap<&str, Node<'_>>,
    ) -> Result<Node<'a>, &'static str> {
        exact(value, &["id", "type", "x", "y", "params","ui"]).ok_or(NODE)?;
        if let Some(ui)=value.get("ui"){
            for (k,v) in exact(ui,&["group","title","label","tint","fold","expose","frame","mute"]).ok_or(NODE)?{
                let ok=match k.as_str(){
                    "group"=>v.as_str().is_some_and(id),
                    "tint"=>color(v),
                    "fold"|"frame"|"mute"=>v.is_boolean(),
                    "expose"=>v.as_array().is_some_and(|a|a.len()<=48 && a.iter().all(|k|k.as_str().is_some_and(id))),
                    _=>v.as_str().is_some_and(|s|s.len()<=256),
                };
                if !ok{return Err(NODE);}
            }
        }
        let id = value["id"]
            .as_str()
            .filter(|key| id(key) && !nodes.contains_key(key))
            .ok_or(NODE)?;
        let kind = value["type"].as_str().ok_or(NODE)?;
        let spec = self.types().get(kind).ok_or(NODE)?;
        let params = value["params"].as_object().ok_or(NODE)?;
        if !bounded(&value["x"])
            || !bounded(&value["y"])
            || params
                .keys()
                .any(|key| !spec.defaults.contains_key(key) && !(kind == "ramp" && key == "stops")
                    && !(kind == "brush" && matches!(key.as_str(), "inkColor" | "brushBlend")))
            || spec.defaults.keys().any(|key| {
                !params.contains_key(key)
                    && key != "colorSpace"
                    && !(kind == "pbr" && SCHEMA.optional_pbr.contains_key(key))
                    && !(kind == "glass" && matches!(key.as_str(), "anisotropy" | "anisotropyRotation" | "filmThickness" | "filmIor"))
                    && !(kind == "brush" && SCHEMA.optional_brush(key))
            })
        {
            return Err(NODE);
        }
        for (key, value) in params {
            self.check_param(kind, key, value, &spec.defaults)?;
        }
        let muted=value["ui"]["mute"]==true;
        if muted && (kind=="output" || self.domain==Domain::Brush){return Err(NODE);}
        Ok(Node { id, kind, params, muted })
    }

    fn check_param(
        &self,
        kind: &str,
        key: &str,
        value: &Value,
        defaults: &Map<String, Value>,
    ) -> Result<(), &'static str> {
        let (valid, error) = match (kind, key) {
            ("principled"|"fresnel", "ior") => (in_range(value,1.,1000.),"折射率须在 1 到 1000 之间"),
            ("principled","coat"|"coatRoughness"|"sheen"|"sheenRoughness"|"transmission"|"subsurface") =>
                (in_range(value,0.,1.),"着色参数须在 0 到 1 之间"),
            ("blend","mode") => (matches!(value.as_str(),Some("multiply"|"screen"|"overlay"|"add"|"subtract"|"difference"|"darken"|"lighten"|"softLight")),"混合模式无效"),
            ("mapping3","projection") => (matches!(value.as_str(),Some("xy"|"xz"|"yz")),"投影无效"),
            ("vectorMath","vectorOp") => (matches!(value.as_str(),Some("add"|"subtract"|"multiply"|"divide"|"normalize"|"cross"|"dot"|"length")),"矢量运算无效"),
            ("gradient","direction") => (matches!(value.as_str(),Some("linear"|"radial"|"sphere"|"diagonal")),"方向无效"),
            ("glass", "ior") => (in_range(value, 0.0, 1000.0), "玻璃折射率须在 0 到 1000 之间"),
            ("glass", "anisotropy") => (in_range(value, -1.0, 1.0), "各向异性须在 -1 到 1 之间"),
            ("glass", "anisotropyRotation") => (in_range(value, 0.0, 1.0), "各向异性旋转须在 0 到 1 圈之间"),
            ("glass", "filmThickness") => (in_range(value, 0.0, 100000.0), "薄膜厚度须在 0 到 100000 纳米之间"),
            ("glass", "filmIor") => (in_range(value, 1.0, 1000.0), "薄膜折射率须在 1 到 1000 之间"),
            ("ramp", "stops") => (
                value
                    .as_array()
                    .is_some_and(|stops| ramp_edit::valid_stops(stops)),
                "渐变中间色标的位置必须在两端之间，按位置排序且不能重合",
            ),
            ("wave", "pattern" | "profile") => (
                value
                    .as_str()
                    .is_some_and(|variant| SCHEMA.wave_option(key, variant)),
                "波纹模式或波形无效",
            ),
            ("sourceStack","layerId") => (value.as_str().is_some_and(|s|s.is_empty()||id(s)),"源图层编号无效"),
            ("image", "asset") => (
                value.as_str().is_some_and(|asset| {
                    asset.is_empty() || asset_id(asset) && self.image_asset(asset).is_some()
                }),
                "节点图像素材不存在",
            ),
            ("image", "colorSpace") => (
                value
                    .as_str()
                    .is_some_and(|space| SCHEMA.texture_space(space)),
                "图像颜色空间无效",
            ),
            ("math", "operation") => (
                matches!(
                    value.as_str(),
                    Some("add" | "subtract" | "multiply" | "divide" | "minimum" | "maximum" | "power" | "abs" | "sqrt" | "sin" | "cos" | "floor" | "ceil" | "fract" | "less" | "greater" | "modulo")
                ),
                "数学运算无效",
            ),
            ("brush", "inkColor") => (color(value), "笔刷前景色无效"),
            ("brush", "brushBlend") => (
                value.as_str().is_some_and(|mode| mode != "passThrough"
                    && crate::drawing_blend_mode::drawing_blend_mode(mode).is_ok()),
                "笔刷混合模式无效",
            ),
            ("brush", key) if SCHEMA.brush_images.iter().any(|field| field == key) => (
                value
                    .as_str()
                    .is_some_and(|id| id.is_empty() || asset_id(id)),
                "笔刷图片无效",
            ),
            ("brush", key) if SCHEMA.brush_ranges.contains_key(key) => {
                let [min, max] = SCHEMA.brush_ranges[key];
                (in_range(value, min, max), "笔刷参数超出范围")
            }
            ("noise" | "noise3d" | "ridgedNoise" | "turbulence" | "warpedNoise", "detail") => (in_range(value, 0.0, 15.0), "噪声细节须在 0 到 15 之间"),
            (_, key) if defaults[key].is_boolean() => (value.is_boolean(), "笔刷开关无效"),
            (_, key) if defaults[key].is_string() => (color(value), "节点颜色无效"),
            (
                _,
                "factor" | "metallic" | "roughness" | "height" | "alpha" | "ao" | "red" | "green"
                | "blue",
            ) => (in_range(value, 0.0, 1.0), "节点数值无效"),
            ("mapping", "scale") => (
                bounded(value) && value.as_f64().unwrap().abs() >= 0.001,
                "节点数值无效",
            ),
            _ => (bounded(value), "节点数值无效"),
        };
        valid.then_some(()).ok_or(error)
    }

    fn canonical_params(&self, node: &Node, sockets: &HashMap<&str, &str>) -> Map<String, Value> {
        if node.kind == "reroute" {
            let kind = sockets[node.id];
            return Map::from_iter([(
                "dataType".into(),
                json!(if kind == "any" { "scalar" } else { kind }),
            )]);
        }
        // Keep input order and omit the legacy defaults so saved fingerprints survive upgrades.
        node.params
            .iter()
            .filter(|&(key, value)| match node.kind {
                "ramp" if key == "stops" => !value.as_array().unwrap().is_empty(),
                "image" if key == "colorSpace" => value != "srgb",
                "pbr" => !SCHEMA.optional_pbr.get(key).is_some_and(|default| {
                    default == value || default.as_f64().is_some_and(|n| value.as_f64() == Some(n))
                }),
                _ => true,
            })
            .map(|(key, value)| (key.clone(), value.clone()))
            .collect()
    }

    fn evaluate_brush(&self, plan: &[PlanNode<'_>]) -> Result<Value, String> {
        enum Output {
            Scalar(f64),
            Settings(Value),
        }
        let mut values = HashMap::new();
        for node in plan {
            // Every reachable brush graph node has exactly one output.
            let connected = |port: &str| {
                node.inputs
                    .get(port)
                    .map(|link| &values[link["node"].as_str().unwrap()])
            };
            let scalar = |port: &str| match connected(port) {
                Some(Output::Scalar(value)) => *value,
                None => node.params[port].as_f64().unwrap(),
                Some(Output::Settings(_)) => unreachable!(),
            };
            let value = match node.kind {
                "reroute" => match connected("input") {
                    Some(Output::Settings(value)) => Output::Settings(value.clone()),
                    Some(Output::Scalar(value)) => Output::Scalar(*value),
                    None => Output::Scalar(0.0),
                },
                "value" => Output::Scalar(node.params["value"].as_f64().unwrap()),
                "math" => {
                    let (a, b) = (scalar("a"), scalar("b"));
                    Output::Scalar(scalar_math(node.params["operation"].as_str().unwrap(), a, b))
                }
                "brush" => Output::Settings(Value::Object(
                    self.types()["brush"]
                        .defaults
                        .iter()
                        .map(|(key, fallback)| {
                            let value = match connected(key) {
                                Some(Output::Scalar(value)) => json!(value),
                                None => node.params.get(key).unwrap_or(fallback).clone(),
                                Some(Output::Settings(_)) => unreachable!(),
                            };
                            (key.clone(), value)
                        })
                        .chain(["inkColor", "brushBlend"].into_iter().filter_map(|key|
                            node.params.get(key).map(|v| (key.to_string(), v.clone()))))
                        .collect(),
                )),
                "output" => {
                    let Some(Output::Settings(settings)) = connected("brush") else {
                        unreachable!()
                    };
                    for (key, &[min, max]) in &SCHEMA.brush_ranges {
                        if !in_range(&settings[key], min, max) {
                            return Err(format!("笔刷 {key} 超出范围 {min}–{max}"));
                        }
                    }
                    return Ok(settings.clone());
                }
                _ => unreachable!(),
            };
            values.insert(node.id, value);
        }
        Err("笔刷缺少输出".into())
    }
}

fn links(graph: &Value) -> Result<Vec<Link<'_>>, &'static str> {
    graph["links"]
        .as_array()
        .ok_or(GRAPH)?
        .iter()
        .map(Link::parse)
        .collect()
}

#[derive(Clone, Copy, PartialEq)]
enum Visit {
    New,
    Active,
    Done,
}

fn visit<'a>(
    index: usize,
    nodes: &IndexMap<&'a str, Node<'a>>,
    inputs: &[IndexMap<&str, &Endpoint<'_>>],
    states: &mut [Visit],
    order: &mut Vec<usize>,
) -> Result<(), &'static str> {
    match states[index] {
        Visit::Active => return Err("节点连线形成循环"),
        Visit::Done => return Ok(()),
        Visit::New => {}
    }
    states[index] = Visit::Active;
    for link in inputs[index].values() {
        visit(
            nodes.get_index_of(link.node).unwrap(),
            nodes,
            inputs,
            states,
            order,
        )?;
    }
    states[index] = Visit::Done;
    order.push(index);
    Ok(())
}

fn root<'a>(parents: &HashMap<&'a str, &'a str>, mut id: &'a str) -> &'a str {
    while parents[id] != id {
        id = parents[id];
    }
    id
}

fn socket_types<'a>(
    nodes: &IndexMap<&'a str, &'a str>,
    links: &[Link<'a>],
    specs: &'a NodeSpecs,
) -> Result<HashMap<&'a str, &'a str>, &'static str> {
    let mut parents: HashMap<_, _> = nodes
        .iter()
        .filter_map(|(&id, &kind)| (kind == "reroute").then_some((id, id)))
        .collect();
    for link in links {
        if parents.contains_key(link.from.node) && parents.contains_key(link.to.node) {
            parents.insert(root(&parents, link.from.node), root(&parents, link.to.node));
        }
    }
    let mut bound = HashMap::new();
    for link in links {
        for (reroute, neighbor, output) in
            [(&link.to, &link.from, true), (&link.from, &link.to, false)]
        {
            if !parents.contains_key(reroute.node) || parents.contains_key(neighbor.node) {
                continue;
            }
            let kind = nodes.get(neighbor.node).copied().unwrap_or_default();
            if let Some(kind) = socket(kind, neighbor.node, neighbor.port, output, &bound, specs) {
                let root = root(&parents, reroute.node);
                if bound.insert(root, kind).is_some_and(|old| old != kind) {
                    return Err("节点插口类型不匹配");
                }
            }
        }
    }
    Ok(parents
        .keys()
        .map(|&id| (id, bound.get(root(&parents, id)).copied().unwrap_or("any")))
        .collect())
}

fn socket<'a>(
    kind: &str,
    id: &str,
    port: &str,
    output: bool,
    reroutes: &HashMap<&str, &'a str>,
    specs: &'a NodeSpecs,
) -> Option<&'a str> {
    if kind == "reroute" {
        return (port == if output { "output" } else { "input" }).then(|| reroutes[id]);
    }
    let spec = specs.get(kind)?;
    (if output { &spec.outputs } else { &spec.inputs })
        .get(port)
        .map(String::as_str)
}
