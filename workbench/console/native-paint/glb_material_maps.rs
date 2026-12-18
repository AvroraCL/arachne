//! Attach colour, tangent normal and packed ORM images in one non-destructive
//! GLB pass. Shared source images and unrelated material extensions stay intact.
use crate::{glb_image::Image, registered_glb::GlbFile};
use serde::Deserialize;
use serde_json::{json, Value};
use std::{
    collections::{HashMap, HashSet},
    fs,
    io::Write,
    path::{Path, PathBuf},
};

type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;

#[derive(Deserialize)]
#[serde(untagged)]
enum Selector {
    Name(String),
    Index(usize),
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Change {
    material: Selector,
    color: Option<PathBuf>,
    normal: Option<PathBuf>,
    orm: Option<PathBuf>,
    normal_scale: Option<f32>,
    occlusion_strength: Option<f32>,
}

struct Append<'a> {
    root: &'a Path,
    offset: usize,
    images: HashMap<PathBuf, usize>,
    textures: HashMap<(usize, Option<u64>), usize>,
    files: Vec<(PathBuf, usize)>,
}

fn add(doc: &mut Value, key: &str, value: Value) -> Result<usize> {
    let entries = doc
        .as_object_mut()
        .ok_or("GLB 元数据无效")?
        .entry(key)
        .or_insert_with(|| json!([]))
        .as_array_mut()
        .ok_or("GLB 数组无效")?;
    entries.push(value);
    Ok(entries.len() - 1)
}

impl Append<'_> {
    fn image(&mut self, doc: &mut Value, file: &Path) -> Result<usize> {
        let path = self.root.join(file).canonicalize()?;
        if !path.starts_with(self.root) {
            return Err("请把贴图放在清单目录或其子目录".into());
        }
        if let Some(&index) = self.images.get(&path) {
            return Ok(index);
        }
        let meta = path.metadata()?;
        if !meta.is_file() || meta.len() > 128 * 1024 * 1024 {
            return Err("请使用不超过 128 MiB 的 PNG".into());
        }
        let length = meta.len() as usize;
        let view = add(
            doc,
            "bufferViews",
            json!({"buffer":0,"byteOffset":self.offset,"byteLength":length}),
        )?;
        let index = add(
            doc,
            "images",
            json!({"bufferView":view,"mimeType":"image/png"}),
        )?;
        self.offset = self
            .offset
            .checked_add(length.next_multiple_of(4))
            .ok_or("GLB 过大")?;
        self.images.insert(path.clone(), index);
        self.files.push((path, length));
        Ok(index)
    }

    fn bind(&mut self, doc: &mut Value, slot: &mut Value, path: &Path) -> Result<()> {
        let source = self.image(doc, path)?;
        if slot.is_null() {
            *slot = json!({});
        }
        let info = slot.as_object_mut().ok_or("GLB 材质通道无效")?;
        let sampler = info
            .get("index")
            .and_then(Value::as_u64)
            .and_then(|i| doc["textures"][i as usize]["sampler"].as_u64());
        let index = if let Some(&id) = self.textures.get(&(source, sampler)) {
            id
        } else {
            let mut map = json!({"source":source});
            if let Some(i) = sampler {
                map["sampler"] = i.into();
            }
            let id = add(doc, "textures", map)?;
            self.textures.insert((source, sampler), id);
            id
        };
        info.insert("index".into(), index.into());
        Ok(())
    }
}

fn material(doc: &Value, target: &Selector) -> Result<usize> {
    let materials = doc["materials"].as_array().ok_or("GLB 缺少材质")?;
    match target {
        Selector::Index(i) if *i < materials.len() => Ok(*i),
        Selector::Index(_) => Err("材质编号越界".into()),
        Selector::Name(name) => {
            let mut found = materials
                .iter()
                .enumerate()
                .filter(|(_, m)| m["name"] == *name);
            let (i, _) = found.next().ok_or_else(|| format!("未找到材质 {name}"))?;
            if found.next().is_some() {
                return Err(format!("材质 {name} 重名，请指定编号").into());
            }
            Ok(i)
        }
    }
}

