//! Plan editable Blender shader nodes from a frozen workbench material graph.

use crate::{blender_json::return_plan, file_hash::file_sha256, transfer::decode_srgb64};
use indexmap::IndexMap;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{BTreeMap, HashMap, HashSet};
use std::path::Path;
use std::slice::from_raw_parts;
use std::sync::LazyLock;

type Result<T> = std::result::Result<T, &'static str>;
const INVALID: &str = "Cycles 材质节点或参数无效";

#[derive(Deserialize)]
struct Channel {
    #[serde(rename = "type")]
    kind: String,
    value: Value,
    #[serde(default)]
    srgb: bool,
}

#[derive(Deserialize)]
struct Catalog {
    channels: IndexMap<String, Channel>,
}

static CHANNELS: LazyLock<IndexMap<String, Channel>> = LazyLock::new(|| {
    serde_json::from_str::<Catalog>(include_str!(
        "uv-selection-wasm/src/material_graph/catalog.json"
    ))
    .expect("built-in material catalog")
    .channels
});

#[derive(Deserialize)]
struct Source {
    id: String,
    #[serde(rename = "type")]
    kind: String,
    x: f64,
    y: f64,
    params: Value,
}

#[derive(Deserialize)]
struct Graph {
    nodes: Vec<Source>,
}

#[derive(Deserialize)]
struct PlanNode {
    id: String,
    params: Value,
    inputs: IndexMap<String, Upstream>,
}

#[derive(Deserialize, Serialize)]
struct Upstream {
    node: String,
    port: String,
}

#[derive(Deserialize)]
struct Plan {
    nodes: Vec<PlanNode>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Config {
    graph: Graph,
    plan: Plan,
    active_channels: Option<Vec<String>>,
    #[serde(default)]
    paint: IndexMap<String, String>,
    #[serde(default)]
    paint_sha256: HashMap<String, String>,
    #[serde(default)]
    assets: HashMap<String, String>,
    #[serde(default)]
    profiled_images: HashMap<String, ProfiledImage>,
}

#[derive(Deserialize)]
struct ProfiledImage {
    file: String,
    sha256: String,
}

#[derive(Serialize)]
struct Texture<'a> {
    file: &'a str,
    sha256: Option<&'a str>,
    scalar: bool,
}

#[derive(Serialize)]
struct Pbr {
    bindings: ChannelBindings,
    values: IndexMap<&'static str, Value>,
}

#[derive(Serialize)]
struct ChannelBindings {
    nodes: Vec<Node<'static>>,
    links: Vec<[Port; 2]>,
    inputs: Ports,
    inherited_links: Vec<(&'static str, Port)>,
    copy_color: Option<Port>,
}

#[derive(Deserialize)]
struct BakedChannel {
    file: String,
    sha256: String,
    #[serde(default = "enabled")]
    enabled: bool,
}

fn enabled() -> bool {
    true
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct BakedChannelReport<'a> {
    sha256: &'a str,
    color_space: &'static str,
    applied: bool,
}

#[derive(Serialize)]
struct BakedTexture<'a> {
    file: &'a str,
    report: BakedChannelReport<'a>,
}

#[derive(Serialize)]
struct BakedBindings<'a> {
    bindings: ChannelBindings,
    textures: IndexMap<&'a str, BakedTexture<'a>>,
}

#[derive(Clone, Copy, Serialize)]
#[serde(untagged)]
enum Socket {
    Name(&'static str),
    Index(usize),
}

#[derive(Clone, Copy, Serialize)]
struct Port(usize, Socket);

fn named(node: usize, name: &'static str) -> Port {
    Port(node, Socket::Name(name))
}

fn indexed(node: usize, index: usize) -> Port {
    Port(node, Socket::Index(index))
}

type Settings = Vec<(&'static str, Value)>;
type Ports = BTreeMap<&'static str, Port>;

#[derive(Serialize)]
struct Node<'a> {
    kind: &'static str,
    suffix: String,
    dy: i32,
    dx: i32,
    #[serde(skip_serializing_if = "Option::is_none")]
    label: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    texture: Option<Texture<'a>>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    attributes: Settings,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    inputs: Vec<(Socket, Value)>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    outputs: Vec<(Socket, Value)>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    ramp: Vec<(f64, [f64; 4])>,
}

#[derive(Default, Serialize)]
struct Recipe<'a> {
    nodes: Vec<Node<'a>>,
    links: Vec<[Port; 2]>,
    inputs: Ports,
    outputs: Ports,
    #[serde(skip_serializing_if = "Option::is_none")]
    pbr: Option<Pbr>,
}

