use anyhow::{ensure, Context, Result};
use serde_json::{json, Value};
use std::{
    collections::{HashMap, HashSet},
    fs,
    hash::{DefaultHasher, Hash, Hasher},
    io::Write,
    path::Path,
};
use wt_unpack::{
    blk,
    texlib::{Rgba, TextureLibrary},
    vehicle::{Alpha, Library, Vehicle},
};
mod appearance;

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
// Mesh positions are already in model space. Keep the source node as a stable
// group across LODs, even if a different material becomes the primary slot.
fn layout_id(vehicle: &Vehicle) -> String {
    let mut hash = DefaultHasher::new();
    vehicle.name.hash(&mut hash);
    for node in &vehicle.nodes {
        (&node.name, node.parent).hash(&mut hash);
    }
    format!("{:016x}", hash.finish())
}

// Use the first source slot for each exact base-color key, before filtering
// or reordering. Two untextured materials have no shared image to group by.
fn texture_groups(name: &str, keys: &[[Option<&str>; 2]]) -> (String, Vec<usize>) {
    let mut hash = DefaultHasher::new();
    name.hash(&mut hash);
    keys.hash(&mut hash);
    let mut first = HashMap::new();
    let ids = keys
        .iter()
        .enumerate()
        .map(|(slot, pair)| match pair[0].filter(|k| !k.is_empty()) {
            Some(key) => *first.entry(key).or_insert(slot),
            None => slot,
        })
        .collect();
    (format!("tex1-{:016x}", hash.finish()), ids)
}

// Check the node mask against the complete LOD before applying the texture
// selection. A hidden object can span several independently selected images.
fn apply_preset(vehicle: &mut Vehicle, selection: &Value, layout: &str) -> Result<Value> {
    let mut texture = selection.clone();
    let groups = texture["groups"].as_array_mut().context("缺少贴图组")?;
    let available: HashSet<_> = vehicle.meshes.iter().map(|m| m.node).collect();
    let mask = groups
        .first()
        .and_then(|v| v["hiddenNodes"].as_array())
        .context("缺少外观预设")?;
    ensure!(
        !mask.is_empty() && mask.len() < available.len(),
        "外观预设无效"
    );
    let mut hidden = HashSet::new();
    for node in mask {
        let id = node
            .as_u64()
            .and_then(|n| usize::try_from(n).ok())
            .context("外观编号无效")?;
        ensure!(
            available.contains(&id) && hidden.insert(id),
            "外观预设已变更，请重新预览"
        );
    }
    vehicle.meshes.retain(|m| !hidden.contains(&m.node));
    groups.remove(0);
    texture["layout"] = json!(layout);
    Ok(texture)
}

fn select_groups(
    vehicle: &mut Vehicle,
    layout: &str,
    selection: &Value,
    artwork: &crate::language::Titles,
    texture_ids: Option<&[usize]>,
) -> Result<HashMap<usize, String>> {
    ensure!(selection["layout"] == layout, "部件索引已变更，请重新预览");
    let groups = selection["groups"].as_array().context("请选择外观部件")?;
    ensure!(
        !groups.is_empty() && groups.len() <= vehicle.meshes.len(),
        "部件数量无效"
    );
    let id_for = |m: &wt_unpack::vehicle::Mesh| texture_ids.map_or(m.node, |ids| ids[m.material]);
    let available: HashSet<_> = vehicle.meshes.iter().map(id_for).collect();
    let mut keep = HashSet::new();
    let mut aliases = HashMap::new();
    for value in groups {
        let id = value
            .get("id")
            .unwrap_or(value)
            .as_u64()
            .and_then(|n| usize::try_from(n).ok())
            .context("部件编号无效")?;
        ensure!(
            available.contains(&id) && keep.insert(id),
            "部件重复或在该精度下不可用，请重新预览"
        );
        if let Some(key) = value.get("artwork") {
            let title = key
                .as_str()
                .and_then(|k| artwork.get(k))
                .context("外观名称已变更，请更新索引")?;
            let locale = match value["language"].as_str() {
                Some("zh") => 1,
                Some("en") => 0,
                _ => anyhow::bail!("无效的名称语言"),
            };
            ensure!(value.get("alias").is_none(), "名称重复");
            aliases.insert(
                id,
                if title[locale].is_empty() {
                    &title[1 - locale]
                } else {
                    &title[locale]
                }
                .clone(),
            );
        } else if value.is_object() {
            let alias = value["alias"].as_str().context("缺少自定义名称")?.trim();
            ensure!(appearance::valid_alias(alias), "无效的外观名称");
            aliases.insert(id, alias.to_owned());
        }
    }
    vehicle.meshes.retain(|m| keep.contains(&id_for(m)));
    Ok(aliases)
}

