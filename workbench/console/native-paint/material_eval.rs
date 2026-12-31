//! Compile the linked PBR graph once and evaluate its tiles with the material kernels.

use crate::material_channels::CHANNELS;
use crate::color_pixels::{texture_decode_table, LINEAR_BYTES, SRGB_BYTES};
use crate::material_cache::{MaterialImage, MaterialImageCache};
use crate::material_atlas::Positions;
use crate::material_mix::WorkingPixel;
use crate::material_noise::arachne_material_noise_v1;
use crate::material_ramp::{
    arachne_combine_material_rgb_v1, arachne_material_ramp_v1, arachne_mix_material_colors_v1,
    GraphSamples,
};
use crate::material_surface::{
    arachne_material_map_uvs_v1, arachne_material_surface_v1, arachne_material_texel_uvs_v1,
    SurfaceInput,
};
use crate::material_wave::arachne_material_wave_v1;
use crate::sampling::GraphImage;
use indexmap::IndexMap;
use serde::Deserialize;
use serde_json::Value;
use std::collections::HashMap;
use std::ffi::c_void;
use std::mem::{size_of, MaybeUninit};
use std::path::PathBuf;
use std::ptr::{null, null_mut};
use std::slice::{from_raw_parts, from_raw_parts_mut};
use std::sync::Arc;

type Result<T> = std::result::Result<T, &'static str>;
const INVALID: &str = "材质图节点或端口无效";

#[derive(Clone, Copy)]
enum Scalar {
    Float(f64),
    Int(i64),
}

impl Scalar {
    fn number(self) -> f64 {
        match self {
            Self::Float(n) => n,
            Self::Int(n) => n as f64,
        }
    }
}

#[derive(Clone, Copy, PartialEq)]
enum Kind {
    Point,
    Scalar,
    Uv,
    Color,
}

#[derive(Clone, Copy)]
enum Source {
    Point([f64;3]),
    Slot(usize, Kind),
    Paint(usize, Kind),
    Uv,
    Scalar(Scalar),
    Color([f32; 3]),
    ZeroUv,
}

impl Source {
    fn kind(self) -> Kind {
        match self {
            Self::Slot(_, kind) | Self::Paint(_, kind) => kind,
            Self::Uv | Self::ZeroUv => Kind::Uv,
            Self::Point(_) => Kind::Point,
            Self::Scalar(_) => Kind::Scalar,
            Self::Color(_) => Kind::Color,
        }
    }
}

#[path="material_nodes.rs"]
mod effects;
use effects::Op;

type Surface = [Source; 8];

#[derive(Clone, Copy)]
enum Port {
    Field(Source),
    Surface(Surface),
}

enum Node {
    Extra(Box<effects::Compute>),
    Map(Source, [f64; 4]),
    Wave(Source, Source, Source, u8, u8),
    Pattern(Source, Source, f64, f64, crate::material_noise::Pattern),
    Noise(Source, Source, f64, f64),
    Noise3d(Option<Source>,Source, f64, f64),
    Image(Source, usize, bool),
    Separate(Source),
    Combine([Source; 3]),
    Mix([Source; 3]),
    Math(Source, Source, u8),
    Ramp(Source, Vec<f64>, Vec<[f32; 3]>),
}

#[derive(Deserialize)]
struct Link {
    node: String,
    port: String,
}

#[derive(Deserialize)]
struct InputNode {
    id: String,
    #[serde(rename = "type")]
    kind: String,
    params: Value,
    inputs: HashMap<String, Link>,
}

#[derive(Deserialize)]
struct InputPlan {
    #[serde(default, rename = "glassIndexPass")]
    glass_index_pass: bool,
    nodes: Vec<InputNode>,
}

impl InputPlan {
    // The graph is topologically ordered. Only dependent neighbourhood
    // operators extend each other's reach; parallel branches share the halo.
    fn halo(&self) -> usize {
        let mut depths = HashMap::new();
        let mut rows = 0;
        for node in &self.nodes {
            let prior = node.inputs.values()
                .filter_map(|link| depths.get(link.node.as_str()).copied())
                .max().unwrap_or(0);
            let sampled = match node.kind.as_str() {
                "geometryNormal" => 1,
                "bump" => 1 + node.inputs.get("height")
                    .and_then(|link| depths.get(link.node.as_str())).copied().unwrap_or(0),
                "principled" if node.params["subsurface"].as_f64().is_some_and(|n| n > 0.) =>
                    1 + node.inputs.get("color")
                        .and_then(|link| depths.get(link.node.as_str())).copied().unwrap_or(0),
                _ => 0,
            };
            let depth = prior.max(sampled);
            if depth != 0 {
                depths.insert(node.id.as_str(), depth);
                rows = rows.max(depth);
            }
        }
        rows
    }
}

pub struct Plan {
    halo: usize,
    glass_index: Option<Source>,
    nodes: Vec<Node>,
    surface: Option<Surface>,
    images: usize,
    slots: usize,
    fused: bool,
    saturating_indices: bool,
    needs_positions: bool,
}

fn scalar(param: &Value) -> Result<Scalar> {
    if let Some(value) = param.as_i64() {
        return Ok(Scalar::Int(value));
    }
    param.as_f64().map(Scalar::Float).ok_or(INVALID)
}

fn rgb(text: &str, table: &[f32; 256]) -> Result<[f32; 3]> {
    let hex = text
        .strip_prefix('#')
        .filter(|s| s.len() == 6 && s.is_ascii())
        .ok_or(INVALID)?;
    let channel = |n| {
        u8::from_str_radix(&hex[n..n + 2], 16)
            .map(|v| table[v as usize])
            .map_err(|_| INVALID)
    };
    Ok([channel(0)?, channel(2)?, channel(4)?])
}

fn choices(value: &Value, items: &[&str]) -> Result<u8> {
    items
        .iter()
        .position(|&item| value.as_str() == Some(item))
        .map(|n| n as u8)
        .ok_or(INVALID)
}