#[derive(Serialize)]
struct PlannedNode<'a> {
    id: &'a str,
    x: f64,
    y: f64,
    incoming: &'a IndexMap<String, Upstream>,
    #[serde(flatten)]
    recipe: Recipe<'a>,
}

impl<'a> Recipe<'a> {
    fn node(&mut self, kind: &'static str, suffix: impl Into<String>, dy: i32) -> usize {
        let index = self.nodes.len();
        self.nodes.push(Node {
            kind,
            suffix: suffix.into(),
            dy,
            dx: 0,
            label: None,
            texture: None,
            attributes: vec![],
            inputs: vec![],
            outputs: vec![],
            ramp: vec![],
        });
        index
    }

    fn texture(&mut self, suffix: String, dy: i32, texture: Texture<'a>) -> usize {
        let node = self.node("ShaderNodeTexImage", suffix, dy);
        self.nodes[node].texture = Some(texture);
        node
    }

    fn input(&mut self, Port(index, socket): Port, value: Value) {
        self.nodes[index].inputs.push((socket, value));
    }

    fn output(&mut self, Port(index, socket): Port, value: Value) {
        self.nodes[index].outputs.push((socket, value));
    }

    fn property(&mut self, index: usize, name: &'static str, value: impl Into<Value>) {
        self.nodes[index].attributes.push((name, value.into()));
    }

    fn connect(&mut self, from: Port, to: Port) {
        self.links.push([from, to]);
    }

    fn default_uv(&mut self, plan: &PlanNode, node: usize, suffix: &str, dy: i32) {
        if !plan.inputs.contains_key("uv") {
            let texcoord = self.node("ShaderNodeTexCoord", suffix, dy);
            self.connect(named(texcoord, "UV"), named(node, "Vector"));
        }
    }
}

fn rgb_value(value: &Value, srgb: bool) -> Result<[f64; 4]> {
    let hex = value
        .as_str()
        .and_then(|s| s.strip_prefix('#'))
        .filter(|s| s.len() == 6 && s.is_ascii())
        .ok_or(INVALID)?;
    let channel = |index| {
        u8::from_str_radix(&hex[index..index + 2], 16)
            .map(|byte| {
                let value = f64::from(byte) / 255.0;
                if srgb {
                    decode_srgb64(value)
                } else {
                    value
                }
            })
            .map_err(|_| INVALID)
    };
    Ok([channel(0)?, channel(2)?, channel(4)?, 1.0])
}

fn rgb(value: &Value) -> Result<[f64; 4]> {
    rgb_value(value, true)
}

fn ramp(recipe: &mut Recipe, params: &Value) -> Result<usize> {
    let mut stops = vec![(0.0, rgb(&params["low"])?)];
    if let Some(interior) = params["stops"].as_array() {
        for stop in interior {
            stops.push((
                stop["position"].as_f64().ok_or(INVALID)?,
                rgb(&stop["color"])?,
            ));
        }
    }
    stops.push((1.0, rgb(&params["high"])?));

    // Blender limits a ColorBand to 32 elements. Adjacent bands share a stop
    // and retain the original absolute factor for tests across their boundary.
    let factor = (stops.len() > 32).then(|| {
        let node = recipe.node("ShaderNodeMath", "-factor", 180);
        recipe.property(node, "operation", "ADD");
        recipe.input(indexed(node, 0), params["value"].clone());
        recipe.input(indexed(node, 1), json!(0));
        node
    });
    let mut result = None;
    let mut main = 0;
    for start in (0..stops.len() - 1).step_by(31) {
        let band = &stops[start..(start + 32).min(stops.len())];
        let suffix = if start == 0 {
            String::new()
        } else {
            format!("-{start}")
        };
        let node = recipe.node("ShaderNodeValToRGB", suffix, -(start as i32 / 31) * 220);
        recipe.nodes[node].ramp.extend_from_slice(band);
        if let Some(factor) = factor {
            recipe.connect(indexed(factor, 0), named(node, "Fac"));
        }
        let color = named(node, "Color");
        result = Some(if let (Some(prior), Some(factor)) = (result, factor) {
            let gate = recipe.node("ShaderNodeMath", format!("-boundary-{start}"), 0);
            recipe.property(gate, "operation", "GREATER_THAN");
            recipe.input(indexed(gate, 1), json!(band[0].0));
            recipe.connect(indexed(factor, 0), indexed(gate, 0));
            let mix = recipe.node("ShaderNodeMixRGB", format!("-band-{start}"), 0);
            recipe.connect(indexed(gate, 0), indexed(mix, 0));
            recipe.connect(prior, indexed(mix, 1));
            recipe.connect(color, indexed(mix, 2));
            indexed(mix, 0)
        } else {
            main = node;
            recipe.input(named(node, "Fac"), params["value"].clone());
            recipe.inputs.insert(
                "value",
                factor.map_or(named(node, "Fac"), |factor| indexed(factor, 0)),
            );
            color
        });
    }
    recipe.outputs.insert("color", result.ok_or(INVALID)?);
    Ok(main)
}

