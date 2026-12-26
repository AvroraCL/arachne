//! Compile named, editable primitive parts to the workbench's native GLB input.
mod geometry;
mod slots;
use crate::{
    glb_binary::{split_glb, write_glb_stream},
    primitive_glb::write_primitive_glb,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
pub use geometry::check_geometry;
pub use slots::check_materials;
use std::{
    collections::{HashMap, HashSet},
    error::Error,
    io::Write,
};

#[derive(Clone, Copy, Debug, Eq, Hash, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Shape {
    Cube,
    Sphere,
    Cylinder,
    Plane,
    Cone,
    Torus,
    Ring,
    Knob,
    Cyclorama,
}
impl Shape {
    fn name(self) -> &'static str {
        match self {
            Self::Cube => "cube",
            Self::Sphere => "sphere",
            Self::Cylinder => "cylinder",
            Self::Plane => "plane",
            Self::Cone => "cone",
            Self::Torus => "torus",
            Self::Ring => "ring",
            Self::Knob => "knob",
            Self::Cyclorama => "cyclorama",
        }
    }
}
fn unit_size() -> [f64; 3] {
    [1.; 3]
}
#[derive(Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Part {
    pub name: String,
    pub shape: Shape,
    /// Optional physical fillet radius in the same units as the full part dimensions.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub bevel: Option<f64>,
    /// Physical cove radius for a cyclorama, bore radius for a ring.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub radius: Option<f64>,
    #[serde(default)]
    pub position: [f64; 3],
    #[serde(default)]
    pub rotation: [f64; 3],
    #[serde(default = "unit_size")]
    pub size: [f64; 3],
    #[serde(default)]
    pub material: Material,
}
impl Part {
    fn profile_radius(&self) -> Option<f64> {
        let [w, h, d] = self.size;
        match self.shape {
            Shape::Cyclorama => Some(self.radius.unwrap_or(h.min(d) * 0.25)),
            Shape::Ring => Some(self.radius.unwrap_or(w * 0.35)),
            Shape::Knob => Some(self.bevel.unwrap_or(w.min(h) * 0.04)),
            _ => self.bevel,
        }
    }
}
#[derive(Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Material {
    pub name: String,
    pub color: String,
    pub metallic: f64,
    pub roughness: f64,
}
impl Default for Material {
    fn default() -> Self {
        Self {
            name: "Default".into(),
            color: "#aaaaaa".into(),
            metallic: 0.,
            roughness: 0.5,
        }
    }
}
pub(crate) fn color(value: &str) -> Result<[f64; 4], Box<dyn Error>> {
    let h = value
        .strip_prefix('#')
        .filter(|h| h.len() == 6 && h.bytes().all(|c| c.is_ascii_hexdigit()))
        .ok_or("颜色须为 #RRGGBB")?;
    let mut linear = [1.; 4];
    for (i, v) in linear[..3].iter_mut().enumerate() {
        let s = u8::from_str_radix(&h[i * 2..i * 2 + 2], 16)? as f64 / 255.;
        *v = if s <= 0.04045 {
            s / 12.92
        } else {
            ((s + 0.055) / 1.055).powf(2.4)
        };
    }
    Ok(linear)
}
#[derive(Debug)]
pub struct DuplicatePartName(String);

impl std::fmt::Display for DuplicatePartName {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "部件名称重复：{}", self.0)
    }
}
impl Error for DuplicatePartName {}