impl Plan {
    fn compile(
        input: InputPlan,
        fused: bool,
        saturating_indices: bool,
    ) -> Result<Self> {
        let mut plan = Self {
            halo: input.halo(),
            nodes: Vec::new(),
            surface: None,
            glass_index: None,
            images: 0,
            slots: 0,
            fused,
            saturating_indices,
            needs_positions: false,
        };
        let table = &*SRGB_BYTES;
        let mut published: HashMap<String, Vec<(&str, Port)>> = HashMap::new();
        // Identical procedural branches can share a read-only tile slot.
        // Keep this local to a plan: no texels or references survive an edit.
        let mut patterns = HashMap::new();
        let mut complete = false;
        for InputNode {
            id,
            kind,
            params: p,
            inputs,
        } in input.nodes
        {
            if matches!(kind.as_str(), "voronoi" | "checker" | "whiteNoise" | "brick" | "gradient" | "noise" | "noise3d" | "ridgedNoise" | "turbulence" | "warpedNoise") {
                let mut deps: Vec<_> = inputs.iter().map(|(port, src)| {
                    (port.clone(), src.node.clone(), src.port.clone())
                }).collect();
                deps.sort_unstable();
                let key = (kind.clone(), p.to_string(), deps);
                if let Some(first) = patterns.get(&key) {
                    let ports = published.get(first).ok_or(INVALID)?.clone();
                    if published.insert(id, ports).is_some() {
                        return Err(INVALID);
                    }
                    continue;
                }
                patterns.insert(key, id.clone());
            }
            let linked = |key: &str| -> Result<Option<Port>> {
                inputs
                    .get(key)
                    .map(|link| {
                        published
                            .get(&link.node)
                            .and_then(|ports| {
                                ports
                                    .iter()
                                    .find(|(name, _)| *name == link.port)
                                    .map(|(_, port)| *port)
                            })
                            .ok_or(INVALID)
                    })
                    .transpose()
            };
            let get = |key, fallback: Source| -> Result<Source> {
                match linked(key)? {
                    None => Ok(fallback),
                    Some(Port::Field(field)) if field.kind() == fallback.kind() => Ok(field),
                    _ => Err(INVALID),
                }
            };
            let s = |key| scalar(&p[key]).map(Source::Scalar);
            let number = |key| scalar(&p[key]).map(Scalar::number);
            let color = |key| rgb(p[key].as_str().ok_or(INVALID)?, table).map(Source::Color);
            let zero = Source::Scalar(Scalar::Float(0.0));
            let fields = |ports: &[(&'static str, Source)]| {
                ports
                    .iter()
                    .map(|(name, source)| (*name, Port::Field(*source)))
                    .collect::<Vec<_>>()
            };
            let mut slot = |kind| {
                let value = Source::Slot(plan.slots, kind);
                plan.slots += 1;
                value
            };
            let mut emit=|op,args: Vec<Source>,output:Kind| {
                plan.nodes.push(Node::Extra(Box::new(effects::Compute{op,args})));
                slot(output)
            };
            let scalar_in=|k|get(k,s(k)?);
            let color_in=|k|get(k,color(k)?);
            let normal_in=|k| get(k,Source::Color(rgb(p[k].as_str().ok_or(INVALID)?,&LINEAR_BYTES)?));
            let point=|k| get(k,Source::Point([0.;3]));
            let surface=|key|match linked(key)?{
                Some(Port::Surface(value))=>Ok(value),
                None=>Ok([Source::Color([0.;3]),zero,zero,Source::Color([0.5,0.5,1.]),Source::Scalar(Scalar::Float(0.5)),Source::Color([0.;3]),zero,Source::Scalar(Scalar::Int(1))]),
                _=>Err(INVALID)
            };
            let ports = match kind.as_str() {
                "paint" => fields(&CHANNELS.each_ref().map(|channel| {
                    (
                        channel.name,
                        Source::Paint(channel.start, if channel.samples == 3 { Kind::Color } else { Kind::Scalar }),
                    )
                })),
                "value" => fields(&[("value", s("value")?)]),
                "color" => fields(&[("color", color("color")?)]),
                "uv" => fields(&[("uv", Source::Uv)]),
                "reroute" => vec![(
                    "output",
                    if let Some(port) = linked("input")? {
                        port
                    } else {
                        Port::Field(match p["dataType"].as_str() {
                            Some("scalar") => zero,
                            Some("color") => Source::Color([0.; 3]),
                            Some("vector") => Source::ZeroUv,
                            Some("point") => Source::Point([0.;3]),
                            _ => return Err(INVALID),
                        })
                    },
                )],
                "mapRange" | "clamp" | "fresnel" => {
                    let (op,keys)=match kind.as_str(){
                        "mapRange"=>(Op::Range(p["clamp"]==true),&["value","fromMin","fromMax","toMin","toMax"][..]),
                        "clamp"=>(Op::Clamp,&["value","lower","upper"][..]),
                        _=>(Op::Fresnel,&["ior","cosine"][..]),
                    };
                    fields(&[("value",emit(op,keys.iter().map(|&k|scalar_in(k)).collect::<Result<_>>()?,Kind::Scalar))])
                }
                "invert"|"curves"|"blend"|"normalMap"|"normalBlend"|"bump"|"inspectUV"=>{
                    let (op,args)=match kind.as_str(){
                        "invert"=>(Op::Invert,vec![color_in("color")?,scalar_in("factor")?]),
                        "inspectUV"=>(Op::Uv,vec![get("uv",Source::Uv)?]),
                        "curves"=>(Op::Curve([number("black")?,number("shadows")?,number("mid")?,number("lights")?,number("white")?]),vec![color_in("color")?,scalar_in("factor")?]),
                        "blend"=>(Op::Blend(choices(&p["mode"],&["multiply","screen","overlay","add","subtract","difference","darken","lighten","softLight"])?),vec![color_in("a")?,color_in("b")?,scalar_in("factor")?]),
                        "normalMap"=>(Op::Normal(p["flipY"]==true),vec![normal_in("color")?,scalar_in("strength")?]),
                        "normalBlend"=>(Op::Detail,vec![normal_in("normal")?,normal_in("detailNormal")?,scalar_in("strength")?]),
                        _=>(Op::Bump(p["invert"]==true),vec![normal_in("normal")?,scalar_in("height")?,scalar_in("strength")?]),
                    };
                    let name=if matches!(op,Op::Normal(_)|Op::Detail|Op::Bump(_)){"normal"}else{"color"};
                    fields(&[(name,emit(op,args,Kind::Color))])
                }
                "brick"|"voronoi"|"whiteNoise"|"checker"|"gradient"=>{
                    let op=match kind.as_str(){
                        "brick"=>Op::Brick(number("mortar")?),
                        "voronoi"=>Op::Voronoi(number("randomness")?),
                        "whiteNoise"=>Op::White,"checker"=>Op::Checker,
                        _=>Op::Gradient(choices(&p["direction"],&["linear","radial","sphere","diagonal"])?)
                    };
                    let v=emit(op,vec![get("uv",Source::Uv)?,scalar_in("scale")?],Kind::Scalar);
                    plan.nodes.push(Node::Combine([v;3]));
                    fields(&[("value",v),("color",slot(Kind::Color))])
                }
                "coordinates"=>{
                    plan.needs_positions=true;
                    let world=emit(Op::Position,vec![],Kind::Point);
                    let local=emit(Op::Offset([number("offsetX")?,number("offsetY")?,number("offsetZ")?]),vec![world],Kind::Point);
                    fields(&[("uv",Source::Uv),("point",local),("vector",world)])
                }
                "geometryNormal"=>{
                    plan.needs_positions=true;
                    let n=emit(Op::Geometry,vec![],Kind::Point);
                    fields(&[("point",n),("color",emit(Op::Encode,vec![n],Kind::Color))])
                }
                "mapping3"=>{
                    let q=emit(Op::Map([number("scaleX")?,number("scaleY")?,number("scaleZ")?],[number("x")?,number("y")?,number("z")?]),vec![point("point")?],Kind::Point);
                    fields(&[("point",q),("uv",emit(Op::Project(choices(&p["projection"],&["xy","xz","yz"])?),vec![q],Kind::Uv))])
                }
                "combineXYZ"=>fields(&[("point",emit(Op::Combine,vec![scalar_in("x")?,scalar_in("y")?,scalar_in("z")?],Kind::Point))]),
                "separateXYZ"=>{
                    plan.nodes.push(Node::Separate(point("point")?));
                    fields(&[("x",slot(Kind::Scalar)),("y",slot(Kind::Scalar)),("z",slot(Kind::Scalar))])
                }
                "vectorMath"=>{
                    let a=point("point")?;
                    let b=get("vector",Source::Point([number("x")?,number("y")?,number("z")?]))?;
                    let mode=choices(&p["vectorOp"],&["add","subtract","multiply","divide","normalize","cross","dot","length"])?;
                    let v=emit(Op::Vector(mode),vec![a,b],Kind::Point);
                    fields(&[("point",v),("value",emit(Op::Magnitude(mode),vec![v],Kind::Scalar))])
                }
                "mixSurface"|"addSurface"=>{
                    let a=surface("first")?;let b=surface("second")?;
                    let add=kind=="addSurface";
                    let fac=if add{Source::Scalar(Scalar::Float(0.5))}else{scalar_in("factor")?};
                    let out=std::array::from_fn(|i|emit(Op::Surface(i,add),vec![a[i],b[i],fac],a[i].kind()));
                    vec![("surface",Port::Surface(out))]
                }
                "transparent"|"emission"=>{
                    let mut out=surface("unused")?;
                    if kind=="transparent"{out[0]=color_in("color")?;out[6]=scalar_in("alpha")?;}
                    else {out[5]=emit(Op::Emission,vec![color_in("color")?,scalar_in("strength")?],Kind::Color);out[6]=Source::Scalar(Scalar::Int(1));}
                    vec![("surface",Port::Surface(out))]
                }
                "mapping" => {
                    plan.nodes.push(Node::Map(
                        get("uv", Source::Uv)?,
                        [
                            number("scale")?,
                            number("rotation")?,
                            number("x")?,
                            number("y")?,
                        ],
                    ));
                    fields(&[("uv", slot(Kind::Uv))])
                }
                "wave" => {
                    plan.nodes.push(Node::Wave(
                        get("uv", Source::Uv)?,
                        get("scale", s("scale")?)?,
                        get("phase", s("phase")?)?,
                        choices(&p["pattern"], &["bands-x", "bands-y", "diagonal", "rings"])?,
                        choices(&p["profile"], &["sine", "triangle", "saw"])?,
                    ));
                    fields(&[("value", slot(Kind::Scalar)), ("color", slot(Kind::Color))])
                }
                "noise" | "noise3d" | "ridgedNoise" | "turbulence" | "warpedNoise" => {
                    let detail = number("detail")?;
                    let roughness = number("roughness")?;
                    if !(0.0..=15.0).contains(&detail) || !(0.0..=1.0).contains(&roughness) {
                        return Err(INVALID);
                    }
                    let scale = get("scale", s("scale")?)?;
                    let node = if kind == "noise3d" {
                        let point=if inputs.contains_key("point"){Some(get("point",Source::Point([0.;3]))?)}else{plan.needs_positions=true;None};
                        Node::Noise3d(point,scale, detail, roughness)
                    } else if let Some(pattern) = crate::material_noise::Pattern::parse(&kind) {
                        Node::Pattern(get("uv", Source::Uv)?, scale, detail, roughness, pattern)
                    } else {
                        Node::Noise(get("uv", Source::Uv)?, scale, detail, roughness)
                    };
                    plan.nodes.push(node);
                    fields(&[("value", slot(Kind::Scalar))])
                }
                "image" if p["asset"].as_str().is_some_and(|asset| !asset.is_empty()) => {
                    plan.nodes.push(Node::Image(
                        get("uv", Source::Uv)?,
                        plan.images,
                        p["colorSpace"].as_str() != Some("linear"),
                    ));
                    plan.images += 1;
                    fields(&[
                        ("color", slot(Kind::Color)),
                        ("alpha", slot(Kind::Scalar)),
                        ("value", slot(Kind::Scalar)),
                    ])
                }
                "image" => fields(&[
                    ("color", Source::Color([0.; 3])),
                    ("alpha", zero),
                    ("value", zero),
                ]),
                "separateColor" => {
                    plan.nodes
                        .push(Node::Separate(get("color", color("color")?)?));
                    fields(&[
                        ("red", slot(Kind::Scalar)),
                        ("green", slot(Kind::Scalar)),
                        ("blue", slot(Kind::Scalar)),
                    ])
                }
                "combineColor" => {
                    plan.nodes.push(Node::Combine([
                        get("red", s("red")?)?,
                        get("green", s("green")?)?,
                        get("blue", s("blue")?)?,
                    ]));
                    fields(&[("color", slot(Kind::Color))])
                }
                "mix" => {
                    plan.nodes.push(Node::Mix([
                        get("a", color("a")?)?,
                        get("b", color("b")?)?,
                        get("factor", s("factor")?)?,
                    ]));
                    fields(&[("color", slot(Kind::Color))])
                }
                "math" if matches!(p["operation"].as_str(), Some("power"|"abs"|"sqrt"|"sin"|"cos"|"floor"|"ceil"|"fract"|"less"|"greater"|"modulo"))=>{
                    let mode=choices(&p["operation"],&["power","abs","sqrt","sin","cos","floor","ceil","fract","less","greater","modulo"])?;
                    fields(&[("value",emit(Op::Math(mode),vec![scalar_in("a")?,scalar_in("b")?],Kind::Scalar))])
                }
                "math" => {
                    plan.nodes.push(Node::Math(
                        get("a", s("a")?)?,
                        get("b", s("b")?)?,
                        choices(
                            &p["operation"],
                            &[
                                "add", "subtract", "multiply", "divide", "minimum", "maximum",
                            ],
                        )?,
                    ));
                    fields(&[("value", slot(Kind::Scalar))])
                }
                "ramp" => {
                    let mut stops = Vec::new();
                    let mut colors = vec![rgb(p["low"].as_str().ok_or(INVALID)?, table)?];
                    if let Some(keys) = p["stops"].as_array().filter(|keys| !keys.is_empty()) {
                        stops.push(0.0);
                        for key in keys {
                            let position = key["position"].as_f64().ok_or(INVALID)?;
                            if position <= *stops.last().unwrap() || position >= 1.0 {
                                return Err(INVALID);
                            }
                            stops.push(position);
                            colors.push(rgb(key["color"].as_str().ok_or(INVALID)?, table)?);
                        }
                        stops.push(1.0);
                    }
                    colors.push(rgb(p["high"].as_str().ok_or(INVALID)?, table)?);
                    plan.nodes
                        .push(Node::Ramp(get("value", s("value")?)?, stops, colors));
                    fields(&[("color", slot(Kind::Color))])
                }
                // Glass shares the baked tint, roughness and tangent normal fields.
                // Transmission and IOR belong to the surface, never the alpha map.
                "pbr" | "glass" | "principled" => {
                    if kind == "glass" && input.glass_index_pass {
                        plan.glass_index = Some(get("ior", s("ior")?)?);
                    }
                    let base = [
                        Source::Color(rgb(p["color"].as_str().unwrap_or("#262a30"), table)?),
                        Source::Scalar(Scalar::Int(0)),
                        Source::Scalar(Scalar::Float(0.46)),
                        Source::Color(rgb(p["normal"].as_str().unwrap_or("#8080ff"), &LINEAR_BYTES)?),
                        Source::Scalar(Scalar::Float(0.5)),
                        Source::Color(rgb(p["emission"].as_str().unwrap_or("#000000"), table)?),
                        Source::Scalar(Scalar::Int(1)),
                        Source::Scalar(Scalar::Int(1)),
                    ];
                    let mut out = base;
                    for (i, channel) in CHANNELS.iter().enumerate() {
                        let name = channel.name;
                        let fallback = if channel.samples == 1 && !p[name].is_null() {
                            s(name)?
                        } else {
                            base[i]
                        };
                        out[i] = get(name, fallback)?;
                    }
                    if kind=="principled" && number("subsurface")?>0. {
                        out[0]=emit(Op::Scatter(number("subsurface")?),vec![out[0]],Kind::Color);
                    }
                    vec![("surface", Port::Surface(out))]
                }
                "output" => {
                    match linked("surface")? {
                        Some(Port::Surface(surface)) => plan.surface = Some(surface),
                        None => {}
                        _ => return Err(INVALID),
                    }
                    if complete {
                        return Err(INVALID);
                    }
                    complete = true;
                    Vec::new()
                }
                _ => return Err(INVALID),
            };
            if published.insert(id, ports).is_some() {
                return Err(INVALID);
            }
        }
        if !complete {
            return Err("节点材质缺少输出");
        }
        Ok(plan)
    }
}

#[derive(Clone, Copy)]
struct Field {
    data: GraphSamples,
    // A Python numeric literal was weakly promoted by scalar arithmetic.
    weak: bool,
}

impl Field {
    fn from_storage<T>(values: &[T], stride: usize, component: usize, kind: u8) -> Self {
        Self {
            data: GraphSamples {
                samples: values.as_ptr().cast(),
                row_stride: (stride * size_of::<T>()) as isize,
                channel_stride: (component * size_of::<T>()) as isize,
                kind,
            },
            weak: false,
        }
    }