fn paint<'a>(recipe: &mut Recipe<'a>, cfg: &'a Config) -> Result<()> {
    for (index, (name, file)) in cfg.paint.iter().enumerate() {
        let (name, spec) = CHANNELS.get_key_value(name).ok_or(INVALID)?;
        let dy = -(index as i32) * 270;
        let node = recipe.texture(
            format!("-{name}"),
            dy,
            Texture {
                file,
                sha256: cfg.paint_sha256.get(name).map(String::as_str),
                scalar: !spec.srgb,
            },
        );
        recipe.nodes[node].label = Some(format!("涂装结果 · {name}"));
        let color = named(node, "Color");
        let port = if spec.kind == "color" {
            color
        } else {
            let split = recipe.node("ShaderNodeSeparateColor", format!("-split-{name}"), dy);
            recipe.nodes[split].dx = 230;
            recipe.connect(color, named(split, "Color"));
            named(split, "Red")
        };
        recipe.outputs.insert(name.as_str(), port);
    }
    Ok(())
}

fn image<'a>(
    recipe: &mut Recipe<'a>,
    cfg: &'a Config,
    source: &'a Source,
    plan: &PlanNode,
) -> Result<()> {
    let params = &source.params;
    if let Some(asset) = params["asset"].as_str().filter(|asset| !asset.is_empty()) {
        let space = params["colorSpace"].as_str().unwrap_or("srgb");
        let (file, sha256) = if matches!(space, "srgb" | "linear") {
            (
                cfg.assets
                    .get(asset)
                    .ok_or("找不到 Cycles 材质图引用的贴图")?
                    .as_str(),
                asset,
            )
        } else {
            let staged = cfg
                .profiled_images
                .get(&source.id)
                .ok_or("缺少 Cycles 材质图的色彩空间转换贴图")?;
            (staged.file.as_str(), staged.sha256.as_str())
        };
        let node = recipe.texture(
            String::new(),
            0,
            Texture {
                file,
                sha256: Some(sha256),
                scalar: space == "linear",
            },
        );
        let luminance = recipe.node("ShaderNodeRGBToBW", "-luminance", -290);
        recipe.connect(named(node, "Color"), named(luminance, "Color"));
        recipe.inputs.insert("uv", named(node, "Vector"));
        recipe.outputs.extend([
            ("color", named(node, "Color")),
            ("alpha", named(node, "Alpha")),
            ("value", indexed(luminance, 0)),
        ]);
        recipe.default_uv(plan, node, "-default-uv", 160);
    } else {
        let node = recipe.node("ShaderNodeRGB", "", 0);
        let zero = recipe.node("ShaderNodeValue", "-empty", 0);
        recipe.output(indexed(node, 0), json!([0, 0, 0, 0]));
        recipe.output(indexed(zero, 0), json!(0));
        recipe.outputs.extend([
            ("color", indexed(node, 0)),
            ("alpha", indexed(zero, 0)),
            ("value", indexed(zero, 0)),
        ]);
    }
    Ok(())
}

