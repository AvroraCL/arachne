use anyhow::{ensure, Context, Result};
use serde_json::{json, Value};
use std::{
    collections::{HashMap, HashSet},
    fs,
    io::Write,
    path::Path,
};
use wt_unpack::{
    blk,
    texlib::{Rgba, TextureLibrary},
    vehicle::{Alpha, Library, Vehicle},
};

// load_geometry keeps the upstream positions, primary UVs and material indices.
// Read t0 directly: the standard upstream colour export bakes camouflage and AO.
fn description(root: &Path, name: &str) -> Result<blk::Block> {
    for prefix in super::RES.iter().rev() {
        let path = root.join(prefix).join("dynModelDesc.bin");
        if path.is_file() {
            if let Some(b) = blk::parse(&fs::read(path)?, None)?
                .blocks
                .into_iter()
                .find(|b| b.name == name)
            {
                return Ok(b);
            }
        }
    }
    anyhow::bail!("未找到材质描述")
}
fn slots(desc: &blk::Block) -> Vec<[Option<&str>; 2]> {
    let child = |key: &str| desc.blocks.iter().find(|b| b.name == key);
    let textures: Vec<_> = child("tex")
        .into_iter()
        .flat_map(|b| &b.params)
        .filter_map(|(_, v)| match v {
            blk::Value::Str(s) => Some(s.trim_end_matches('*')),
            _ => None,
        })
        .collect();
    ["matR", "matS"]
        .into_iter()
        .filter_map(child)
        .flat_map(|list| &list.blocks)
        .map(|m| {
            let get = |key: &str| {
                m.params.iter().find_map(|(k, v)| match v {
                    blk::Value::Int(i) if k == key => textures.get(*i as usize).copied(),
                    _ => None,
                })
            };
            [get("t0"), get("t2").filter(|n| n.ends_with("_n"))]
        })
        .collect()
}

fn split(p: &[u8]) -> ([u8; 4], [u8; 4]) {
    let x = p[3] as f32 / 127.5 - 1.;
    let y = p[1] as f32 / 127.5 - 1.;
    let z = (1. - x * x - y * y).max(0.).sqrt();
    (
        [p[3], 255 - p[1], ((1. + z) * 127.5).round() as u8, 255],
        [0, 255 - p[0], p[2], 255],
    )
}