    fn component(mut self, column: usize) -> Self {
        self.data.samples = self
            .data
            .samples
            .wrapping_offset(column as isize * self.data.channel_stride);
        self.weak = false;
        self
    }

    fn broadcast(self) -> bool {
        self.data.row_stride == 0
    }

    fn value(self, row: usize, column: usize) -> f64 {
        // Each emitted field's slot owns its backing allocation for the tile.
        unsafe {
            match self.data.kind {
                0 => f64::from(self.data.sample::<f32>(row, column)),
                1 => self.data.sample::<f64>(row, column),
                _ => self.data.sample::<i64>(row, column) as f64,
            }
        }
    }

    fn row_count(self, count: usize) -> usize {
        if self.broadcast() {
            1
        } else {
            count
        }
    }

    fn f32_values(self, count: usize) -> Vec<f32> {
        (0..self.row_count(count))
            .map(|row| self.value(row, 0) as f32)
            .collect()
    }
}

#[derive(Default)]
struct Arena {
    floats: Vec<Vec<f32>>,
    doubles: Vec<Vec<f64>>,
    integers: Vec<Vec<i64>>,
}

impl Arena {
    fn floats(&mut self, values: Vec<f32>, stride: usize) -> Field {
        let field = Field::from_storage(&values, stride, 1, 0);
        self.floats.push(values);
        field
    }