fn channel_bindings<'a>(active: impl Iterator<Item = &'a str>) -> ChannelBindings {
    let active: HashSet<&str> = active.collect();
    let mut recipe = Recipe::default();
    let bsdf = recipe.node("ShaderNodeBsdfPrincipled", "", 0);
    recipe.inputs.extend([
        ("color", named(bsdf, "Base Color")),
        ("metallic", named(bsdf, "Metallic")),
        ("roughness", named(bsdf, "Roughness")),
    ]);
    if active.contains("emission") {
        recipe
            .inputs
            .insert("emission", named(bsdf, "Emission Color"));
        recipe.input(named(bsdf, "Emission Strength"), json!(1));
    }
    if active.contains("alpha") {
        recipe.inputs.insert("alpha", named(bsdf, "Alpha"));
    }
    let mut inherited_links = Vec::new();
    let mut normal = None;
    if active.contains("normal") {
        let node = recipe.node("ShaderNodeNormalMap", "Arachne Tangent Normal", 0);
        recipe.property(node, "space", "TANGENT");
        let color = named(node, "Color");
        recipe.input(color, json!([0.5, 0.5, 1, 1]));
        recipe.inputs.insert("normal", color);
        normal = Some(named(node, "Normal"));
    }
    if active.contains("height") {
        let node = recipe.node("ShaderNodeBump", "Arachne Height Bump", 0);
        let height = named(node, "Height");
        recipe.input(named(node, "Distance"), json!(0.05));
        recipe.input(height, json!(0.5));
        recipe.inputs.insert("height", height);
        let input = named(node, "Normal");
        if let Some(output) = normal {
            recipe.connect(output, input);
        } else {
            inherited_links.push(("Normal", input));
        }
        normal = Some(named(node, "Normal"));
    }
    if let Some(normal) = normal {
        recipe.connect(normal, named(bsdf, "Normal"));
    }
    let copy_color = if active.contains("ao") {
        let node = recipe.node("ShaderNodeMixRGB", "Arachne AO Multiply", 0);
        recipe.property(node, "blend_type", "MULTIPLY");
        recipe.input(indexed(node, 0), json!(1));
        recipe.input(indexed(node, 2), json!([1, 1, 1, 1]));
        let color = indexed(node, 1);
        inherited_links.push(("Base Color", color));
        recipe.connect(named(node, "Color"), named(bsdf, "Base Color"));
        recipe.inputs.insert("color", color);
        recipe.inputs.insert("ao", indexed(node, 2));
        Some(color)
    } else {
        None
    };
    ChannelBindings {
        nodes: recipe.nodes,
        links: recipe.links,
        inputs: recipe.inputs,
        inherited_links,
        copy_color,
    }
}

fn baked_bindings(channels: &IndexMap<String, BakedChannel>) -> BakedBindings<'_> {
    let bindings = channel_bindings(
        channels
            .iter()
            .filter(|(_, entry)| entry.enabled)
            .map(|(name, _)| name.as_str()),
    );
    let textures = channels
        .iter()
        .map(|(name, entry)| {
            let report = BakedChannelReport {
                sha256: &entry.sha256,
                color_space: if name == "emission" {
                    "sRGB"
                } else {
                    "Non-Color"
                },
                applied: entry.enabled && bindings.inputs.contains_key(name.as_str()),
            };
            (
                name.as_str(),
                BakedTexture {
                    file: &entry.file,
                    report,
                },
            )
        })
        .collect();
    BakedBindings { bindings, textures }
}

fn pbr(recipe: &mut Recipe<'_>, cfg: &Config, params: &Value) -> Result<()> {
    let active = cfg
        .active_channels
        .clone()
        .unwrap_or_else(|| CHANNELS.keys().cloned().collect());
    let bindings = channel_bindings(active.iter().map(String::as_str));
    let mut values = IndexMap::new();
    for (name, spec) in CHANNELS.iter() {
        if bindings.inputs.contains_key(name.as_str()) {
            let value = params.get(name).unwrap_or(&spec.value);
            let value = if spec.kind == "color" {
                json!(rgb_value(value, spec.srgb)?)
            } else if name == "ao" {
                json!([value, value, value, 1])
            } else {
                value.clone()
            };
            values.insert(name.as_str(), value);
        }
    }
    recipe.pbr = Some(Pbr { bindings, values });
    Ok(())
}