pub fn validate(parts: &[Part]) -> Result<(), Box<dyn Error>> {
    let mut names = HashSet::new();
    let mut materials = HashMap::new();
    for p in parts {
        if p.name.trim().is_empty() {
            return Err("请输入部件名称".into());
        }
        if !names.insert(&p.name) {
            return Err(DuplicatePartName(p.name.clone()).into());
        }
        if p.size.iter().any(|x| !x.is_finite() || *x <= 0.)
            || p.position.iter().chain(&p.rotation).any(|x| !x.is_finite())
        {
            return Err("变换须为有限数，尺寸须大于零".into());
        }
        let [w, h, d] = p.size;
        if p.radius.is_some() && !matches!(p.shape, Shape::Cyclorama | Shape::Ring) {
            return Err(format!("{} 的 radius 仅用于 cyclorama 弧面或 ring 内孔", p.name).into());
        }
        if matches!(p.shape, Shape::Knob | Shape::Ring) && w != d {
            return Err(format!("{} 的 X、Z 直径必须相同", p.name).into());
        }
        if matches!(p.shape, Shape::Cyclorama | Shape::Ring) {
            let limit = if p.shape == Shape::Cyclorama {
                h.min(d)
            } else {
                w / 2.
            };
            let r = p.profile_radius().unwrap();
            if !r.is_finite() || !(limit * 1e-5..limit * (1. - 1e-5)).contains(&r) {
                return Err(format!(
                    "{} 的 radius 必须为正，且小于 {limit}，请留出网格精度",
                    p.name
                )
                .into());
            }
        }
        if let Some(r) = p.bevel {
            let smallest = p.size.into_iter().fold(f64::INFINITY, f64::min);
            if !matches!(p.shape, Shape::Cube | Shape::Cylinder | Shape::Knob)
                || (p.shape == Shape::Cylinder && p.size[0] != p.size[2])
                || !r.is_finite()
                || r < smallest * 1e-5
                || r >= smallest * 0.49999
                || p.size.iter().any(|&s| r < s * 1e-6)
            {
                return Err(format!(
                    "{} 的 bevel 仅适用于立方体、正圆柱或旋钮，半径需大于网格精度并小于最短边的一半",
                    p.name
                )
                .into());
            }
        }
        let m = &p.material;
        color(&m.color)?;
        if m.name.trim().is_empty()
            || ![m.metallic, m.roughness]
                .iter()
                .all(|v| (0.0..=1.).contains(v))
        {
            return Err("材质名或 PBR 数值无效".into());
        }
        if let Some((prior, owner)) = materials.insert(&m.name, (m, &p.name)) {
            if prior != m {
                return Err(format!(
                    "同名材质参数冲突：{}（部件 {} 和 {}）",
                    m.name, owner, p.name
                )
                .into());
            }
        }
    }
    Ok(())
}
fn rotation(deg: [f64; 3]) -> [f64; 4] {
    let [(x, cx), (y, cy), (z, cz)] = deg.map(|v| (v.to_radians() / 2.).sin_cos());
    [
        x * cy * cz - cx * y * z,
        cx * y * cz + x * cy * z,
        cx * cy * z - x * y * cz,
        cx * cy * cz + x * y * z,
    ]
}
fn extent(accessor: &Value) -> Result<[f64; 3], Box<dyn Error>> {
    let low: [f64; 3] = serde_json::from_value(accessor["min"].clone())?;
    let high: [f64; 3] = serde_json::from_value(accessor["max"].clone())?;
    Ok(std::array::from_fn(|i| high[i] - low[i]))
}

pub fn dimensions(parts: &[Part], measured: bool) -> Result<Vec<[f64; 3]>, Box<dyn Error>> {
    let mut bounds = HashMap::new();
    let mut result = Vec::with_capacity(parts.len());
    for p in parts {
        if matches!(p.shape, Shape::Cyclorama | Shape::Knob | Shape::Ring) {
            result.push(p.size);
            continue;
        }
        if !bounds.contains_key(&p.shape) {
            let mut bytes = Vec::new();
            write_primitive_glb(p.shape.name(), p.shape.name(), &mut bytes)?;
            let (meta, _) = split_glb(&bytes).map_err(|_| "内置几何无效")?;
            let doc: Value = serde_json::from_slice(meta)?;
            let index = doc["meshes"][0]["primitives"][0]["attributes"]["POSITION"]
                .as_u64()
                .ok_or("内置几何无坐标")? as usize;
            bounds.insert(p.shape, extent(&doc["accessors"][index])?);
        }
        let span = bounds[&p.shape];
        result.push(std::array::from_fn(|i| {
            if measured && span[i] != 0. {
                p.size[i]
            } else {
                span[i] * p.size[i] / 2.
            }
        }));
    }
    Ok(result)
}
// Names are unique draft keys in v2. Persist the id separately so later GLB
// node renames and changes of dimensions don't change the part's identity.
pub(crate) fn source_extras(
    name: &str,
    shape: &str,
    size: [f64; 3],
    radius: Option<f64>,
    bevel: Option<f64>,
) -> Value {
    use sha2::{Digest, Sha256};
    let id = crate::file_hash::digest_hex(Sha256::digest(name.as_bytes()));
    json!({"arachnePart":{"version":1,"id":id,"units":"m","shape":shape,"size":size,
        "radius":radius,"bevel":bevel}})
}