    fn doubles(&mut self, values: Vec<f64>, stride: usize) -> Field {
        let field = Field::from_storage(&values, stride, 1, 1);
        self.doubles.push(values);
        field
    }

    fn integers(&mut self, values: Vec<i64>, stride: usize) -> Field {
        let field = Field::from_storage(&values, stride, 1, 2);
        self.integers.push(values);
        field
    }

    fn scalar(&mut self, value: Scalar) -> Field {
        let mut field = match value {
            Scalar::Float(value) => self.doubles(vec![value], 0),
            Scalar::Int(value) => self.integers(vec![value], 0),
        };
        field.weak = true;
        field
    }

    fn floating(&mut self, field: Field, count: usize, components: usize) -> Field {
        if field.data.kind != 2 {
            return field;
        }
        let size = field.row_count(count);
        let values = (0..size)
            .flat_map(|i| (0..components).map(move |c| field.value(i, c)))
            .collect();
        self.doubles(values, if field.broadcast() { 0 } else { components })
    }
}

#[repr(C)]
pub struct ImageField {
    data: *const [u8; 4],
    width: usize,
    height: usize,
}

pub(crate) struct BakeGraph {
    plan: Plan,
    images: Vec<Arc<MaterialImage>>,
}

impl BakeGraph {
    pub(crate) fn new(
        graph: Value,
        assets: &IndexMap<String, PathBuf>,
        cache: &mut MaterialImageCache,
        mut preview: Option<&mut MaterialImageCache>,
    ) -> std::result::Result<Self, Box<dyn std::error::Error>> {
        let input: InputPlan = serde_json::from_value(graph)?;
        // Match the bundled worker's ARM floating-point behavior. The native
        // planner keeps this policy independent of the presence of NumPy.
        let arm = cfg!(target_arch = "aarch64");
        let mut images = Vec::new();
        for node in input.nodes.iter().filter(|node| node.kind == "image") {
            let Some(asset) = node.params["asset"]
                .as_str()
                .filter(|asset| !asset.is_empty())
            else {
                continue;
            };
            let file = assets.get(asset).ok_or("节点图像素材不存在")?;
            let profile = match node.params["colorSpace"].as_str() {
                None | Some("srgb" | "linear") => "",
                Some(profile) => profile,
            };
            images.push(cache.bake_graph_image(file.clone(), profile, preview.as_deref_mut())?);
        }
        Ok(Self {
            plan: Plan::compile(input, arm, arm)?,
            images,
        })
    }