fn shader<'a>(source: &'a Source, plan: &PlanNode, cfg: &'a Config) -> Result<Recipe<'a>> {
    let mut recipe = Recipe::default();
    let p = &source.params;
    let kind = match source.kind.as_str() {
        "color" => "ShaderNodeRGB",
        "value" => "ShaderNodeValue",
        "reroute" => "NodeReroute",
        "uv" => "ShaderNodeTexCoord",
        "mapping" => "ShaderNodeMapping",
        "wave" => "ShaderNodeTexWave",
        "noise" => "ShaderNodeTexNoise",
        "separateColor" => "ShaderNodeSeparateColor",
        "combineColor" => "ShaderNodeCombineColor",
        "mix" => "ShaderNodeMixRGB",
        "math" => "ShaderNodeMath",
        "ramp" => {
            let main = ramp(&mut recipe, p)?;
            recipe.nodes[main].label = Some("ramp".into());
            return Ok(recipe);
        }
        "paint" => {
            paint(&mut recipe, cfg)?;
            return Ok(recipe);
        }
        "image" => {
            image(&mut recipe, cfg, source, plan)?;
            recipe.nodes[0].label = Some("图像纹理".into());
            return Ok(recipe);
        }
        "pbr" => {
            pbr(&mut recipe, cfg, p)?;
            return Ok(recipe);
        }
        "output" => "ShaderNodeOutputMaterial",
        _ => return Err(INVALID),
    };
    let node = recipe.node(kind, "", 0);
    recipe.nodes[node].label = Some(
        match source.kind.as_str() {
            "mapping" => "映射",
            "output" => "材质输出",
            kind => kind,
        }
        .into(),
    );
    let named = |socket| named(node, socket);
    let indexed = |socket| indexed(node, socket);
    match source.kind.as_str() {
        "color" => {
            recipe.output(indexed(0), json!(rgb(&p["color"])?));
            recipe.outputs.insert("color", indexed(0));
        }
        "value" => {
            recipe.output(indexed(0), p["value"].clone());
            recipe.outputs.insert("value", indexed(0));
        }
        "reroute" => {
            recipe.inputs.insert("input", indexed(0));
            recipe.outputs.insert("output", indexed(0));
            if !plan.inputs.contains_key("input") {
                let (kind, value) = match plan.params["dataType"].as_str() {
                    Some("vector") => ("ShaderNodeCombineXYZ", None),
                    Some("color") => ("ShaderNodeRGB", Some(json!([0, 0, 0, 1]))),
                    Some("scalar") => ("ShaderNodeValue", Some(json!(0))),
                    _ => ("ShaderNodeValue", None),
                };
                let constant = recipe.node(kind, "-default", 0);
                let port = Port(constant, Socket::Index(0));
                if let Some(value) = value {
                    recipe.output(port, value);
                }
                recipe.connect(port, indexed(0));
            }
        }
        "uv" => {
            recipe.outputs.insert("uv", named("UV"));
        }
        "mapping" => {
            recipe.property(node, "vector_type", "POINT");
            recipe.default_uv(plan, node, "-uv", -220);
            let rotation = p["rotation"].as_f64().ok_or(INVALID)?.to_radians();
            recipe.input(named("Location"), json!([p["x"], p["y"], json!(0)]));
            recipe.input(named("Rotation"), json!([0.0, 0.0, rotation]));
            recipe.input(named("Scale"), json!([p["scale"], p["scale"], json!(1)]));
            recipe.inputs.insert("uv", named("Vector"));
            recipe.outputs.insert("uv", named("Vector"));
            recipe.default_uv(plan, node, "-default-uv", 160);
        }
        "wave" => {
            let (kind, direction, axis) = match p["pattern"].as_str() {
                Some("rings") => ("RINGS", "rings_direction", "Z"),
                Some("bands-x") => ("BANDS", "bands_direction", "X"),
                Some("bands-y") => ("BANDS", "bands_direction", "Y"),
                Some("diagonal") => ("BANDS", "bands_direction", "DIAGONAL"),
                _ => return Err(INVALID),
            };
            let profile = match p["profile"].as_str() {
                Some("sine") => "SIN",
                Some("triangle") => "TRI",
                Some("saw") => "SAW",
                _ => return Err(INVALID),
            };
            recipe.property(node, "wave_type", kind);
            recipe.property(node, direction, axis);
            recipe.property(node, "wave_profile", profile);
            recipe.input(named("Scale"), p["scale"].clone());
            recipe.input(named("Phase Offset"), p["phase"].clone());
            recipe.input(named("Distortion"), json!(0));
            recipe.default_uv(plan, node, "-uv", -220);
            recipe.inputs.extend([
                ("uv", named("Vector")),
                ("scale", named("Scale")),
                ("phase", named("Phase Offset")),
            ]);
            recipe
                .outputs
                .extend([("value", named("Fac")), ("color", named("Color"))]);
        }
        "noise" => {
            recipe.property(node, "noise_dimensions", "2D");
            recipe.property(node, "noise_type", "FBM");
            recipe.property(node, "normalize", true);
            for (key, socket) in [
                ("scale", "Scale"),
                ("detail", "Detail"),
                ("roughness", "Roughness"),
            ] {
                recipe.input(named(socket), p[key].clone());
            }
            recipe.input(named("Lacunarity"), json!(2));
            recipe.input(named("Distortion"), json!(0));
            recipe.default_uv(plan, node, "-uv", -220);
            recipe
                .inputs
                .extend([("uv", named("Vector")), ("scale", named("Scale"))]);
            recipe.outputs.insert("value", named("Fac"));
        }
        "separateColor" => {
            recipe.property(node, "mode", "RGB");
            recipe.input(named("Color"), json!(rgb(&p["color"])?));
            recipe.inputs.insert("color", named("Color"));
            recipe.outputs.extend([
                ("red", named("Red")),
                ("green", named("Green")),
                ("blue", named("Blue")),
            ]);
        }
        "combineColor" => {
            recipe.property(node, "mode", "RGB");
            for (key, socket) in [("red", "Red"), ("green", "Green"), ("blue", "Blue")] {
                recipe.input(named(socket), p[key].clone());
                recipe.inputs.insert(key, named(socket));
            }
            recipe.outputs.insert("color", named("Color"));
        }
        "mix" => {
            recipe.property(node, "blend_type", "MIX");
            recipe.property(node, "use_clamp", false);
            recipe.input(indexed(0), p["factor"].clone());
            recipe.input(indexed(1), json!(rgb(&p["a"])?));
            recipe.input(indexed(2), json!(rgb(&p["b"])?));
            recipe
                .inputs
                .extend([("factor", indexed(0)), ("a", indexed(1)), ("b", indexed(2))]);
            recipe.outputs.insert("color", indexed(0));
        }
        "math" => {
            recipe.property(
                node,
                "operation",
                p["operation"].as_str().ok_or(INVALID)?.to_ascii_uppercase(),
            );
            recipe.input(indexed(0), p["a"].clone());
            recipe.input(indexed(1), p["b"].clone());
            recipe.inputs.extend([("a", indexed(0)), ("b", indexed(1))]);
            recipe.outputs.insert("value", indexed(0));
        }
        "output" => {
            recipe.property(node, "is_active_output", true);
            recipe.inputs.insert("surface", named("Surface"));
        }
        _ => return Err(INVALID),
    }
    Ok(recipe)
}

