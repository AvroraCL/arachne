//! Portable v2 presets. Member names are content hashes, never host paths.
use super::{Preset, Result};
use serde::Deserialize;
use sha2::{Digest, Sha256};
use std::{
    collections::BTreeSet,
    fs::File,
    io::{BufReader, Read},
    path::Path,
};
use zip::ZipArchive;

pub(super) type Sources = ZipArchive<BufReader<File>>;
const MIB: u64 = 1024 * 1024;
pub(super) fn digest(data: &[u8]) -> String {
    arachne_paint::file_hash::digest_hex(Sha256::digest(data))
}
pub(super) fn load(path: &Path) -> Result<(Preset, Option<Sources>)> {
    let file = File::open(path)?;
    let len = file.metadata()?.len();
    if len > 512 * MIB {
        return Err("预设包超过 512 MiB".into());
    }
    let mut reader = BufReader::new(file);
    use std::io::BufRead;
    if !reader.fill_buf()?.starts_with(b"PK") {
        if len > MIB {
            return Err("交付预设不能超过 1 MiB".into());
        }
        let mut data = Vec::new();
        reader.read_to_end(&mut data)?;
        let plan = Preset::parse(&data)?;
        if plan.version != 1 {
            return Err("多车型预设请使用完整预设包".into());
        }
        return Ok((plan, None));
    }
    let mut zip = ZipArchive::new(reader)?;
    if zip.len() > 154 {
        return Err("预设文件数量超限".into());
    }
    // Streaming ZIP writers put sizes in data descriptors. Still enforce a
    // cumulative bound on central directory sizes and cap every actual read.
    let mut total = 0u64;
    for i in 0..zip.len() {
        total = total.saturating_add(zip.by_index_raw(i)?.size());
        if total > 512 * MIB {
            return Err("预设解压体积超限".into());
        }
    }
    let bytes = read(&mut zip, "preset.json", MIB)?;
    let preset = Preset::parse(&bytes)?;
    if preset.version != 2 {
        return Err("需要 v2 多车型预设".into());
    }
    let fleet = &preset.skin.as_ref().unwrap()["fleet"];
    let mut allowed = BTreeSet::from(["preset.json".to_owned()]);
    for a in fleet["assets"].as_array().ok_or("缺少专用贴图清单")? {
        let sha = a["sha256"].as_str().ok_or("缺少 DDS 指纹")?;
        allowed.insert(format!("{sha}.dds"));
    }
    for v in std::iter::once(fleet).chain(fleet["vehicles"].as_array().ok_or("缺少车型")?) {
        if let Some(sha) = v["model"].as_str() {
            let name = format!("{sha}.model");
            if allowed.insert(name.clone()) && digest(&read(&mut zip, &name, 64 * MIB)?) != sha {
                return Err("参考模型指纹不符".into());
            }
        }
    }
    if allowed.len() != zip.len() || zip.file_names().any(|n| !allowed.contains(n)) {
        return Err("预设包有多余或缺失文件".into());
    }
    Ok((preset, Some(zip)))
}
fn read(zip: &mut Sources, name: &str, limit: u64) -> Result<Vec<u8>> {
    let entry = zip.by_name(name)?;
    let size = entry.size();
    if size > limit || !entry.is_file() {
        return Err("预设包条目过大或类型错误".into());
    }
    let mut bytes = Vec::with_capacity(size as usize);
    entry.take(size + 1).read_to_end(&mut bytes)?;
    if bytes.len() as u64 != size {
        return Err("预设文件长度错误".into());
    }
    Ok(bytes)
}

#[derive(Deserialize)]
pub(super) struct Mapping {
    from: String,
    to: String,
}
#[derive(Deserialize)]
struct Model {
    obj: String,
    mtl: String,
}