    pub(crate) fn halo(&self) -> usize {
        self.plan.halo
    }

    pub(crate) fn needs_positions(&self) -> bool {
        self.plan.needs_positions
    }

    pub(crate) fn evaluate(
        &self,
        paint: &[WorkingPixel],
        indices: &[i64],
        side: usize,
        uv: Option<&[[f64; 2]]>,
        positions: Option<&Positions>,
        out: &mut [WorkingPixel],
    ) -> Result<()> {
        assert_eq!(paint.len(), indices.len());
        assert_eq!(paint.len(), out.len());
        assert!(uv.is_none_or(|uv| uv.len() == paint.len()));
        let points = if self.needs_positions() {
            let positions = positions.ok_or("三维噪声缺少已登记的模型坐标")?;
            indices.iter().map(|&index| positions.point(index as usize).map(|v| {
                if v.is_finite() { v as f32 } else { 0.0 }
            })).collect()
        } else {
            Vec::new()
        };
        let images: Vec<_> = self
            .images
            .iter()
            .map(|image| {
                let (pixels, [width, height]) = image.bytes();
                debug_assert!(pixels.len() == width * height || pixels.len() == width * height * 4);
                GraphImage { bytes: pixels, width, height }
            })
            .collect();
        let samples = GraphSamples {
            samples: paint.as_ptr().cast(),
            row_stride: size_of::<WorkingPixel>() as isize,
            channel_stride: size_of::<f32>() as isize,
            kind: 0,
        };
        let uv = uv.map(|values| GraphSamples {
            samples: values.as_ptr().cast(),
            row_stride: size_of::<[f64; 2]>() as isize,
            channel_stride: size_of::<f64>() as isize,
            kind: 1,
        });
        // The Arc-owned images and typed slices outlive this call. The output
        // slice has exclusive access and uses the same layout as the input.
        let success = unsafe {
            evaluate_tile(
                &self.plan,
                &images,
                &samples,
                14,
                indices,
                &[side as i64; 2],
                uv.as_ref(),
                &points,
                out.as_mut_ptr().cast(),
            )
        };
        success.then_some(()).ok_or("材质图计算缓冲格式无效")
    }
}

fn with_large_uv(
    image: &GraphImage<'_>,
    uv: Field,
    row: usize,
    color: &[f32; 256],
    linear: &[f32; 256],
    saturating: bool,
) -> [f64; 5] {
    let (u, v) = (uv.value(row, 0), uv.value(row, 1));
    let (x, y) = if uv.data.kind == 0 {
        (
            f64::from(u as f32 * image.width as f32 - 0.5),
            f64::from((1.0 - v as f32) * image.height as f32 - 0.5),
        )
    } else {
        (
            u * image.width as f64 - 0.5,
            (1.0 - v) * image.height as f64 - 0.5,
        )
    };
    let integer = |coordinate: f64| {
        if saturating || (coordinate >= i64::MIN as f64 && coordinate < -(i64::MIN as f64)) {
            coordinate.floor() as i64
        } else {
            i64::MIN
        }
    };
    let (ix, iy) = (integer(x), integer(y));
    let (fx, fy) = (x - ix as f64, y - iy as f64);
    let texel = |x: i64, y: i64| {
        let index = y.rem_euclid(image.height as i64) as usize * image.width
            + x.rem_euclid(image.width as i64) as usize;
        let [r, g, b, a] = image.texel(index);
        [
            color[r as usize],
            color[g as usize],
            color[b as usize],
            linear[a as usize],
        ]
        .map(f64::from)
    };
    let (a, b) = (texel(ix, iy), texel(ix.wrapping_add(1), iy));
    let (c, d) = (
        texel(ix, iy.wrapping_add(1)),
        texel(ix.wrapping_add(1), iy.wrapping_add(1)),
    );
    let [r, g, b, a] = std::array::from_fn(|channel| {
        (a[channel] * (1.0 - fx) + b[channel] * fx) * (1.0 - fy)
            + (c[channel] * (1.0 - fx) + d[channel] * fx) * fy
    });
    [r, g, b, a, r * 0.2126 + g * 0.7152 + b * 0.0722]
}

struct Tile<'a> {
    points: &'a [[f32; 3]],
    count: usize,
    size: [i64; 2],
    indices: &'a [i64],
    uv: Option<Field>,
    paint: Field,
    width: usize,
    slots: Vec<Field>,
    arena: Arena,
}