fn grouped_scene(
    vehicle: &Vehicle,
    parts: Vec<Value>,
    layout: &str,
    labels: &HashMap<usize, appearance::Label>,
) -> Value {
    let mut indices = HashMap::new();
    let mut meshes = Vec::<Value>::new();
    let mut nodes = Vec::new();
    // First use order keeps the primary paint material first. Share textures
    // across nodes, but never merge objects just because they share a slot.
    for (mesh, part) in vehicle.meshes.iter().zip(parts) {
        let id = mesh.node;
        let index = *indices.entry(id).or_insert_with(|| {
            let index = nodes.len();
            let label = labels.get(&id);
            let title = label.map_or("Part", |label| &label.title);
            let name = format!("{}_{:03}", title, id + 1);
            nodes.push(json!({"name":name,"mesh":index,"extras":{"arachnePart":id,"arachneAppearance":label}}));
            meshes.push(json!({"name":name,"primitives":[]}));
            index
        });
        meshes[index]["primitives"]
            .as_array_mut()
            .unwrap()
            .push(part);
    }
    let roots: Vec<_> = (0..nodes.len()).collect();
    json!({"asset":{"version":"2.0","generator":"Arachne wt-assets / wt-unpack"},"scene":0,
        "scenes":[{"nodes":roots,"extras":{"arachnePartLayout":layout}}],"nodes":nodes,"meshes":meshes})
}