fn compile(cfg: &Config) -> Result<Vec<PlannedNode<'_>>> {
    let sources: HashMap<_, _> = cfg
        .graph
        .nodes
        .iter()
        .map(|node| (node.id.as_str(), node))
        .collect();
    cfg.plan
        .nodes
        .iter()
        .map(|instruction| {
            let source = sources.get(instruction.id.as_str()).ok_or(INVALID)?;
            Ok(PlannedNode {
                id: &source.id,
                x: source.x,
                y: source.y,
                incoming: &instruction.inputs,
                recipe: shader(source, instruction, cfg)?,
            })
        })
        .collect()
}

#[derive(Deserialize)]
struct FrozenGraph {
    #[serde(flatten)]
    input: Config,
    fingerprint: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct FrozenMaterial {
    color: String,
    color_sha256: Option<String>,
    channels: Option<IndexMap<String, BakedChannel>>,
    node_material: Option<FrozenGraph>,
}

#[derive(Serialize)]
struct GraphRecipe<'a> {
    fingerprint: &'a str,
    recipes: Vec<PlannedNode<'a>>,
}

#[derive(Serialize)]
struct MaterialRecipe<'a> {
    color: &'a str,
    channels: Option<BakedBindings<'a>>,
    graph: Option<GraphRecipe<'a>>,
}