impl Tile<'_> {
    fn get(&mut self, source: Source) -> Field {
        match source {
            Source::Slot(slot, _) => self.slots[slot],
            Source::Paint(column, _) if column < self.width => self.paint.component(column),
            // Legacy callers may evaluate only color, metal and roughness.
            Source::Paint(_, Kind::Color) => self.arena.floats(vec![0.; 3], 0),
            Source::Paint(_, _) => self.arena.scalar(Scalar::Float(0.0)),
            Source::Scalar(value) => self.arena.scalar(value),
            Source::Color(value) => self.arena.floats(value.to_vec(), 0),
            Source::Point(v)=>self.arena.doubles(v.to_vec(),0),
            Source::ZeroUv => self.arena.doubles(vec![0., 0.], 0),
            Source::Uv => {
                if let Some(uv) = self.uv {
                    return uv;
                }
                let [width, height] = self.size;
                let coords = unsafe {
                    initialized(self.count, |out| {
                        arachne_material_texel_uvs_v1(
                            self.indices.as_ptr(),
                            self.count,
                            width,
                            height,
                            out,
                        )
                    })
                };
                let uv = self.arena.doubles(coords.into_flattened(), 2);
                self.uv = Some(uv);
                uv
            }
        }
    }

    fn vector32(&mut self, source: Source) -> Vec<[f32; 2]> {
        let field = self.get(source);
        (0..self.count)
            .map(|i| [field.value(i, 0) as f32, field.value(i, 1) as f32])
            .collect()
    }

    fn rgb(&mut self, inputs: [Source; 3], mix: bool) {
        let mut fields = inputs.map(|source| self.get(source));
        let count = if fields.iter().all(|field| field.broadcast()) {
            1
        } else {
            self.count
        };
        let stride = if fields.iter().all(|field| field.broadcast()) {
            0
        } else {
            3
        };
        if mix {
            for (f, size) in fields.iter_mut().zip([3, 3, 1]) {
                *f = self.arena.floating(*f, self.count, size);
            }
        }
        let desc = fields.map(|f| f.data);
        let kind = if desc.iter().all(|f| f.kind == 0) {
            0
        } else if desc.iter().all(|f| f.kind == 2) {
            2
        } else {
            1
        };
        let eval = |out| unsafe {
            if mix {
                arachne_mix_material_colors_v1(&desc, count, out);
            } else {
                arachne_combine_material_rgb_v1(&desc, count, kind, out);
            }
        };
        let result = match kind {
            0 => self.arena.floats(
                unsafe { initialized(count * 3, |out: *mut MaybeUninit<f32>| eval(out.cast())) },
                stride,
            ),
            1 => self.arena.doubles(
                unsafe { initialized(count * 3, |out: *mut MaybeUninit<f64>| eval(out.cast())) },
                stride,
            ),
            _ => self.arena.integers(
                unsafe { initialized(count * 3, |out: *mut MaybeUninit<i64>| eval(out.cast())) },
                stride,
            ),
        };
        self.slots.push(result);
    }

    fn math(&mut self, a: Source, b: Source, operation: u8) {
        let [mut a, mut b] = [a, b].map(|source| self.get(source));
        let count = if a.broadcast() && b.broadcast() {
            1
        } else {
            self.count
        };
        let stride = usize::from(!(a.broadcast() && b.broadcast()));
        let kind = if operation == 3 {
            1
        } else if a.data.kind == b.data.kind {
            a.data.kind
        } else if a.data.kind == 0 && b.weak || b.data.kind == 0 && a.weak {
            0
        } else {
            1
        };
        if kind == 0 {
            if a.data.kind != 0 {
                a = self
                    .arena
                    .floats(a.f32_values(count), usize::from(!a.broadcast()));
            }
            if b.data.kind != 0 {
                b = self
                    .arena
                    .floats(b.f32_values(count), usize::from(!b.broadcast()));
            }
        }
        let input = [a.data, b.data];
        let eval = |out| unsafe {
            crate::material_math::evaluate_graph_math(&input, count, operation, kind, out)
        };
        let field = match kind {
            0 => self.arena.floats(
                unsafe { initialized(count, |out: *mut MaybeUninit<f32>| eval(out.cast())) },
                stride,
            ),
            1 => self.arena.doubles(
                unsafe { initialized(count, |out: *mut MaybeUninit<f64>| eval(out.cast())) },
                stride,
            ),
            _ => self.arena.integers(
                unsafe { initialized(count, |out: *mut MaybeUninit<i64>| eval(out.cast())) },
                stride,
            ),
        };
        self.slots.push(field);
    }

    fn publish_image(&mut self, result: Vec<[f64; 5]>) {
        let pixels = self.arena.doubles(result.into_flattened(), 5);
        self.slots.extend([pixels, pixels.component(3), pixels.component(4)]);
    }

    fn run(&mut self, plan: &Plan, images: &[GraphImage<'_>]) {
        for node in &plan.nodes {
            match node {
                Node::Extra(op)=>self.compute(op),
                Node::Map(source, [scale, degrees, x, y]) => {
                    let uv = self.get(*source);
                    let result = unsafe {
                        initialized(self.count, |out| {
                            arachne_material_map_uvs_v1(
                                &uv.data, self.count, *scale, *degrees, *x, *y, out,
                            )
                        })
                    };
                    self.slots
                        .push(self.arena.doubles(result.into_flattened(), 2));
                }
                Node::Wave(source, scale, phase, pattern, profile) => {
                    let uv = self.vector32(*source);
                    let scale = self.get(*scale).f32_values(self.count);
                    let phase = self.get(*phase).f32_values(self.count);
                    let result = unsafe {
                        initialized(self.count, |out| {
                            arachne_material_wave_v1(
                                uv.as_ptr(),
                                self.count,
                                scale.as_ptr(),
                                scale.len(),
                                phase.as_ptr(),
                                phase.len(),
                                *pattern,
                                *profile,
                                out,
                            )
                        })
                    };
                    let sampled = self.arena.floats(result, 1);
                    let mut rgb = sampled;
                    rgb.data.channel_stride = 0;
                    self.slots.extend([sampled, rgb]);
                }
                Node::Pattern(source, scale, detail, roughness, pattern) => {
                    let uv = self.vector32(*source);
                    let scale = self.get(*scale).f32_values(self.count);
                    let result = pattern.evaluate(&uv, &scale, *detail, *roughness);
                    self.slots.push(self.arena.floats(result, 1));
                }
                Node::Noise(source, scale, detail, roughness) => {
                    let uv = self.vector32(*source);
                    let scale = self.get(*scale).f32_values(self.count);
                    let result = unsafe {
                        initialized(self.count, |out| {
                            arachne_material_noise_v1(
                                uv.as_ptr(),
                                self.count,
                                scale.as_ptr(),
                                scale.len(),
                                *detail,
                                *roughness,
                                out,
                            )
                        })
                    };
                    self.slots.push(self.arena.floats(result, 1));
                }
                Node::Noise3d(point,scale, detail, roughness) => {
                    let scale = self.get(*scale).f32_values(self.count);
                    let custom=point.map(|src|{let f=self.get(src);(0..self.count).map(|i| std::array::from_fn(|j|f.value(i,j) as f32)).collect::<Vec<_>>()});
                    let values = crate::material_noise::noise3(custom.as_deref().unwrap_or(self.points), &scale, *detail, *roughness);
                    self.slots.push(self.arena.floats(values, 1));
                }
                Node::Image(source, index, srgb) => {
                    let image = &images[*index];
                    // An external UV field may encode a transferred or tiled
                    // layout. Only bypass implicit, unmodified centers.
                    if matches!(source, Source::Uv) && self.uv.is_none() {
                        if let Some(pixels) = image.sample_grid(self.size, self.indices, *srgb) {
                            self.publish_image(pixels);
                            continue;
                        }
                    }
                    let uv = self.get(*source);
                    let mut result = Vec::<[f64; 5]>::with_capacity(self.count);
                    let success = unsafe {
                        image.sample(&uv.data, *srgb, &mut result.spare_capacity_mut()[..self.count])
                    };
                    if success {
                        unsafe {
                            result.set_len(self.count);
                        }
                    } else {
                        // Match the graph's original repeat arithmetic when
                        // mapped coordinates overflow signed texel indices.
                        let color = texture_decode_table(*srgb);
                        for row in 0..self.count {
                            let mut output = MaybeUninit::uninit();
                            let pixel = uv.component(0);
                            let mut desc = pixel.data;
                            desc.samples =
                                desc.samples.wrapping_offset(row as isize * desc.row_stride);
                            let valid = unsafe {
                                image.sample(&desc, *srgb, std::slice::from_mut(&mut output))
                            };
                            result.push(if valid {
                                unsafe { output.assume_init() }
                            } else {
                                with_large_uv(
                                    image,
                                    uv,
                                    row,
                                    color,
                                    &LINEAR_BYTES,
                                    plan.saturating_indices,
                                )
                            });
                        }
                    }
                    self.publish_image(result);
                }
                Node::Separate(source) => {
                    let color = self.get(*source);
                    self.slots.extend((0..3).map(|part| color.component(part)));
                }
                Node::Combine(inputs) => self.rgb(*inputs, false),
                Node::Mix(inputs) => self.rgb(*inputs, true),
                Node::Math(a, b, operation) => self.math(*a, *b, *operation),
                Node::Ramp(source, stops, colors) => {
                    let field = self.get(*source);
                    let count = field.row_count(self.count);
                    let stride = if field.broadcast() { 0 } else { 3 };
                    let positions = if stops.is_empty() {
                        null()
                    } else {
                        stops.as_ptr()
                    };
                    let eval = |factors, wide, output| unsafe {
                        arachne_material_ramp_v1(
                            factors,
                            count,
                            wide,
                            positions,
                            colors.len(),
                            colors.as_ptr(),
                            output,
                            plan.fused,
                        )
                    };
                    let rgb = if field.data.kind == 0 {
                        let factors = field.f32_values(self.count);
                        if stops.is_empty() {
                            self.arena.floats(
                                unsafe {
                                    initialized(count * 3, |out: *mut MaybeUninit<f32>| {
                                        eval(factors.as_ptr().cast(), false, out.cast())
                                    })
                                },
                                stride,
                            )
                        } else {
                            self.arena.doubles(
                                unsafe {
                                    initialized(count * 3, |out: *mut MaybeUninit<f64>| {
                                        eval(factors.as_ptr().cast(), false, out.cast())
                                    })
                                },
                                stride,
                            )
                        }
                    } else {
                        let factors: Vec<_> = (0..count).map(|row| field.value(row, 0)).collect();
                        self.arena.doubles(
                            unsafe {
                                initialized(count * 3, |out: *mut MaybeUninit<f64>| {
                                    eval(factors.as_ptr().cast(), true, out.cast())
                                })
                            },
                            stride,
                        )
                    };
                    self.slots.push(rgb);
                }
            }
        }
    }
}

