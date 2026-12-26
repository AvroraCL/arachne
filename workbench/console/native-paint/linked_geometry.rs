// Append selected static meshes without decoding vertices. The caller resolves
// hierarchy and project identity. Reuse unchanged views on a linked refresh.
use crate::glb_binary::{split_glb, write_glb};
use serde::Deserialize;
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    path::{Path, PathBuf},
};

type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;
#[derive(Deserialize)]
struct Import {
    source: PathBuf,
    target: PathBuf,
    output: PathBuf,
    prefix: String,
    refresh: bool,
    parts: Vec<Part>,
    #[serde(default)]
    overrides: HashMap<usize, String>,
}
#[derive(Deserialize)]
struct Part {
    index: usize,
    matrix: [f64; 16],
    name: String,
    #[serde(default)]
    bound: bool,
}
struct Merge<'a> {
    src: Value,
    dst: Value,
    buffer: Vec<u8>,
    data: &'a [u8],
    views: HashMap<String, usize>,
    accessors: HashMap<Vec<u8>, usize>,
    mapped: HashMap<(&'static str, usize), usize>,
    prefix: String,
}
fn index(v: &Value) -> Result<usize> {
    Ok(usize::try_from(v.as_u64().ok_or("模型索引无效")?)?)
}
fn bytes<'a>(view: &Value, data: &'a [u8]) -> Result<&'a [u8]> {
    let start = usize::try_from(view["byteOffset"].as_u64().unwrap_or_default())?;
    let end = start
        .checked_add(index(&view["byteLength"])?)
        .ok_or("缓冲区过大")?;
    Ok(data.get(start..end).ok_or("模型数据越界")?)
}
impl Merge<'_> {
    fn append(&mut self, key: &str, v: Value) -> Result<usize> {
        if self.dst[key].is_null() {
            self.dst[key] = json!([]);
        }
        let a = self.dst[key].as_array_mut().ok_or("目标模型列表无效")?;
        a.push(v);
        Ok(a.len() - 1)
    }
    fn remap(&mut self, kind: &'static str, id: &mut Value) -> Result<()> {
        let i = index(id)?;
        if let Some(n) = self.mapped.get(&(kind, i)) {
            *id = json!(n);
            return Ok(());
        }
        let mut v = self.src[kind].get(i).ok_or("源模型缺少资源")?.clone();
        if !v.is_object() {
            return Err("源模型资源无效".into());
        }
        let mut replace = None;
        match kind {
            "materials" => {
                let label = format!("{}M{}", self.prefix, i);
                replace = self.dst[kind]
                    .as_array()
                    .and_then(|a| a.iter().position(|m| m["name"] == label));
                v["name"] = json!(label);
                v.as_object_mut().unwrap().remove("extras");
                for k in ["normalTexture", "occlusionTexture", "emissiveTexture"] {
                    if v.get(k).is_some() {
                        self.remap("textures", &mut v[k]["index"])?;
                    }
                }
                for k in ["baseColorTexture", "metallicRoughnessTexture"] {
                    if v["pbrMetallicRoughness"].get(k).is_some() {
                        self.remap("textures", &mut v["pbrMetallicRoughness"][k]["index"])?;
                    }
                }
                if v.get("extensions").is_some() {
                    return Err("暂不支持扩展材质，请先转为标准 PBR".into());
                }
            }
            "textures" => {
                self.remap("images", &mut v["source"])?;
                if v.get("sampler").is_some() {
                    self.remap("samplers", &mut v["sampler"])?;
                }
            }
            "images" | "accessors" => {
                if v.get("sparse").is_some() || v.get("uri").is_some() {
                    return Err("需要内嵌资源和普通访问器".into());
                }
                self.remap("bufferViews", &mut v["bufferView"])?;
            }
            "bufferViews" => {
                let data = bytes(&v, self.data)?;
                if index(&v["buffer"])? != 0 || v.get("extensions").is_some() {
                    return Err("暂不支持压缩网格".into());
                }
                let label = format!("{}V{}", self.prefix, i);
                if let Some(&idx) = self.views.get(&label) {
                    let previous = &self.dst[kind][idx];
                    if bytes(previous, &self.buffer)? == data {
                        v["byteOffset"] =
                            json!(previous["byteOffset"].as_u64().unwrap_or_default());
                        v["name"] = json!(label);
                        if v == *previous {
                            replace = Some(idx);
                        }
                    }
                }
                if replace.is_none() {
                    while self.buffer.len() % 4 != 0 {
                        self.buffer.push(0);
                    }
                    v["byteOffset"] = json!(self.buffer.len());
                    v["name"] = json!(label);
                    self.buffer.extend_from_slice(data);
                }
            }
            "samplers" => {}
            _ => return Err("未知资源类型".into()),
        }
        if kind == "accessors" {
            replace = self.accessors.get(&serde_json::to_vec(&v)?).copied();
        } else if replace.is_none() && kind != "bufferViews" {
            replace = self.dst[kind]
                .as_array()
                .and_then(|a| a.iter().position(|item| item == &v));
        }
        let n = if let Some(n) = replace {
            self.dst[kind][n] = v;
            n
        } else {
            self.append(kind, v)?
        };
        self.mapped.insert((kind, i), n);
        *id = json!(n);
        Ok(())
    }
    fn part(&mut self, p: Part, refresh: bool, overrides: &HashMap<usize, usize>) -> Result<()> {
        let node = &self.src["nodes"][p.index];
        if node.get("skin").is_some() {
            return Err("骨骼模型请先转为静态网格".into());
        }
        let mut mesh = self.src["meshes"][index(&node["mesh"])?].clone();
        for prim in mesh["primitives"].as_array_mut().ok_or("源网格无效")? {
            if prim.get("targets").is_some() || prim.get("extensions").is_some() {
                return Err("暂不支持形态键或压缩网格".into());
            }
            for a in prim["attributes"]
                .as_object_mut()
                .ok_or("源网格属性无效")?
                .values_mut()
            {
                self.remap("accessors", a)?;
            }
            if prim.get("indices").is_some() {
                self.remap("accessors", &mut prim["indices"])?;
            }
            if prim.get("material").is_some() {
                let source = index(&prim["material"])?;
                if let Some(local) = overrides.get(&source) {
                    prim["material"] = json!(local);
                } else {
                    self.remap("materials", &mut prim["material"])?;
                }
            }
        }
        let name = format!("{}{}", self.prefix, p.name);
        mesh["name"] = json!(name);
        let found = self.dst["nodes"]
            .as_array()
            .ok_or("目标场景无效")?
            .iter()
            .position(|n| n["name"] == name);
        if refresh != found.is_some() {
            return Err("引用物体已移除或名称冲突，请重新引用".into());
        }
        if let Some(n) = found {
            let m = index(&self.dst["nodes"][n]["mesh"])?;
            if p.bound {
                // Local weights and shape keys are indexed by primitive and vertex.
                // Conservatively reject reordered or replaced index streams.
                let old = self.dst["meshes"][m]["primitives"]
                    .as_array()
                    .ok_or("引用网格已移除")?;
                let new = mesh["primitives"].as_array().ok_or("源网格无效")?;
                let count = |prim: &Value| -> Result<usize> {
                    let id = index(&prim["attributes"]["POSITION"])?;
                    index(&self.dst["accessors"][id]["count"])
                };
                if old.len() != new.len() {
                    return Err("源网格分区已改变，已保留本地绑定".into());
                }
                for (a, b) in old.iter().zip(new) {
                    if a["indices"] != b["indices"]
                        || a["mode"] != b["mode"]
                        || count(a)? != count(b)?
                        || (a.get("indices").is_none()
                            && a["attributes"]["POSITION"] != b["attributes"]["POSITION"])
                    {
                        return Err("源网格拓扑已改变，已保留本地绑定和动画".into());
                    }
                }
            }
            *self.dst["meshes"].get_mut(m).ok_or("引用网格已移除")? = mesh;
            self.dst["nodes"][n] = json!({"name":name,"mesh":m,"matrix":p.matrix});
        } else {
            let m = self.append("meshes", mesh)?;
            let n = self.append("nodes", json!({"name":name,"mesh":m,"matrix":p.matrix}))?;
            let scene = self.dst["scene"].as_u64().unwrap_or_default() as usize;
            self.dst["scenes"][scene]["nodes"]
                .as_array_mut()
                .ok_or("缺少场景根节点")?
                .push(json!(n));
        }
        Ok(())
    }
}
pub fn link_geometry(config: &Path) -> Result<()> {
    let r: Import = serde_json::from_slice(&std::fs::read(config)?)?;
    let input = std::fs::read(r.source)?;
    let target = std::fs::read(r.target)?;
    let (src, data) = split_glb(&input).map_err(|_| "源 GLB 无效")?;
    let (dst, bin) = split_glb(&target).map_err(|_| "目标 GLB 无效")?;
    let mut merge = Merge {
        src: serde_json::from_slice(src)?,
        dst: serde_json::from_slice(dst)?,
        buffer: bin.to_vec(),
        data,
        prefix: r.prefix,
        mapped: HashMap::new(),
        views: HashMap::new(),
        accessors: HashMap::new(),
    };
    if r.refresh {
        if let Some(a) = merge.dst["bufferViews"].as_array() {
            for (i, v) in a.iter().enumerate() {
                if let Some(label) = v["name"].as_str().filter(|n| n.starts_with(&merge.prefix)) {
                    merge.views.insert(label.to_owned(), i);
                }
            }
        }
        if let Some(a) = merge.dst["accessors"].as_array() {
            for (i, v) in a.iter().enumerate() {
                merge.accessors.insert(serde_json::to_vec(v)?, i);
            }
        }
    }
    let mut overrides = HashMap::new();
    for (source, name) in r.overrides {
        let materials = merge.dst["materials"].as_array().ok_or("缺少本地材质")?;
        let mut matching = materials
            .iter()
            .enumerate()
            .filter(|(_, m)| m["name"] == name);
        let (id, _) = matching.next().ok_or("本地覆盖材质已移除")?;
        if matching.next().is_some() || name.starts_with(&merge.prefix) {
            return Err("请选择名称唯一的本地材质".into());
        }
        overrides.insert(source, id);
    }
    for p in r.parts {
        merge.part(p, r.refresh, &overrides)?;
    }
    merge.dst["buffers"][0]["byteLength"] = json!(merge.buffer.len());
    write_glb(&r.output, &serde_json::to_vec(&merge.dst)?, &merge.buffer)?;
    Ok(())
}