pub fn write(parts: &[Part], out: &mut impl Write) -> Result<(), Box<dyn Error>> {
    write_sized(parts, out, false)
}
pub fn write_sized(
    parts: &[Part],
    out: &mut impl Write,
    measured: bool,
) -> Result<(), Box<dyn Error>> {
    validate(parts)?;
    if parts.is_empty() {
        return Err("请先添加至少一个部件".into());
    }
    let mut bin = Vec::new();
    let mut views = Vec::new();
    let mut acc = Vec::new();
    let mut nodes = Vec::new();
    let mut meshes = Vec::new();
    let mut mats = Vec::new();
    let mut geometry = HashMap::new();
    let mut slots = HashMap::new();
    for p in parts {
        let key = (
            p.shape,
            p.profile_radius()
                .map(|r| (p.size.map(f64::to_bits), r.to_bits())),
        );
        if !geometry.contains_key(&key) {
            let mut src = Vec::new();
            if let Some(r) = p.profile_radius() {
                if !measured {
                    return Err("旧版部件源稿不支持参数化轮廓，请使用新版源稿".into());
                }
                crate::primitive_glb::write_profile(p.shape.name(), p.size, r, &mut src)?;
            } else {
                write_primitive_glb(p.shape.name(), p.shape.name(), &mut src)?;
            }
            let (meta, buffer) = split_glb(&src).map_err(|_| "无效的内置几何")?;
            let doc: Value = serde_json::from_slice(meta)?;
            let first = acc.len();
            let offset = views.len();
            for mut v in doc["bufferViews"].as_array().unwrap().clone() {
                v["byteOffset"] = json!(bin.len() + v["byteOffset"].as_u64().unwrap_or(0) as usize);
                views.push(v)
            }
            for mut a in doc["accessors"].as_array().unwrap().clone() {
                a["bufferView"] = json!(offset + a["bufferView"].as_u64().unwrap() as usize);
                acc.push(a)
            }
            bin.extend_from_slice(buffer);
            let mut prim = doc["meshes"][0]["primitives"][0].clone();
            for v in prim["attributes"].as_object_mut().unwrap().values_mut() {
                *v = json!(first + v.as_u64().unwrap() as usize)
            }
            prim["indices"] = json!(first + prim["indices"].as_u64().unwrap() as usize);
            geometry.insert(key, prim);
        }
        let m = &p.material;
        let slot = match slots.get(&m.name) {
            Some(i) => *i,
            None => {
                let i = mats.len();
                mats.push(json!({"name":m.name,"pbrMetallicRoughness":{"baseColorFactor":color(&m.color)?,"metallicFactor":m.metallic,"roughnessFactor":m.roughness}}));
                slots.insert(&m.name, i);
                i
            }
        };
        let mut prim = geometry[&key].clone();
        prim["material"] = json!(slot);
        let pos = &acc[prim["attributes"]["POSITION"].as_u64().unwrap() as usize];
        let mut scale = p.size.map(|v| v / 2.);
        if measured {
            for (axis, span) in extent(pos)?.into_iter().enumerate() {
                scale[axis] = if span == 0. { 1. } else { p.size[axis] / span };
            }
        }
        nodes.push(json!({"name":p.name,"mesh":meshes.len(),"translation":p.position,"rotation":rotation(p.rotation),"scale":scale}));
        if measured {
            let radius = if p.shape == Shape::Ring {
                p.profile_radius()
            } else {
                p.radius
            };
            nodes.last_mut().unwrap()["extras"] =
                source_extras(&p.name, p.shape.name(), p.size, radius, p.bevel);
        }
        meshes.push(json!({"name":p.name,"primitives":[prim]}));
    }
    let doc = json!({"asset":{"version":"2.0","generator":"Arachne CLI"},"scene":0,"scenes":[{"nodes":(0..nodes.len()).collect::<Vec<_>>()}],"nodes":nodes,"materials":mats,"meshes":meshes,"accessors":acc,"bufferViews":views,"buffers":[{"byteLength":bin.len()}]});
    write_glb_stream(out, &serde_json::to_vec(&doc)?, &bin)?;
    Ok(())
}