unsafe fn initialized<T>(count: usize, fill: impl FnOnce(*mut MaybeUninit<T>)) -> Vec<T> {
    let mut values = Vec::with_capacity(count);
    fill(values.spare_capacity_mut().as_mut_ptr());
    unsafe {
        values.set_len(count);
    }
    values
}

fn error_message(message: &str, error: &mut [u8]) {
    if error.is_empty() {
        return;
    }
    let mut length = message.len().min(error.len() - 1);
    while !message.is_char_boundary(length) {
        length -= 1;
    }
    error[..length].copy_from_slice(&message.as_bytes()[..length]);
    error[length] = 0;
}

/// # Safety
/// JSON and diagnostic buffers have the given lengths. Release a returned
/// plan with arachne_free_material_plan_v1.
#[no_mangle]
pub unsafe extern "C" fn arachne_compile_material_plan_v2(
    json: *const u8,
    len: usize,
    fused: bool,
    saturating_indices: bool,
    error: *mut u8,
    capacity: usize,
) -> *mut Plan {
    let result = serde_json::from_slice(unsafe { from_raw_parts(json, len) })
        .map_err(|_| INVALID)
        .and_then(|plan| Plan::compile(plan, fused, saturating_indices));
    match result {
        Ok(plan) => Box::into_raw(Box::new(plan)),
        Err(reason) => {
            error_message(reason, unsafe { from_raw_parts_mut(error, capacity) });
            null_mut()
        }
    }
}