pub fn convert(
    root: &Path,
    pack: &Path,
    artwork: &crate::language::Titles,
    name: &str,
    lod: usize,
    size: u32,
    selection: Option<&Value>,
    path: &Path,
) -> Result<Value> {
    let mut vehicle = Library::with_index(root, Default::default())?
        .load_geometry(pack, name, lod)
        .context("无法解析此模型，请检查游戏版本或改用 LOD 0")?;
    // Animated billboard shaders have no static surface. Their opaque quads
    // would obscure the paintable mesh in a generic glTF viewport.
    vehicle.meshes.retain(|mesh| {
        let shader = &vehicle.materials[mesh.material].name;
        !mesh.indices.is_empty()
            && !["_propeller_front", "_propeller_side", "_aces_weapon_fire"]
                .iter()
                .any(|s| shader.ends_with(s))
    });
    let layout = layout_id(&vehicle);
    let mut glb = Glb::default();
    let mut materials = Vec::new();
    let mut textures = HashMap::new();
    let mut missing = Vec::new();
    let mut colors = 0;
    let mut normals = 0;
    let desc = description(root, name)?;
    let keys = slots(&desc);
    ensure!(keys.len() == vehicle.materials.len(), "材质槽无法匹配");
    let (texture_layout, texture_ids) = texture_groups(name, &keys);
    let preset_layout = format!("view1-{layout}-{texture_layout}");
    let mut aliases = HashMap::new();
    let mut texture_aliases = HashMap::new();
    if let Some(s) = selection {
        let filtered;
        let s = if s["layout"] == preset_layout {
            filtered = apply_preset(&mut vehicle, s, &texture_layout)?;
            &filtered
        } else {
            s
        };
        if s["layout"] == texture_layout {
            texture_aliases = select_groups(
                &mut vehicle,
                &texture_layout,
                s,
                artwork,
                Some(&texture_ids),
            )?;
        } else {
            aliases = select_groups(&mut vehicle, &layout, s, artwork, None)?;
        }
    }
    let mut labels = appearance::labels(&vehicle, &keys, &aliases, artwork);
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
        let group = texture_ids[i];
        let base = texture_aliases
            .get(&group)
            .map(String::as_str)
            .unwrap_or_else(|| keys[i][0].unwrap_or(&m.name));
        let mut label = base.to_owned();
        let mut suffix = i;
        while !names.insert(label.clone()) {
            label = format!("{base}_{suffix}");
            suffix += 1;
        }
        let mut mat = json!({"name":label,"doubleSided":m.double_sided,
            "extras":{"arachneTexture":{"id":group,"slot":i+1,"key":keys[i][0]}}});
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
                        appearance::sample(&mut labels, &vehicle, &keys, &order, key, &img);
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
        size == 0
            || colors > 0
            || selection.is_some() && order.iter().all(|&i| keys[i][0].is_none()),
        "本地没有可读的底色贴图，请检查资源完整性，或选择仅模型"
    );
    let stats = json!({"name":name,"parts":parts.len(),"materials":order.len(),"colors":colors,"normals":normals,"missing":missing});
    let mut scene = grouped_scene(&vehicle, parts, &layout, &labels);
    scene["scenes"][0]["extras"]["arachneTextureLayout"] = json!(texture_layout);
    scene["scenes"][0]["extras"]["arachnePresetLayout"] = json!(preset_layout);
    scene["materials"] = Value::Array(materials);
    glb.finish(scene, path)?;
    Ok(stats)
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn texture_selection_filters_primitives_without_merging_nodes() {
        let keys = [
            [Some("rose"), None],
            [Some("linen"), None],
            [Some("rose"), Some("detail_n")],
            [None, None],
            [None, None],
        ];
        let (layout, ids) = texture_groups("demo", &keys);
        assert_eq!(ids, [0, 1, 0, 3, 4]);
        let mut v = Vehicle {
            name: "demo".into(),
            nodes: vec![],
            materials: vec![],
            meshes: [(3, 0), (3, 1), (7, 2), (8, 3), (8, 4)]
                .into_iter()
                .map(|(node, material)| wt_unpack::vehicle::Mesh {
                    node,
                    material,
                    ..Default::default()
                })
                .collect(),
        };
        let pick = |v: &mut Vehicle, groups: Value| {
            select_groups(
                v,
                &layout,
                &json!({"layout":layout,"groups":groups}),
                &Default::default(),
                Some(&ids),
            )
        };
        assert!(pick(&mut v, json!([2])).is_err());
        let aliases = pick(&mut v, json!([{"id":0,"alias":"花纹"}])).unwrap();
        assert_eq!(aliases[&0], "花纹");
        assert_eq!(
            v.meshes
                .iter()
                .map(|m| (m.node, m.material))
                .collect::<Vec<_>>(),
            [(3, 0), (7, 2)]
        );
        let mut changed = keys;
        changed[2][0] = Some("new");
        assert_ne!(layout, texture_groups("demo", &changed).0);
        for hidden in [
            json!([]),
            json!([3, 7]),
            json!([8]),
            json!([3, 3]),
            json!(["3"]),
        ] {
            assert!(apply_preset(
                &mut v,
                &json!({"groups":[{"hiddenNodes":hidden},0]}),
                &layout
            )
            .is_err());
        }
        let filtered = apply_preset(
            &mut v,
            &json!({"groups":[{"hiddenNodes":[3]},{"id":0,"alias":"花纹"}]}),
            &layout,
        )
        .unwrap();
        let aliases =
            select_groups(&mut v, &layout, &filtered, &Default::default(), Some(&ids)).unwrap();
        assert_eq!(aliases[&0], "花纹");
        assert_eq!(v.meshes.len(), 1);
        assert_eq!(v.meshes[0].node, 7);
    }
    #[test]
    fn shared_materials_and_mixed_slots_keep_independent_groups() {
        let mut v = Vehicle {
            name: "fixture".into(),
            nodes: vec![],
            materials: vec![],
            meshes: [(3, 0), (9, 0), (3, 1)]
                .into_iter()
                .map(|(node, material)| wt_unpack::vehicle::Mesh {
                    node,
                    material,
                    ..Default::default()
                })
                .collect(),
        };
        let layout = layout_id(&v);
        let scene = grouped_scene(
            &v,
            vec![json!(1), json!(2), json!(3)],
            &layout,
            &HashMap::new(),
        );
        assert_eq!(scene["scenes"][0]["nodes"], json!([0, 1]));
        assert_eq!(scene["meshes"][0]["primitives"], json!([1, 3]));
        assert_eq!(scene["nodes"][1]["extras"]["arachnePart"], 9);
        for groups in [
            json!([]),
            json!([3, 3]),
            json!([7]),
            json!([-1]),
            json!(["9"]),
        ] {
            assert!(select_groups(
                &mut v,
                &layout,
                &json!({"layout":layout,"groups":groups}),
                &Default::default(),
                None
            )
            .is_err());
        }
        assert!(select_groups(
            &mut v,
            &layout,
            &json!({"layout":"old","groups":[3]}),
            &Default::default(),
            None
        )
        .is_err());
        assert_eq!(v.meshes.len(), 3);
        let aliases = select_groups(
            &mut v,
            &layout,
            &json!({"layout":layout,"groups":[{"id":3,"alias":"花瓣"}]}),
            &Default::default(),
            None,
        )
        .unwrap();
        assert_eq!(aliases[&3], "花瓣");
        let art = [(
            "decals/rose".to_owned(),
            ["Rose".to_owned(), "玫瑰花".to_owned()],
        )]
        .into();
        let sel =
            json!({"layout":layout,"groups":[{"id":3,"artwork":"decals/rose","language":"zh"}]});
        assert!(select_groups(&mut v, &layout, &sel, &Default::default(), None).is_err());
        assert_eq!(
            select_groups(&mut v, &layout, &sel, &art, None).unwrap()[&3],
            "玫瑰花"
        );
        assert_eq!(v.meshes.len(), 2);
        assert!(v.meshes.iter().all(|m| m.node == 3));
        assert_eq!(layout_id(&v), layout);
    }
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