#[derive(Default)]
struct Glb {
    bytes: Vec<u8>,
    views: Vec<Value>,
    accessors: Vec<Value>,
    images: Vec<Value>,
}
impl Glb {
    fn align(&mut self) {
        self.bytes.resize(self.bytes.len().next_multiple_of(4), 0)
    }
    fn view(&mut self, start: usize) -> usize {
        self.views
            .push(json!({"buffer":0,"byteOffset":start,"byteLength":self.bytes.len()-start}));
        self.views.len() - 1
    }
    fn attribute(&mut self, kind: &str, count: usize, bytes: impl Iterator<Item = u8>) -> usize {
        self.align();
        let start = self.bytes.len();
        self.bytes.extend(bytes);
        let view = self.view(start);
        let ty = if kind == "SCALAR" { 5125 } else { 5126 };
        self.accessors
            .push(json!({"bufferView":view,"componentType":ty,"type":kind,"count":count}));
        self.accessors.len() - 1
    }
    fn geometry(&mut self, vehicle: &Vehicle) -> Result<Vec<Value>> {
        let mut parts = vec![];
        for m in &vehicle.meshes {
            if m.indices.is_empty() {
                continue;
            }
            let n = m.positions.len();
            ensure!(
                n > 0
                    && n == m.normals.len()
                    && n == m.uvs.len()
                    && m.indices.len() % 3 == 0
                    && m.indices.iter().all(|&i| (i as usize) < n)
                    && m.positions
                        .iter()
                        .chain(&m.normals)
                        .flatten()
                        .chain(m.uvs.iter().flatten())
                        .all(|v| v.is_finite()),
                "模型几何数据异常"
            );
            let p = self.attribute(
                "VEC3",
                n,
                m.positions.iter().flatten().flat_map(|v| v.to_le_bytes()),
            );
            let mut min = [f32::MAX; 3];
            let mut max = [f32::MIN; 3];
            for v in &m.positions {
                for k in 0..3 {
                    min[k] = min[k].min(v[k]);
                    max[k] = max[k].max(v[k]);
                }
            }
            self.accessors[p]["min"] = json!(min);
            self.accessors[p]["max"] = json!(max);
            let normal = self.attribute(
                "VEC3",
                n,
                m.normals.iter().flatten().flat_map(|v| v.to_le_bytes()),
            );
            let uv = self.attribute(
                "VEC2",
                n,
                m.uvs.iter().flatten().flat_map(|v| v.to_le_bytes()),
            );
            let indices = self.attribute(
                "SCALAR",
                m.indices.len(),
                m.indices.iter().flat_map(|v| v.to_le_bytes()),
            );
            parts.push(json!({"attributes":{"POSITION":p,"NORMAL":normal,"TEXCOORD_0":uv},"indices":indices,"material":m.material}));
        }
        ensure!(!parts.is_empty(), "该精度没有可绘制的网格");
        Ok(parts)
    }
    fn image(&mut self, name: &str, img: &Rgba) -> Result<usize> {
        self.align();
        let start = self.bytes.len();
        let mut enc = png::Encoder::new(&mut self.bytes, img.width, img.height);
        enc.set_color(png::ColorType::Rgba);
        enc.set_compression(png::Compression::Fast);
        let mut w = enc.write_header()?;
        w.write_image_data(&img.rgba)?;
        w.finish()?;
        let view = self.view(start);
        self.images
            .push(json!({"bufferView":view,"mimeType":"image/png","name":name}));
        Ok(self.images.len() - 1)
    }
    fn finish(mut self, mut doc: Value, path: &Path) -> Result<()> {
        self.align();
        doc["buffers"] = json!([{"byteLength":self.bytes.len()}]);
        doc["bufferViews"] = Value::Array(self.views);
        doc["accessors"] = Value::Array(self.accessors);
        if !self.images.is_empty() {
            doc["textures"] = Value::Array(
                (0..self.images.len())
                    .map(|i| json!({"source":i}))
                    .collect(),
            );
            doc["images"] = Value::Array(self.images);
        }
        let mut json = serde_json::to_vec(&doc)?;
        json.resize(json.len().next_multiple_of(4), b' ');
        let len = u32::try_from(28 + json.len() + self.bytes.len())?;
        let mut out = fs::File::create_new(path)?;
        let result = (|| -> std::io::Result<()> {
            out.write_all(b"glTF\x02\0\0\0")?;
            out.write_all(&len.to_le_bytes())?;
            for (kind, chunk) in [(b"JSON", json), (b"BIN\0", self.bytes)] {
                out.write_all(&(chunk.len() as u32).to_le_bytes())?;
                out.write_all(kind)?;
                out.write_all(&chunk)?;
            }
            out.flush()
        })();
        drop(out);
        if result.is_err() {
            let _ = fs::remove_file(path);
        }
        Ok(result?)
    }
}
pub fn convert(
    root: &Path,
    pack: &Path,
    name: &str,
    lod: usize,
    size: u32,
    path: &Path,
) -> Result<Value> {
    let mut vehicle = Library::with_index(root, Default::default())?
        .load_geometry(pack, name, lod)
        .context("无法解析此模型，请检查游戏版本或改用 LOD 0")?;
    // Animated billboard shaders have no static surface. Their opaque quads
    // would obscure the paintable mesh in a generic glTF viewport.
    vehicle.meshes.retain(|mesh| {
        let shader = &vehicle.materials[mesh.material].name;
        !["_propeller_front", "_propeller_side", "_aces_weapon_fire"]
            .iter()
            .any(|s| shader.ends_with(s))
    });
    let mut glb = Glb::default();
    let mut materials = Vec::new();
    let mut textures = HashMap::new();
    let mut missing = Vec::new();
    let mut colors = 0;
    let mut normals = 0;
    let desc = description(root, name)?;
    let keys = slots(&desc);
    ensure!(keys.len() == vehicle.materials.len(), "材质槽无法匹配");
    let mut counts = vec![0usize; keys.len()];
    for m in &vehicle.meshes {
        counts[m.material] += m.indices.len();
    }
    // The host starts painting the first material. Prefer a mapped exterior
    // surface, then its coverage, keeping stable order for equal scores.
    let mut order: Vec<_> = (0..counts.len()).filter(|&i| counts[i] > 0).collect();
    order.sort_by_key(|&i| std::cmp::Reverse((keys[i][0].is_some(), counts[i])));
    let mut indices = vec![0; keys.len()];
    for (new, &old) in order.iter().enumerate() {
        indices[old] = new;
    }
    for m in &mut vehicle.meshes {
        m.material = indices[m.material];
    }
    vehicle.meshes.sort_by_key(|m| m.material);
    let parts = glb.geometry(&vehicle)?;
    let mut names = HashSet::new();
    let lib = if size > 0 {
        Some(TextureLibrary::open(root)?)
    } else {
        None
    };
    for &i in &order {
        let m = &vehicle.materials[i];
        let mut label = keys[i][0].unwrap_or(&m.name).to_owned();
        if !names.insert(label.clone()) {
            label = format!("{}_{}", label, i);
        }
        let mut mat = json!({"name":label,"doubleSided":m.double_sided});
        match m.alpha {
            Alpha::Opaque => {}
            Alpha::Blend => mat["alphaMode"] = json!("BLEND"),
            Alpha::Mask(cutoff) => {
                mat["alphaMode"] = json!("MASK");
                mat["alphaCutoff"] = json!(cutoff);
            }
        }
        let mut pbr = json!({"metallicFactor":0.0,"roughnessFactor":0.8});
        if m.name.contains("_dynamic_glass") {
            pbr["baseColorFactor"] = json!([0.65, 0.8, 0.95, 0.25]);
            pbr["roughnessFactor"] = json!(0.15);
        }
        if let Some(lib) = lib.as_ref() {
            for (channel, key) in keys[i].iter().enumerate() {
                let Some(key) = *key else { continue };
                let ids = if let Some(&ids) = textures.get(&(channel, key)) {
                    ids
                } else {
                    let Some(mut img) = lib
                        .decode(key, size)
                        .with_context(|| format!("读取贴图失败 {key}"))?
                    else {
                        missing.push(key);
                        continue;
                    };
                    let ids = if channel == 0 {
                        (glb.image(key, &img)?, 0)
                    } else {
                        let mut mr = Vec::with_capacity(img.rgba.len());
                        for pixel in img.rgba.chunks_exact_mut(4) {
                            let (normal, surface) = split(pixel);
                            pixel.copy_from_slice(&normal);
                            mr.extend_from_slice(&surface);
                        }
                        let normal = glb.image(&format!("{key}_normal"), &img)?;
                        img.rgba = mr;
                        (normal, glb.image(&format!("{key}_metal_rough"), &img)?)
                    };
                    textures.insert((channel, key), ids);
                    ids
                };
                if channel == 0 {
                    pbr["baseColorTexture"] = json!({"index":ids.0});
                    colors += 1;
                } else {
                    mat["normalTexture"] = json!({"index":ids.0});
                    pbr["metallicRoughnessTexture"] = json!({"index":ids.1});
                    pbr["metallicFactor"] = json!(1.0);
                    pbr["roughnessFactor"] = json!(1.0);
                    normals += 1;
                }
            }
        }
        mat["pbrMetallicRoughness"] = pbr;
        materials.push(mat);
    }
    ensure!(
        size == 0 || colors > 0,
        "本地没有可读的底色贴图，请检查资源完整性，或选择仅模型"
    );
    let stats = json!({"name":name,"parts":parts.len(),"materials":order.len(),"colors":colors,"normals":normals,"missing":missing});
    glb.finish(json!({"asset":{"version":"2.0","generator":"Arachne wt-assets / wt-unpack"},"scene":0,
        "scenes":[{"nodes":[0]}],"nodes":[{"name":name,"mesh":0}],"meshes":[{"name":name,"primitives":parts}],"materials":materials}),path)?;
    Ok(stats)
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn primary_uv_is_not_repacked_or_flipped() {
        let uvs = vec![[0.0, 0.1], [0.25, 0.75], [1.0, -0.5]];
        let vehicle = Vehicle {
            name: "fixture".into(),
            nodes: vec![],
            materials: vec![],
            meshes: vec![wt_unpack::vehicle::Mesh {
                positions: vec![[0., 0., 0.], [1., 0., 0.], [0., 1., 0.]],
                normals: vec![[0., 0., 1.]; 3],
                uvs: uvs.clone(),
                indices: vec![0, 1, 2],
                ..Default::default()
            }],
        };
        let mut doc = Glb::default();
        let parts = doc.geometry(&vehicle).unwrap();
        let uv = parts[0]["attributes"]["TEXCOORD_0"].as_u64().unwrap();
        let view = doc.accessors[uv as usize]["bufferView"].as_u64().unwrap();
        let offset = doc.views[view as usize]["byteOffset"].as_u64().unwrap() as usize;
        let expected: Vec<_> = uvs.iter().flatten().flat_map(|f| f.to_le_bytes()).collect();
        assert_eq!(&doc.bytes[offset..offset + expected.len()], expected);
    }
    #[test]
    fn channels() {
        assert_eq!(
            super::split(&[40, 127, 100, 128]),
            ([128, 128, 255, 255], [0, 215, 100, 255])
        );
    }
}