/// # Safety
/// Plan is owned by this caller and is no longer used by any evaluator.
#[no_mangle]
pub unsafe extern "C" fn arachne_free_material_plan_v1(plan: *mut Plan) {
    drop(unsafe { Box::from_raw(plan) });
}

/// # Safety
/// Paint describes count rows of width aligned f32 or f64 components; optional
/// UVs describe count aligned float pairs. Every image points to its registered
/// extent of packed RGBA8. Output has count * width values of the paint precision
/// and is disjoint from every input. Indices points to count initialized i64s.
#[no_mangle]
pub unsafe extern "C" fn arachne_evaluate_material_plan_v1(
    plan: &Plan,
    images: *const ImageField,
    image_count: usize,
    paint: &GraphSamples,
    width: usize,
    indices: *const i64,
    count: usize,
    atlas: &[i64; 2],
    uv: *const GraphSamples,
    out: *mut c_void,
) -> bool {
    if plan.needs_positions || image_count != plan.images
        || atlas.iter().any(|&axis| axis < 1)
        || !matches!(width, 3 | 4 | 5 | 8 | 9 | 12 | 13 | 14)
        || paint.kind > 1
    {
        return false;
    }
    if count == 0 {
        return true;
    }
    let indices = unsafe { from_raw_parts(indices, count) };
    let images = unsafe { from_raw_parts(images, image_count) };
    let views: Vec<_> = images.iter().map(|image| {
        let pixels = unsafe { from_raw_parts(image.data, image.width * image.height) };
        GraphImage { bytes: pixels.as_flattened(), width: image.width, height: image.height }
    }).collect();
    unsafe { evaluate_tile(plan, &views, paint, width, indices, atlas, uv.as_ref(), &[], out) }
}

unsafe fn evaluate_tile(
    plan: &Plan, images: &[GraphImage<'_>], paint: &GraphSamples, width: usize, indices: &[i64],
    atlas: &[i64; 2], uv: Option<&GraphSamples>, points: &[[f32; 3]], out: *mut c_void,
) -> bool {
    let count = indices.len();
    if count == 0 { return true; }
    let uv = uv.map(|&data| Field { data, weak: false });
    let mut tile = Tile {
        points,
        count,
        width,
        indices,
        uv,
        size: *atlas,
        paint: Field {
            data: *paint,
            weak: false,
        },
        slots: Vec::with_capacity(plan.slots),
        arena: Arena::default(),
    };
    tile.run(plan, images);
    // Separate optical pass. Log encoding keeps precision near 1.0 across
    // the whole 0..1000 range. These two linear bytes never enter PBR bakes.
    let index_bytes = plan.glass_index.map(|source| {
        let values = tile.get(source);
        let mut high = Vec::with_capacity(count);
        let mut low = Vec::with_capacity(count);
        for row in 0..count {
            let ior = values.value(row, 0).clamp(0.0, 1000.0);
            let bits = (ior.ln_1p() * (65535.0 / 1001.0_f64.ln())).round() as u16;
            high.push((bits >> 8) as f32 / 255.0);
            low.push((bits & 255) as f32 / 255.0);
        }
        [tile.arena.floats(high, 1), tile.arena.floats(low, 1)]
    });
    let mut fields = Vec::with_capacity(8);
    for (i, channel) in CHANNELS.iter().enumerate() {
        let (start, components) = (channel.start, channel.samples);
        if start + components > width {
            break;
        }
        let data = index_bytes
            .filter(|_| matches!(i, 1 | 2))
            .map(|bytes| bytes[i - 1])
            .or_else(|| plan.surface.map(|surface| tile.get(surface[i])))
            .unwrap_or_else(|| tile.paint.component(start))
            .data;
        fields.push(SurfaceInput {
            samples: data,
            components,
        });
    }
    unsafe {
        arachne_material_surface_v1(
            fields.as_ptr(),
            fields.len(),
            count,
            width,
            out,
            paint.kind == 1,
        );
    }
    true
}