fn material_recipe(input: &FrozenMaterial) -> std::result::Result<MaterialRecipe<'_>, String> {
    let graph = input
        .node_material
        .as_ref()
        .map(|graph| {
            compile(&graph.input).map(|recipes| GraphRecipe {
                fingerprint: &graph.fingerprint,
                recipes,
            })
        })
        .transpose()?;
    let channels = input
        .channels
        .as_ref()
        .filter(|channels| !channels.is_empty())
        .map(baked_bindings);
    let mut digests = HashMap::<&str, String>::new();
    let mut verify = |file, expected| -> std::result::Result<bool, String> {
        use std::collections::hash_map::Entry;
        let digest = match digests.entry(file) {
            Entry::Occupied(entry) => entry.into_mut(),
            Entry::Vacant(entry) => entry.insert(
                file_sha256(Path::new(file)).map_err(|error| format!("{file}: {error}"))?,
            ),
        };
        Ok(digest.as_str() == expected)
    };
    if let Some(expected) = &input.color_sha256 {
        if !verify(&input.color, expected.as_str())? {
            return Err("贴图指纹已变化".into());
        }
    }
    if let Some(channels) = &channels {
        for (name, texture) in &channels.textures {
            if !verify(texture.file, texture.report.sha256)? {
                return Err(format!("UV fingerprint changed: {name}"));
            }
        }
    }
    if let Some(graph) = &graph {
        for node in graph.recipes.iter().flat_map(|recipe| &recipe.recipe.nodes) {
            if let Some(texture) = &node.texture {
                if let Some(expected) = texture.sha256 {
                    if !verify(texture.file, expected)? {
                        return Err("Material graph input fingerprint changed".into());
                    }
                }
            }
        }
    }
    Ok(MaterialRecipe {
        color: &input.color,
        channels,
        graph,
    })
}

