mod scene;
// Append selected meshes without decoding vertices. The caller resolves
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
    views: HashMap<String, Vec<usize>>,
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
    fn use_extension(&mut self, name: &str) -> Result<()> {
        for key in ["extensionsUsed", "extensionsRequired"] {
            if key == "extensionsRequired"
                && !self.src[key]
                    .as_array()
                    .is_some_and(|a| a.iter().any(|n| n == name))
            {
                continue;
            }
            if !self.dst[key]
                .as_array()
                .is_some_and(|a| a.iter().any(|n| n == name))
            {
                self.append(key, json!(name))?;
            }
        }
        Ok(())
    }
    fn texture_info(&mut self, info: &mut Value) -> Result<()> {
        if !info.is_object() {
            return Err("源模型纹理信息无效".into());
        }
        self.remap("textures", &mut info["index"])?;
        if info["extensions"].get("KHR_texture_transform").is_some() {
            self.use_extension("KHR_texture_transform")?;
        }
        Ok(())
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
                        self.texture_info(&mut v[k])?;
                    }
                }
                for k in ["baseColorTexture", "metallicRoughnessTexture"] {
                    if v["pbrMetallicRoughness"].get(k).is_some() {
                        self.texture_info(&mut v["pbrMetallicRoughness"][k])?;
                    }
                }
                if v.get("extensions").is_some() {
                    return Err("暂不支持扩展材质，请先转为标准 PBR".into());
                }
            }
            "textures" => {
                // Both the fallback and the extension refer to the source
                // document's images. An extension-only texture has no fallback.
                let mut found = false;
                if let Some(source) = v.get_mut("source") {
                    self.remap("images", source)?;
                    found = true;
                }
                if let Some(extensions) = v.get_mut("extensions") {
                    for (name, ext) in extensions.as_object_mut().ok_or("源模型纹理扩展无效")?
                    {
                        if let Some(source) = ext.get_mut("source") {
                            self.remap("images", source)?;
                            found = true;
                        }
                        self.use_extension(name)?;
                    }
                }
                if !found {
                    return Err("源模型纹理缺少图像".into());
                }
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
                v["name"] = json!(label);
                // A source undo can restore any previously published version.
                // These ranges may still be shared, so reuse only exact matches
                // (including layout) without overwriting other versions.
                if let Some(versions) = self.views.get(&label) {
                    for &idx in versions.iter().rev() {
                        let previous = &self.dst[kind][idx];
                        v["byteOffset"] =
                            json!(previous["byteOffset"].as_u64().unwrap_or_default());
                        if v == *previous && bytes(previous, &self.buffer)? == data {
                            replace = Some(idx);
                            break;
                        }
                    }
                }
                if replace.is_none() {
                    while self.buffer.len() % 4 != 0 {
                        self.buffer.push(0);
                    }
                    v["byteOffset"] = json!(self.buffer.len());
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
    fn part(
        &mut self,
        p: &Part,
        refresh: bool,
        overrides: &HashMap<usize, usize>,
    ) -> Result<usize> {
        let node = &self.src["nodes"][p.index];
        let mut mesh = self.src["meshes"][index(&node["mesh"])?].clone();
        for prim in mesh["primitives"].as_array_mut().ok_or("源网格无效")? {
            if prim.get("extensions").is_some() {
                return Err("暂不支持压缩网格".into());
            }
            if let Some(targets) = prim.get_mut("targets") {
                for target in targets.as_array_mut().ok_or("形态键无效")? {
                    for a in target.as_object_mut().ok_or("形态键属性无效")?.values_mut() {
                        self.remap("accessors", a)?;
                    }
                }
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
            Ok(n)
        } else {
            let m = self.append("meshes", mesh)?;
            let n = self.append("nodes", json!({"name":name,"mesh":m,"matrix":p.matrix}))?;
            let scene = self.dst["scene"].as_u64().unwrap_or_default() as usize;
            self.dst["scenes"][scene]["nodes"]
                .as_array_mut()
                .ok_or("缺少场景根节点")?
                .push(json!(n));
            Ok(n)
        }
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
                    merge.views.entry(label.to_owned()).or_default().push(i);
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
    let joint_prefix = format!("{}joint_", merge.prefix);
    let clip_prefix = format!("{}clip_", merge.prefix);
    if r.parts.iter().any(|p| {
        merge.src["nodes"][p.index].get("skin").is_some()
            || merge.src["nodes"][p.index].get("weights").is_some()
    }) || merge.src.get("animations").is_some()
        || merge.dst["animations"]
            .as_array()
            .into_iter()
            .flatten()
            .any(|a| {
                a["name"]
                    .as_str()
                    .is_some_and(|n| n.starts_with(&clip_prefix))
            })
        || merge.dst["nodes"]
            .as_array()
            .into_iter()
            .flatten()
            .any(|v| {
                v["name"]
                    .as_str()
                    .is_some_and(|n| n.starts_with(&joint_prefix))
            })
    {
        merge.hierarchy(&r.parts, r.refresh, &overrides)?;
    } else {
        for p in &r.parts {
            merge.part(p, r.refresh, &overrides)?;
        }
    }
    merge.dst["buffers"][0]["byteLength"] = json!(merge.buffer.len());
    write_glb(&r.output, &serde_json::to_vec(&merge.dst)?, &merge.buffer)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn linked_textures_remap_alternatives_and_keep_used_extensions() {
        let mut merge = Merge {
            src: json!({
                "extensionsRequired":["EXT_texture_webp", "KHR_materials_unlit"],
                "extensionsUsed":["EXT_texture_webp", "KHR_texture_transform", "KHR_materials_unlit"],
                "bufferViews":[{"buffer":0,"byteLength":4},{"buffer":0,"byteOffset":4,"byteLength":4}],
                "images":[{"bufferView":0,"mimeType":"image/png"},{"bufferView":1,"mimeType":"image/webp"}],
                "textures":[{"source":0,"extensions":{"EXT_texture_webp":{"source":1}}},
                    {"extensions":{"EXT_texture_webp":{"source":1}}}],
                "materials":[{"pbrMetallicRoughness":{"baseColorTexture":{
                    "index":0,"extensions":{"KHR_texture_transform":{"texCoord":1}}}}}]
            }),
            dst: json!({"images":[{"name":"local"}], "extensionsUsed":["KHR_texture_transform"]}),
            buffer: Vec::new(),
            data: b"ABCD1234",
            views: HashMap::new(),
            accessors: HashMap::new(),
            mapped: HashMap::new(),
            prefix: "linked_".into(),
        };
        merge.remap("materials", &mut json!(0)).unwrap();
        let texture = &merge.dst["textures"][0];
        assert_eq!(texture["source"], 1);
        assert_eq!(texture["extensions"]["EXT_texture_webp"]["source"], 2);
        merge.remap("textures", &mut json!(1)).unwrap();
        let only = &merge.dst["textures"][1];
        assert!(only.get("source").is_none());
        assert_eq!(only["extensions"]["EXT_texture_webp"]["source"], 2);
        assert_eq!(
            merge.dst["extensionsUsed"],
            json!(["KHR_texture_transform", "EXT_texture_webp"])
        );
        assert_eq!(merge.dst["extensionsRequired"], json!(["EXT_texture_webp"]));
        assert_eq!(merge.buffer, b"ABCD1234");
    }
}