pub fn bind_material_maps(input: &Path, manifest: &Path, output: &Path) -> Result<(usize, usize)> {
    let changes: Vec<Change> =
        serde_json::from_reader(std::io::BufReader::new(fs::File::open(manifest)?))?;
    if changes.is_empty() {
        return Err("请选择至少一个材质".into());
    }
    let glb = GlbFile::open(input)?;
    let mut doc: Value = serde_json::from_slice(&glb.metadata)?;
    let size = glb.binary_size();
    let buffers = doc["buffers"].as_array().ok_or("GLB 缺少缓冲区")?;
    if buffers.len() != 1
        || buffers[0].get("uri").is_some()
        || buffers[0]["byteLength"]
            .as_u64()
            .is_none_or(|n| n > size as u64 || size as u64 - n > 3)
        || doc["images"]
            .as_array()
            .is_some_and(|v| v.iter().any(|i| i.get("uri").is_some()))
    {
        return Err("请使用贴图和网格均内嵌的 GLB".into());
    }
    let dir = manifest.canonicalize()?;
    let mut maps = Append {
        root: dir.parent().ok_or("清单目录无效")?,
        offset: size.next_multiple_of(4),
        images: HashMap::new(),
        textures: HashMap::new(),
        files: vec![],
    };
    let mut edited = HashSet::new();
    for row in changes {
        let index = material(&doc, &row.material)?;
        if !edited.insert(index) {
            return Err("同一材质的修改请写在同一行".into());
        }
        let mut mat = doc["materials"][index].take();
        if !mat.is_object()
            || mat
                .get("pbrMetallicRoughness")
                .is_some_and(|v| !v.is_object())
        {
            return Err("GLB PBR 材质无效".into());
        }
        if row.color.is_none() && row.normal.is_none() && row.orm.is_none() {
            return Err("至少指定 color、normal 或 orm 之一".into());
        }
        if row
            .normal_scale
            .is_some_and(|v| row.normal.is_none() || !v.is_finite() || v < 0.)
            || row
                .occlusion_strength
                .is_some_and(|v| row.orm.is_none() || !(0.0..=1.0).contains(&v))
        {
            return Err("法线强度应非负，遮蔽强度应为 0..1，并需指定对应贴图".into());
        }
        if let Some(path) = row.color {
            maps.bind(
                &mut doc,
                &mut mat["pbrMetallicRoughness"]["baseColorTexture"],
                &path,
            )?;
        }
        if let Some(path) = row.normal {
            maps.bind(&mut doc, &mut mat["normalTexture"], &path)?;
            if let Some(scale) = row.normal_scale {
                mat["normalTexture"]["scale"] = json!(scale);
            }
        }
        if let Some(path) = row.orm {
            let pbr = &mut mat["pbrMetallicRoughness"];
            maps.bind(&mut doc, &mut pbr["metallicRoughnessTexture"], &path)?;
            pbr["metallicFactor"] = json!(1.);
            pbr["roughnessFactor"] = json!(1.);
            maps.bind(&mut doc, &mut mat["occlusionTexture"], &path)?;
            if let Some(strength) = row.occlusion_strength {
                mat["occlusionTexture"]["strength"] = json!(strength);
            }
        }
        doc["materials"][index] = mat;
    }
    doc["buffers"][0]["byteLength"] = maps.offset.into();
    glb.write_extended(
        output,
        &serde_json::to_vec(&doc)?,
        maps.offset - size,
        |out| {
            out.write_all(&[0; 3][..size.next_multiple_of(4) - size])?;
            for (path, n) in &maps.files {
                let png = fs::read(path)?;
                if png.len() != *n || !png.starts_with(b"\x89PNG\r\n\x1a\n") {
                    return Err(format!("无效或已变化的 PNG {}", path.display()).into());
                }
                Image::decode(&png)?;
                out.write_all(&png)?;
                out.write_all(&[0; 3][..n.next_multiple_of(4) - n])?;
            }
            Ok(())
        },
    )?;
    Ok((edited.len(), maps.files.len()))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{
        document_png::encode,
        glb_binary::{split_glb, write_glb},
    };

    #[test]
    fn attaches_once_preserving_source_uv_samplers_and_animation() -> Result<()> {
        let dir = std::env::temp_dir().join(format!("arachne-bind-{}", uuid::Uuid::new_v4()));
        fs::create_dir(&dir)?;
        let src = dir.join("src.glb");
        let dst = dir.join("dst.glb");
        let manifest = dir.join("maps.json");
        let texture = dir.join("map.png");
        let bytes = [1, 2, 3, 4, 5, 6, 7, 8];
        let data = json!({
            "asset":{"version":"2.0"},
            "buffers":[{"byteLength":8}],
            "bufferViews":[{"buffer":0,"byteLength":8}],
            "materials":[{"name":"deck","pbrMetallicRoughness":{"baseColorTexture":{"index":0,"texCoord":1,"extensions":{"KHR_texture_transform":{"rotation":1.0}}}}},{"name":"steel"},{"name":"shared","normalTexture":{"index":0}}],
            "textures":[{"source":0,"sampler":0}],"images":[{"bufferView":0,"mimeType":"image/png"}],"samplers":[{"wrapS":33071}],
            "nodes":[{"skin":0}], "skins":[{"joints":[1]}], "animations":[{"name":"turn"}]
        });
        write_glb(&src, &serde_json::to_vec(&data)?, &bytes)?;
        let mut info = png::Info::with_size(1, 1);
        info.color_type = png::ColorType::Rgb;
        let png = encode(info, false, |_| &[116, 128, 255])?;
        fs::write(&texture, &png)?;
        fs::write(
            &manifest,
            r#"[{"material":"deck","color":"map.png","normal":"map.png","normalScale":0.5},{"material":1,"orm":"map.png","occlusionStrength":0.75}]"#,
        )?;
        assert_eq!(bind_material_maps(&src, &manifest, &dst)?, (2, 1));
        let full = fs::read(&dst)?;
        let (root, bin) = split_glb(&full).unwrap();
        let out: Value = serde_json::from_slice(root)?;
        for key in ["nodes", "skins", "animations", "samplers"] {
            assert_eq!(data[key], out[key]);
        }
        assert_eq!(&bin[..8], &bytes);
        assert_eq!(&bin[8..8 + png.len()], png);
        assert_eq!(out["buffers"][0]["byteLength"], bin.len());
        assert_eq!(out["materials"][2], data["materials"][2]);
        let color = &out["materials"][0]["pbrMetallicRoughness"]["baseColorTexture"];
        assert_eq!(color["texCoord"], 1);
        assert_eq!(
            color["extensions"]["KHR_texture_transform"]["rotation"],
            1.0
        );
        assert_eq!(out["textures"][1], json!({"source":1,"sampler":0}));
        assert_eq!(out["images"].as_array().unwrap().len(), 2);
        assert_eq!(out["materials"][0]["normalTexture"]["scale"], 0.5);
        let steel = &out["materials"][1];
        assert_eq!(steel["occlusionTexture"]["strength"], 0.75);
        assert_eq!(
            steel["pbrMetallicRoughness"]["metallicRoughnessTexture"]["index"],
            steel["occlusionTexture"]["index"]
        );
        assert_eq!(steel["occlusionTexture"]["index"], 2);
        assert!(bind_material_maps(&src, &manifest, &dst).is_err());
        assert_eq!(fs::read(&dst)?, full);
        let rejected = dir.join("bad.glb");
        fs::write(&texture, b"\x89PNG\r\n\x1a\ninvalid")?;
        assert!(bind_material_maps(&src, &manifest, &rejected).is_err());
        assert!(!rejected.exists());
        for value in [
            r#"[{"material":1,"color":"map.png"},{"material":"steel","normal":"map.png"}]"#,
            r#"[{"material":0,"normalScale":1.3,"orm":"map.png"}]"#,
            r#"[{"material":"bad","color":"map.png"}]"#,
            r#"[{"material":4,"orm":"map.png"}]"#,
        ] {
            fs::write(&manifest, value)?;
            assert!(bind_material_maps(&src, &manifest, &rejected).is_err());
            assert!(!rejected.exists());
        }
        fs::remove_dir_all(dir)?;
        Ok(())
    }
}