/// # Safety
/// Input has length readable bytes and size is writable and disjoint. Release
/// the result with arachne_free_document_png_v1 using the returned size.
#[no_mangle]
pub unsafe extern "C" fn arachne_blender_material_recipe_v1(
    input: *const u8,
    length: usize,
    size: &mut usize,
) -> *mut u8 {
    let request = unsafe { from_raw_parts(input, length) };
    let reply = serde_json::from_slice::<FrozenMaterial>(request)
        .map_err(|_| "Cycles 冻结材质参数无效")
        .map(|input| match material_recipe(&input) {
            Ok(plan) => serde_json::to_vec(&plan),
            Err(error) => serde_json::to_vec(&json!({"error": error})),
        });
    return_plan(reply, size)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn frozen_channels_inherit_source_normal_and_color_when_only_height_and_ao_apply() {
        let channels = serde_json::from_str(
            r#"{
                "height":{"file":"height.png","sha256":"height"},
                "normal":{"file":"normal.png","sha256":"normal","enabled":false},
                "ao":{"file":"ao.png","sha256":"ao"},
                "emission":{"file":"emission.png","sha256":"emission","enabled":false}
            }"#,
        )
        .unwrap();
        let plan = serde_json::to_value(baked_bindings(&channels)).unwrap();
        let bindings = &plan["bindings"];
        assert_eq!(
            bindings["inherited_links"],
            json!([["Normal", [1, "Normal"]], ["Base Color", [2, 1]]])
        );
        assert_eq!(bindings["copy_color"], json!([2, 1]));
        assert_eq!(bindings["inputs"]["color"], json!([2, 1]));
        assert_eq!(
            bindings["links"],
            json!([
                [[1, "Normal"], [0, "Normal"]],
                [[2, "Color"], [0, "Base Color"]]
            ])
        );
        assert_eq!(plan["textures"]["height"]["report"]["applied"], true);
        assert_eq!(plan["textures"]["normal"]["report"]["applied"], false);
        assert_eq!(plan["textures"]["normal"]["report"]["sha256"], "normal");
        assert_eq!(plan["textures"]["emission"]["report"]["colorSpace"], "sRGB");
    }

    #[test]
    fn material_inputs_keep_channel_order_color_space_and_neutral_defaults() {
        let cfg: Config = serde_json::from_str(
            r##"{
                "graph":{"nodes":[
                    {"id":"paint","type":"paint","x":0,"y":0,"params":{}},
                    {"id":"converted","type":"image","x":20,"y":0,"params":{"asset":"source","colorSpace":"display-p3"}},
                    {"id":"data","type":"image","x":40,"y":0,"params":{"asset":"source","colorSpace":"linear"}},
                    {"id":"pbr","type":"pbr","x":60,"y":0,"params":{"normal":"#8080ff","ao":0.3}}
                ]},
                "plan":{"nodes":[
                    {"id":"paint","params":{},"inputs":{}},
                    {"id":"converted","params":{},"inputs":{}},
                    {"id":"data","params":{},"inputs":{"uv":{"node":"uv","port":"uv"}}},
                    {"id":"pbr","params":{},"inputs":{}}
                ]},
                "activeChannels":["normal","ao"],
                "paint":{"roughness":"rough.png","normal":"normal.png","color":"color.png"},
                "paintSha256":{"roughness":"frozen"},
                "assets":{"source":"original.png"},
                "profiledImages":{"converted":{"file":"converted.png","sha256":"staged"}}
            }"##,
        ).unwrap();
        let plan = serde_json::to_value(compile(&cfg).unwrap()).unwrap();
        let [paint, converted, data, pbr] = plan.as_array().unwrap().as_slice() else {
            panic!("expected all four reachable nodes");
        };
        assert_eq!(paint["id"], "paint");
        assert_eq!(converted["id"], "converted");
        assert_eq!(data["incoming"]["uv"]["node"], "uv");
        assert_eq!(paint["nodes"][0]["texture"]["sha256"], "frozen");
        assert_eq!(paint["outputs"]["roughness"], json!([1, "Red"]));
        assert_eq!(paint["outputs"]["normal"], json!([2, "Color"]));
        assert_eq!(paint["nodes"][2]["texture"]["scalar"], true);
        assert_eq!(paint["nodes"][3]["texture"]["scalar"], false);
        assert_eq!(paint["nodes"][3]["dy"], -540);
        assert_eq!(
            converted["nodes"][0]["texture"],
            json!({"file":"converted.png", "sha256":"staged", "scalar":false})
        );
        assert_eq!(converted["links"][1], json!([[2, "UV"], [0, "Vector"]]));
        assert_eq!(
            data["nodes"][0]["texture"],
            json!({"file":"original.png", "sha256":"source", "scalar":true})
        );
        assert_eq!(data["links"].as_array().unwrap().len(), 1);
        let values = &pbr["pbr"]["values"];
        assert_eq!(values["roughness"], 0.46);
        assert_eq!(values["ao"], json!([0.3, 0.3, 0.3, 1]));
        assert_eq!(
            values["normal"],
            json!([128.0 / 255.0, 128.0 / 255.0, 1.0, 1.0])
        );
        assert!(values.get("emission").is_none());
    }

    #[test]
    fn large_ramp_keeps_absolute_factor_and_overlapping_boundary_colors() {
        let interior: Vec<_> = (1..63)
            .map(|index| json!({"position": index as f64 / 63.0, "color": "#804000"}))
            .collect();
        let mut recipe = Recipe::default();
        let main = ramp(
            &mut recipe,
            &json!({"low": "#000000", "high": "#ffffff", "value": 0.6, "stops": interior}),
        )
        .unwrap();
        let bands: Vec<_> = recipe
            .nodes
            .iter()
            .filter(|node| !node.ramp.is_empty())
            .collect();
        assert_eq!(
            bands.iter().map(|node| node.ramp.len()).collect::<Vec<_>>(),
            [32, 32, 2]
        );
        assert_eq!(bands[0].ramp[31], bands[1].ramp[0]);
        assert_eq!(bands[1].ramp[31], bands[2].ramp[0]);
        assert!((bands[1].ramp[0].1[0] - 0.215_860_500_113_899_26).abs() < 1e-12);
        let output = serde_json::to_value(recipe).unwrap();
        assert_eq!(output["inputs"]["value"], json!([0, 0]));
        assert_eq!(output["outputs"]["color"], json!([7, 0]));
        assert_eq!(main, 1);
        assert_eq!(output["nodes"][6]["inputs"], json!([[1, 62.0 / 63.0]]));
    }
}