// Match only the material's diffuse source. OBJ indices are independent of
// vertex indices, and negative indices are relative to the UVs seen so far.
fn mesh(model: &Model, maps: &[Mapping], file: &str) -> Result<(Vec<u8>, Vec<u8>)> {
    let mut selected = BTreeSet::new();
    let mut id = "";
    for line in model.mtl.lines() {
        let mut fields = line.split_whitespace();
        match fields.next() {
            Some("newmtl") => id = fields.next().unwrap_or(""),
            Some("map_Kd") if !id.is_empty() => {
                let path = fields
                    .last()
                    .unwrap_or("")
                    .rsplit(['/', '\\'])
                    .next()
                    .unwrap_or("");
                let stem = path
                    .rsplit_once('.')
                    .map_or(path, |p| p.0)
                    .to_ascii_lowercase();
                let longest = maps
                    .iter()
                    .filter(|m| {
                        let source = m.from.trim_end_matches('*').to_ascii_lowercase();
                        stem == source
                            || m.from.ends_with('*')
                                && stem
                                    .strip_prefix(&source)
                                    .is_some_and(|tail| tail.starts_with('_'))
                    })
                    .max_by_key(|m| m.from.len());
                if let Some(color) = longest {
                    // Only a paired native _c / _n source can share this OBJ
                    // material's UVs. Renamed output targets are irrelevant.
                    let source = color.from.trim_end_matches('*').to_ascii_lowercase();
                    let paired = source.strip_suffix("_c").is_some_and(|stem| {
                        let normal = format!("{stem}_n");
                        maps.iter().any(|m| {
                            m.to == file
                                && m.from.trim_end_matches('*').eq_ignore_ascii_case(&normal)
                        })
                    });
                    if color.to == file || paired {
                        selected.insert(id);
                    }
                }
            }
            _ => {}
        }
    }
    // Unrelated tiling materials can use coordinates outside this rasterizer's
    // range. Compact only the referenced indices, preserving all UV seams.
    let mut coords = Vec::new();
    let mut remap = Vec::new();
    let mut uv = Vec::new();
    let mut indices = Vec::new();
    let mut active = false;
    for line in model.obj.lines() {
        let mut parts = line.split_whitespace();
        match parts.next() {
            Some("vt") => {
                let u = parts.next().ok_or("缺少 U")?.parse::<f32>()?;
                let v = parts.next().ok_or("缺少 V")?.parse::<f32>()?;
                coords.push([u, 1. - v]);
                remap.push(None);
            }
            Some("usemtl") => active = selected.contains(parts.next().unwrap_or("")),
            Some("f") if active => {
                let n = coords.len() as i64;
                let mut first = None;
                let mut previous = None;
                for face in parts.take_while(|s| !s.starts_with('#')) {
                    let idx = face.split('/').nth(1).ok_or("缺少面 UV")?.parse::<i64>()?;
                    let i = if idx < 0 { n + idx } else { idx - 1 };
                    if !(0..n).contains(&i) {
                        return Err("参考模型 UV 索引越界".into());
                    }
                    let current = *remap[i as usize].get_or_insert_with(|| {
                        let k = (uv.len() / 8) as u32;
                        for x in coords[i as usize] {
                            uv.extend(x.to_le_bytes());
                        }
                        k.to_le_bytes()
                    });
                    if first.is_none() {
                        first = Some(current);
                        continue;
                    }
                    if let (Some(a), Some(b)) = (first, previous) {
                        indices.extend(a);
                        indices.extend(b);
                        indices.extend(current);
                    }
                    if indices.len() > 96 * 1024 * 1024 {
                        return Err("参考网格过大".into());
                    }
                    previous = Some(current);
                }
            }
            _ => {}
        }
    }
    if indices.is_empty() {
        return Err(format!("{file} 未找到参考模型 UV，请核对源名或明确关闭扩边").into());
    }
    Ok((uv, indices))
}
pub(super) fn pad(
    zip: &mut Sources,
    vehicles: &[super::skin::Vehicle],
    file: &str,
    bytes: &mut [u8],
) -> Result<()> {
    let mut meshes = Vec::new();
    let mut total = 0;
    for car in vehicles
        .iter()
        .filter(|v| v.maps.iter().any(|m| m.to == file))
    {
        let hash = car
            .model
            .as_ref()
            .ok_or("更新专用图并扩边需要对应车型的 OBJ 参考模型")?;
        let model: Model = serde_json::from_slice(&read(zip, &format!("{hash}.model"), 64 * MIB)?)?;
        let (uv, idx) = mesh(&model, &car.maps, file)?;
        total += uv.len() + idx.len();
        if total > 128 * 1024 * 1024 {
            return Err("参考 UV 总量超限".into());
        }
        meshes.push((uv, idx));
    }
    chromove_dds::native::pad_image(bytes, &meshes)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Asset {
    pub file: String,
    sha256: String,
    pub document_id: Option<String>,
    image_sha256: Option<String>,
    #[serde(default)]
    keep_alpha: bool,
    width: Option<usize>,
    height: Option<usize>,
}
impl Asset {
    pub fn original(&self, zip: &mut Sources) -> Result<(Vec<u8>, [usize; 2])> {
        let mut bytes = read(zip, &format!("{}.dds", self.sha256), 86 * MIB)?;
        if digest(&bytes) != self.sha256 {
            return Err(format!("专用 DDS 指纹不符 {}", self.file).into());
        }
        let size = chromove_dds::native::verify_original(&mut bytes)
            .map_err(|e| format!("{} · {e}", self.file))?;
        if self.document_id.is_some() && [self.width, self.height] != size.map(Some) {
            return Err(format!("{} 与文档尺寸不符，请检查比例", self.file).into());
        }
        Ok((bytes, size))
    }
    pub fn update(&self, bytes: &mut [u8], png: &[u8]) -> Result<bool> {
        if self.image_sha256.as_deref() == Some(&digest(png)) {
            return Ok(false);
        }
        chromove_dds::native::replace_image(bytes, png, self.keep_alpha)?;
        Ok(true)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn reference_uv_matches_slot_not_output_name() {
        let model=Model{obj:"vt 0 0\nvt 1 0\nvt 1 1\nvt 0 1\nusemtl A\nf 5/-4 6/-3 7/-2 8/-1\nusemtl B\nf 1/2 2/3 3/4".into(),mtl:"newmtl A\nmap_Kd textures/main_c_camo.jpg\nnewmtl B\nmap_Kd net.jpg".into()};
        let maps = [
            Mapping {
                from: "main_c*".into(),
                to: "new.dds".into(),
            },
            Mapping {
                from: "main_n*".into(),
                to: "coat.dds".into(),
            },
        ];
        let (uv, index) = mesh(&model, &maps, "new.dds").unwrap();
        assert_eq!(index.len(), 24);
        assert_eq!(&uv[4..8], &1f32.to_le_bytes());
        assert_eq!(mesh(&model, &maps, "coat.dds").unwrap().1, index);
        assert!(mesh(&model, &maps, "unrelated.dds").is_err());
    }
}
