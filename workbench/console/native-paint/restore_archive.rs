//! Restore portable project and historical delivery ZIPs into a staging directory.

use crate::archive_json;
use arachne_paint::registered_uv_matches;
use serde::Serialize;
use serde_json::{Map, Value};
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, BTreeSet};
use std::fs::{self, File, OpenOptions};
use std::io::{self, BufReader, Read, Seek, SeekFrom, Write};
use std::path::Path;
use zip::{read::ZipFile, ZipArchive};

const MIB: u64 = 1 << 20;
const MAX_ENTRIES: usize = 32768;
const MANIFEST: &str = "editable/manifest.json";
const PROJECT: &str = "project-report.json";
const DELIVERY: &str = "delivery-report.json";
const PROJECT_FORMAT: &str = "arachne-pbr-paint-project";
const INVALID: &str = "涂装 ZIP 的可编辑清单无效";
const BAD_ZIP: &str = "涂装交付包损坏或格式无效";
const FINGERPRINT: &str = "交付包内容指纹不一致";
const ENTRY_LIMIT: &str = "交付包文件超出导入大小限制";
const PNG_LIMIT: u64 = 72 * MIB;
const ASSET_LIMIT: u64 = 64 * MIB;
const INVALID_ASSET_PNG: &str = "素材须为完整的 PNG，且不超过 64 MiB 和 8192 像素宽高";
const RESTORE_ASSET_HASH: &str = "恢复时素材指纹变化";
const MAPS: [&str; 8] = ["BaseColor", "metallic", "roughness", "normal", "height", "emission", "alpha", "ao"];
const REGISTRATION: [(&str, u64); 4] = [("model.glb", 128), ("base.png", 72),
    ("metadata.json", 1), ("registration.json", 1)];
const SURFACE: [(&str, u64); 10] = [
    ("cache/geometry_report.json", 8), ("cache/resolved_config.json", 8),
    ("cache/mapping/surface.npz", 320), ("cache/mapping/faces.npz", 128),
    ("cache/mapping/edges.npz", 64), ("guides/cameras.json", 8),
    ("guides/surfaces.npz", 160), ("guides/top/receiver.png", 8),
    ("guides/top/protected.png", 8), ("guides/top/silhouette.png", 8),
];

type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;
type Object = Map<String, Value>;

fn require(condition: bool, message: &'static str) -> Result<()> {
    if condition { Ok(()) } else { Err(message.into()) }
}

fn field<'a>(value: &'a Value, key: &str) -> Result<&'a Value> {
    value.get(key).ok_or_else(|| INVALID.into())
}

fn object(value: &Value) -> Result<&Object> { value.as_object().ok_or_else(|| INVALID.into()) }
fn text(value: &Value) -> Result<&str> { value.as_str().ok_or_else(|| INVALID.into()) }
fn number(value: &Value) -> Result<u64> { value.as_u64().ok_or_else(|| INVALID.into()) }

fn is_digest(value: &str) -> bool {
    value.len() == 64 && value.bytes().all(|c| matches!(c, b'0'..=b'9' | b'a'..=b'f'))
}

fn digest(value: &Value) -> Result<&str> {
    let value = text(value)?;
    require(is_digest(value), INVALID)?;
    Ok(value)
}

fn supported_fields(value: &Value, keys: &[&str]) -> Result<()> {
    require(
        value.as_object().is_some_and(|fields| fields.keys().all(|key| keys.contains(&key.as_str()))),
        "不支持的属性",
    )
}

fn trim_label(value: &str) -> &str {
    // Match the JavaScript whitespace rules used for archived names.
    value.trim_matches(|ch: char| ch == '\u{feff}' || (ch != '\u{85}' && ch.is_whitespace()))
}

fn check_editable_manifest(manifest: &Value, project: bool) -> Result<()> {
    supported_fields(manifest, &["format", "version", "name", "revision", "previewId", "geometry", "paint", "modeling"])?;
    let geometry = field(manifest, "geometry")?;
    supported_fields(geometry, &["material", "modelSha256", "uvSha256", "registrationSha256", "editedModelSha256", "modelFingerprint"])?;
    let name = text(field(manifest, "name")?)?;
    let revision = field(manifest, "revision")?.as_f64().ok_or(INVALID)?;
    let material = text(field(geometry, "material")?)?;
    require(!trim_label(name).is_empty() && name.encode_utf16().count() <= 100
        && (0.0..=9_007_199_254_740_991.0).contains(&revision) && revision.fract() == 0.0
        && !material.is_empty() && material.encode_utf16().count() <= 256, INVALID)?;
    digest(field(geometry, "modelSha256")?)?;
    digest(field(geometry, "registrationSha256")?)?;
    if !project {
        let preview = text(field(manifest, "previewId")?)?;
        require((1..=100).contains(&preview.len())
            && preview.bytes().all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'_' | b'-')), INVALID)?;
        digest(field(geometry, "uvSha256")?)?;
    }
    supported_fields(field(manifest, "paint")?, &[
        "base", "baseChannels", "layers", "assets", "textFonts", "surfaceBindings", "materialGraph", "materials",
        "brushes", "imageDocuments", "objectNames", "sceneCursor", "renderCamera", "renderBookmarks",
        "renderAppearance", "renderLighting", "renderOptics", "renderPreset", "renderRegion", "renderVisibility",
        "sourceMaterials", "textureSets",
    ])
}

fn zip_count(file: &mut BufReader<File>) -> Result<usize> {
    const END: usize = 22;
    let size = file.get_ref().metadata()?.len();
    let bytes = size.min((END + 65535 + 20) as u64);
    let mut tail = vec![0; bytes as usize];
    file.seek(SeekFrom::Start(size - bytes))?;
    file.read_exact(&mut tail)?;
    let Some(position) = tail.windows(4).rposition(|window| window == b"PK\x05\x06") else {
        return Err("涂装 ZIP 文件损坏".into());
    };
    require(tail.len() - position >= END, "涂装 ZIP 文件损坏")?;
    let end = &tail[position..];
    let u16 = |at| u16::from_le_bytes(end[at..at + 2].try_into().unwrap()) as usize;
    let u32 = |at| u32::from_le_bytes(end[at..at + 4].try_into().unwrap()) as u64;
    let count = u16(10);
    let zip64 = position >= 20 && &tail[position - 20..position - 16] == b"PK\x06\x07";
    require(!zip64 && count <= MAX_ENTRIES && u32(12) <= 16 * MIB, "涂装 ZIP 目录超出大小限制")?;
    require(u16(4) == 0 && u16(6) == 0 && u16(8) == count && end.len() == END + u16(20)
        && u32(16) + u32(12) <= size - bytes + position as u64, "涂装 ZIP 目录无效")?;
    Ok(count)
}

struct Input {
    zip: ZipArchive<BufReader<File>>,
    entries: BTreeMap<String, usize>,
    buffer: Vec<u8>,
}

impl Input {
    fn open(path: &Path) -> Result<Self> {
        let mut file = BufReader::new(File::open(path)?);
        let count = zip_count(&mut file)?;
        let zip = ZipArchive::new(file).map_err(|_| BAD_ZIP)?;
        let entries: BTreeMap<_, _> = zip.file_names().enumerate().map(|(i, name)| (name.to_owned(), i)).collect();
        require(entries.len() == count && zip.len() == count, "交付包包含重名条目")?;
        Ok(Self { zip, entries, buffer: vec![0; MIB as usize] })
    }

    fn index(&self, name: &str) -> Result<usize> {
        self.entries.get(name).copied().ok_or_else(|| BAD_ZIP.into())
    }

    fn size(&mut self, name: &str) -> Result<u64> {
        let index = self.index(name)?;
        Ok(self.zip.by_index_raw(index).map_err(|_| BAD_ZIP)?.size())
    }

    fn transfer(&mut self, name: &str, limit: u64, expected: Option<&str>, target: &mut impl Write) -> Result<()> {
        let index = self.index(name)?;
        let mut entry = self.zip.by_index(index).map_err(|_| BAD_ZIP)?;
        let size = entry.size();
        require(valid_file(&entry), "交付包包含无效的文件条目")?;
        require((1..=limit).contains(&size), ENTRY_LIMIT)?;
        let mut remaining = size;
        let mut digest = expected.map(|_| Sha256::new());
        loop {
            let read = entry.read(&mut self.buffer).map_err(|_| BAD_ZIP)?;
            if read == 0 { break; }
            remaining = remaining.checked_sub(read as u64).ok_or(ENTRY_LIMIT)?;
            let bytes = &self.buffer[..read];
            if let Some(checksum) = &mut digest { checksum.update(bytes); }
            target.write_all(bytes)?;
        }
        require(remaining == 0, BAD_ZIP)?;
        if let Some((expected, digest)) = expected.zip(digest) {
            require(format!("{:x}", digest.finalize()) == expected, FINGERPRINT)?;
        }
        Ok(())
    }

    fn read(&mut self, name: &str, limit: u64, expected: Option<&str>) -> Result<Vec<u8>> {
        let mut bytes = Vec::new();
        self.transfer(name, limit, expected, &mut bytes)?;
        Ok(bytes)
    }

    fn json(&mut self, name: &str, limit: u64, expected: Option<&str>) -> Result<Value> {
        Ok(archive_json::parse(&self.read(name, limit, expected)?)?)
    }

    fn extract(&mut self, name: &str, limit: u64, expected: &str, target: &Path) -> Result<()> {
        let mut output = OpenOptions::new().write(true).create_new(true).open(target)?;
        self.transfer(name, limit, Some(expected), &mut output)
    }
}

fn valid_file(entry: &ZipFile<'_, BufReader<File>>) -> bool {
    matches!(entry.unix_mode().unwrap_or(0) & 0o170000, 0 | 0o100000) && !entry.is_dir() && !entry.encrypted()
}

fn metadata_matches(manifest: &Value, report: &Value, project: bool) -> Result<()> {
    let geometry = field(manifest, "geometry")?;
    let editable = field(report, "editable")?;
    require(matches!(field(manifest, "version")?.as_u64(), Some(1 | 2))
        && field(manifest, "revision")? == field(report, "revision")?
        && field(editable, "manifestPath")? == MANIFEST && geometry == field(editable, "geometry")?,
        "涂装包的修订或模型指纹不一致")?;
    let format = field(manifest, "format")?;
    if project {
        return require(format == PROJECT_FORMAT && field(report, "format")? == PROJECT_FORMAT
            && manifest.get("previewId").is_none() && geometry.get("uvSha256").is_none(), "可编辑工程副本格式无效");
    }
    let uv = field(report, "uv")?;
    let cycles = field(report, "cycles")?;
    let model = geometry.get("editedModelSha256").unwrap_or(field(geometry, "modelSha256")?);
    let signature = field(geometry, "uvSha256")?;
    require(format == "arachne-pbr-paint" && field(manifest, "previewId")? == field(report, "previewId")?
        && model == field(uv, "source_sha256")? && model == field(cycles, "source_sha256")?
        && [field(uv, "uv_before")?, field(uv, "uv_after")?, field(cycles, "uv_before")?, field(cycles, "uv_after")?]
            .into_iter().all(|value| value == signature),
        "交付包的修订、模型或 UV 指纹不一致")
}

fn hash_of<'a>(hashes: &'a Object, name: &str) -> Result<&'a str> {
    digest(hashes.get(name).ok_or(INVALID)?)
}

fn project_textures(input: &mut Input, report: &Value, hashes: &Object, revision: &Value, prefix: &str) -> Result<()> {
    let bake = field(report, "bake")?;
    let files = object(field(bake, "files")?)?;
    let resolution = field(bake, "resolution")?;
    let valid_maps = |channels: &[&str]| files.len() == channels.len() && channels.iter()
        .all(|channel| files.contains_key(&format!("{prefix}textures/f_16xl_{channel}.png")));
    require((valid_maps(&MAPS) || valid_maps(&MAPS[..3])) && resolution == &serde_json::json!([4096,4096]),
        "工程贴图清单无效")?;
    let name = format!("{prefix}projection-report.json");
    let projection = input.json(&name, 8 * MIB, Some(hash_of(hashes, &name)?))?;
    let projection_files = object(field(&projection, "files")?)?;
    require(field(&projection, "revision")? == revision && field(&projection, "resolution")? == resolution
        && field(&projection, "uv_unchanged")? == true && field(&projection, "draft")? == false
        && projection_files.len() == files.len() && projection_files.iter().all(|(name, hash)|
            files.get(&format!("{prefix}textures/{name}")) == Some(hash)),
        "工程贴图和预览校验报告不一致")?;
    for (file, hash) in files {
        let expected = digest(hash)?;
        require(hash_of(hashes, file)? == expected, "工程贴图指纹无效")?;
        input.transfer(file, PNG_LIMIT, Some(expected), &mut io::sink())?;
    }
    if let Some(output) = report.get("textureOutput") {
        let preset = text(field(output, "preset")?)?;
        let files = object(field(output, "files")?)?;
        require(field(output, "version")? == 1 && matches!(preset, "unreal-orm" | "unity-hdrp")
            && field(output, "resolution")? == resolution && (1..=8).contains(&files.len()), "贴图输出预设清单无效")?;
        let directory = format!("{prefix}presets/{preset}/");
        let mut members = input.entries.keys().filter(|name| name.starts_with(&directory));
        require(members.clone().count() == files.len() && members.all(|name| files.contains_key(name)),
            "贴图输出预设缺少文件")?;
        for (name, item) in files {
            let expected = digest(field(item, "sha256")?)?;
            let prefix_ok = name.strip_prefix(&directory).and_then(|name| name.strip_suffix(".png"))
                .is_some_and(|name| !name.is_empty() && name.bytes().all(|v| v.is_ascii_alphabetic() || v == b'_'));
            require(prefix_ok && hash_of(hashes, name)? == expected
                && matches!(text(field(item, "colorSpace")?)?, "linear" | "sRGB"), "贴图预设文件指纹无效")?;
            input.transfer(name, PNG_LIMIT, Some(expected), &mut io::sink())?;
        }
    }
    Ok(())
}

fn texture_sets(input: &mut Input, report: &Value, paint: &Value, hashes: &Object) -> Result<()> {
    let revision = field(report, "revision")?;
    project_textures(input, report, hashes, revision, "")?;
    if let Some(stacks) = report.get("textureSets") {
        let stacks = object(stacks)?;
        let slots = paint.get("textureSets").map(object).transpose()?;
        require(stacks.len() == slots.map_or(0, Object::len)
            && stacks.keys().all(|name| slots.is_some_and(|map| map.contains_key(name))),
            "交付纹理集与可编辑工程的材质槽不一致")?;
        let preview = field(field(report, "bake")?, "previewId")?;
        let mut directories = BTreeSet::new();
        for stack in stacks.values() {
            let directory = text(field(stack, "directory")?)?;
            let valid_directory = directory.strip_prefix("texture-sets/").and_then(|value| value.split_once('-'))
                .is_some_and(|(number, name)| !number.is_empty() && number.bytes().all(|v| v.is_ascii_digit())
                    && !name.is_empty() && name.chars().all(|v| v.is_alphanumeric() || matches!(v, '_' | '-' | ' ')));
            require(valid_directory && directories.insert(directory) && field(field(stack, "bake")?, "previewId")? == preview,
                "纹理集的交付路径或修订无效")?;
            project_textures(input, stack, hashes, revision, &format!("{directory}/"))?;
        }
    }
    Ok(())
}

fn read_local_json(path: &Path) -> Result<Value> {
    Ok(archive_json::parse(&fs::read(path)?)?)
}

fn base_png(path: &Path, preserved: bool) -> Result<()> {
    let mut reader = png::Decoder::new(BufReader::new(File::open(path)?)).read_info().map_err(|_| "包内底图格式无效")?;
    let size = [reader.info().width, reader.info().height];
    require(if preserved { size.into_iter().all(|v| (1..=8192).contains(&v)) } else { size == [4096; 2] },
        "包内底图格式无效")?;
    reader.finish().map_err(|_| "包内底图格式无效")?;
    Ok(())
}

fn registration(
    input: &mut Input, output: &Path, geometry: &Value, hashes: &Object,
    entries: &Object, uv: &str,
) -> Result<()> {
    let metadata = "registration/metadata.json";
    let meta = input.json(metadata, MIB, Some(hash_of(entries, metadata)?))?;
    let history: Vec<_> = match meta.get("history") {
        Some(list) => list.as_array().ok_or("历史投影模型清单无效")?.iter().map(digest).collect::<Result<_>>()?,
        None => Vec::new(),
    };
    require(history.iter().collect::<BTreeSet<_>>().len() == history.len(), "历史投影模型清单无效")?;
    let preserved = meta.get("legacySurface") == Some(&Value::Bool(true));
    let mut limits: BTreeMap<_, _> = REGISTRATION.iter().map(|(file, mibs)| (format!("registration/{file}"), *mibs)).collect();
    if preserved {
        limits.extend(SURFACE.iter().map(|(file, mibs)| (format!("registration/surface/{file}"), *mibs)));
    }
    let mut historical_bytes = 0;
    for sha in &history {
        let prefix = format!("registration/history/{sha}");
        require(hash_of(entries, &format!("{prefix}/model.glb"))? == *sha, "历史投影模型指纹不一致")?;
        for (file, mibs) in REGISTRATION {
            let name = format!("{prefix}/{file}");
            require(input.entries.contains_key(&name), "工程副本缺少历史投影登记文件")?;
            let size = input.size(&name)?;
            require((1..=mibs * MIB).contains(&size), ENTRY_LIMIT)?;
            historical_bytes += size;
            require(historical_bytes <= 1024 * MIB, "工程副本的历史投影登记文件超过 1 GiB")?;
            limits.insert(name, mibs);
        }
    }
    require(limits.len() == entries.len() && limits.keys().all(|name| entries.contains_key(name)),
        "原生交付包的登记文件不一致")?;
    let model_hash = digest(field(geometry, "modelSha256")?)?;
    let material = text(field(geometry, "material")?)?;
    require(hash_of(entries, "registration/model.glb")? == model_hash, "原生交付包的登记文件不一致")?;
    for (name, mibs) in limits {
        let hash = hash_of(entries, &name)?;
        require(hash_of(hashes, &name)? == hash, "登记文件指纹无效")?;
        // Every output path comes from the registration table or a validated hash.
        let target = output.join(&name);
        fs::create_dir_all(target.parent().ok_or(INVALID)?)?;
        input.extract(&name, mibs * MIB, hash, &target)?;
    }
    let folder = output.join("registration");
    for sha in history {
        let folder = folder.join("history").join(sha);
        let old = read_local_json(&folder.join("metadata.json"))?;
        let frame = read_local_json(&folder.join("registration.json"))?;
        let designs = object(field(field(&frame, "settings")?, "designs")?)?;
        let views = object(field(field(&frame, "cameras")?, "views")?)?;
        require(field(&old, "source_sha256")? == sha && field(&old, "material")? == material
            && field(&old, "uv_before")? == uv && field(&old, "uv_after")? == uv
            && designs.keys().map(String::as_str).eq(["top"]) && views.keys().map(String::as_str).eq(["top"])
            && registered_uv_matches(&folder.join("model.glb"), uv, None)?,
            "历史投影表面的模型、材质、原 UV 或投影机位不一致")?;
    }
    if preserved {
        let record = read_local_json(&folder.join("surface/cache/geometry_report.json"))?;
        require(field(&record, "legacy_uv_sha256")? == field(&meta, "legacyUvSha256")?
            && field(&record, "uv_before_sha256")? == field(&meta, "uv_before")?
            && field(&record, "uv_after_sha256")? == field(&meta, "uv_before")?
            && field(&record, "materials")? == &serde_json::json!([{"name":material,"file":"surface"}]),
            "迁移后的原绘制表面指纹不一致")?;
    }
    require(field(&meta, "source_sha256")? == model_hash && field(&meta, "material")? == material
        && field(&meta, "uv_unchanged")? == true && field(&meta, "uv_before")? == uv && field(&meta, "uv_after")? == uv
        && registered_uv_matches(&folder.join("model.glb"), uv, Some(material))?,
        "包内登记模型的材质或原 UV 不一致")?;
    base_png(&folder.join("base.png"), preserved)
}

#[derive(Serialize)]
struct RestoredAsset<'a> {
    id: &'a str,
    file: String,
    sha256: &'a str,
    name: &'a str,
    width: u32,
    height: u32,
    #[serde(skip_serializing_if = "Option::is_none")]
    purpose: Option<&'a str>,
}

fn asset_label(asset: &Value) -> Result<(&str, Option<&str>)> {
    supported_fields(asset, &["name", "path", "sha256", "purpose"])?;
    let invalid = "交付包素材记录无效";
    let name = asset.get("name").and_then(Value::as_str).ok_or(invalid)?;
    let label = trim_label(name);
    require(!label.is_empty() && name.encode_utf16().count() <= 100, invalid)?;
    let purpose = asset.get("purpose");
    require(purpose.is_none_or(|value| value == "selection"), "交付包素材用途无效")?;
    Ok((label, purpose.map(|_| "selection")))
}

fn asset_png_dimensions(mut reader: impl Read, size: u64, buffer: &mut [u8]) -> Result<(u32, u32)> {
    let mut signature = [0; 8];
    require((45..=ASSET_LIMIT).contains(&size), INVALID_ASSET_PNG)?;
    reader.read_exact(&mut signature).map_err(|_| INVALID_ASSET_PNG)?;
    require(signature == *b"\x89PNG\r\n\x1a\n", INVALID_ASSET_PNG)?;
    let mut remaining = size - 8;
    let mut dimensions = None;
    let mut image_data = false;
    while remaining >= 12 {
        let mut header = [0; 8];
        reader.read_exact(&mut header).map_err(|_| INVALID_ASSET_PNG)?;
        let length = u32::from_be_bytes(header[..4].try_into().unwrap());
        let kind = &header[4..];
        remaining = remaining.checked_sub(u64::from(length) + 12).ok_or(INVALID_ASSET_PNG)?;
        let mut crc = crc32fast::Hasher::new();
        crc.update(kind);
        if dimensions.is_none() {
            require(kind == b"IHDR" && length == 13, INVALID_ASSET_PNG)?;
            let mut info = [0; 13];
            reader.read_exact(&mut info).map_err(|_| INVALID_ASSET_PNG)?;
            let width = u32::from_be_bytes(info[..4].try_into().unwrap());
            let height = u32::from_be_bytes(info[4..8].try_into().unwrap());
            require((1..=8192).contains(&width) && (1..=8192).contains(&height), INVALID_ASSET_PNG)?;
            dimensions = Some((width, height));
            crc.update(&info);
        } else {
            let mut unread = length as usize;
            while unread > 0 {
                let count = unread.min(buffer.len());
                reader.read_exact(&mut buffer[..count]).map_err(|_| INVALID_ASSET_PNG)?;
                crc.update(&buffer[..count]);
                unread -= count;
            }
        }
        let mut checksum = [0; 4];
        reader.read_exact(&mut checksum).map_err(|_| INVALID_ASSET_PNG)?;
        require(crc.finalize() == u32::from_be_bytes(checksum), INVALID_ASSET_PNG)?;
        image_data |= kind == b"IDAT" && length > 0;
        if kind == b"IEND" {
            require(length == 0 && image_data && remaining == 0, INVALID_ASSET_PNG)?;
            return dimensions.ok_or_else(|| INVALID_ASSET_PNG.into());
        }
    }
    Err(INVALID_ASSET_PNG.into())
}

fn unpack_assets(input: &mut Input, output: &Path, paint: &Value, editable: &Value, hashes: &Object) -> Result<()> {
    let assets = object(field(paint, "assets")?)?;
    require(number(field(editable, "assetCount")?)? == assets.len() as u64, INVALID)?;
    let mut index = BTreeMap::new();
    let mut size = 0;
    for (id, asset) in assets {
        require(is_digest(id), INVALID)?;
        let (name, purpose) = asset_label(asset)?;
        let file = format!("paint-{id}.png");
        let member = format!("editable/assets/{file}");
        require(text(field(asset, "path")?)? == format!("assets/{file}") && field(asset, "sha256")? == id.as_str()
            && hash_of(hashes, &member)? == id, "交付包素材名称或指纹不一致")?;
        let bytes = input.size(&member)?;
        require((1..=ASSET_LIMIT).contains(&bytes), ENTRY_LIMIT)?;
        size += bytes;
        require(size <= 512 * MIB, "交付包的可编辑素材总计不能超过 512 MiB")?;
        let path = output.join(&file);
        input.extract(&member, ASSET_LIMIT, id, &path)?;
        let (width, height) = asset_png_dimensions(BufReader::new(File::open(path)?), bytes, &mut input.buffer)?;
        index.insert(id, RestoredAsset { id, file, sha256: id, name, width, height, purpose });
    }
    let metadata = OpenOptions::new().write(true).create_new(true).open(output.join("assets.json"))?;
    let mut metadata = io::BufWriter::new(metadata);
    serde_json::to_writer(&mut metadata, &index)?;
    metadata.flush()?;
    Ok(())
}

pub(crate) fn unpack(archive: &Path, output: &Path) -> Result<()> {
    let mut input = Input::open(archive)?;
    require(input.entries.contains_key(MANIFEST), "此 ZIP 缺少可编辑清单，请从新版涂装工作台重新交付")?;
    let project = input.entries.contains_key(PROJECT);
    require(project != input.entries.contains_key(DELIVERY), "涂装包缺少有效的校验报告")?;
    let report = input.json(if project { PROJECT } else { DELIVERY }, 8 * MIB, None)?;
    let hashes = object(field(&report, "fileSha256")?)?;
    let manifest_bytes = input.read(MANIFEST, 64 * MIB, Some(hash_of(hashes, MANIFEST)?))?;
    let manifest = archive_json::parse(&manifest_bytes)?;
    metadata_matches(&manifest, &report, project)?;
    check_editable_manifest(&manifest, project)?;
    let paint = field(&manifest, "paint")?;
    if project {
        if report.get("bake").is_some() {
            texture_sets(&mut input, &report, paint, hashes)?;
        }
        let geometry = field(&manifest, "geometry")?;
        if let Some(delivery) = report.get("delivery") {
            require(field(delivery, "version")? == 1 && report.get("bake").is_some() && report.get("registration").is_none(),
                "原生交付包格式无效")?;
            if let Some(entries) = delivery.get("registration") {
                let model = field(delivery, "model")?;
                require(field(model, "sourceGlbSha256")? == field(geometry, "modelSha256")?,
                    "原生交付包的登记模型指纹不一致")?;
                registration(&mut input, output, geometry, hashes, object(entries)?, digest(field(model, "uvSha256")?)?)?;
            }
        } else if let Some(entry) = report.get("registration") {
            require(object(entry)?.len() == 3 && field(entry, "version")? == 1, "工程副本的登记清单无效")?;
            registration(&mut input, output, geometry, hashes, object(field(entry, "files")?)?,
                digest(field(entry, "uvSha256")?)?)?;
        }
    }
    unpack_assets(&mut input, output, paint, field(&report, "editable")?, hashes)?;
    let mut file = OpenOptions::new().write(true).create_new(true).open(output.join("manifest.json"))?;
    file.write_all(&manifest_bytes)?;
    Ok(())
}

pub(crate) fn copy_assets(staging: &Path, destination: &Path) -> Result<()> {
    let index = read_local_json(&staging.join("assets.json"))?;
    let mut buffer = vec![0; MIB as usize];
    for id in object(&index)?.keys() {
        require(is_digest(id), RESTORE_ASSET_HASH)?;
        let file = format!("paint-{id}.png");
        let source = File::open(staging.join(&file))?;
        let mut output = OpenOptions::new().read(true).write(true).create_new(true).open(destination.join(file))?;
        let size = io::copy(&mut source.take(ASSET_LIMIT + 1), &mut output)?;
        require((1..=ASSET_LIMIT).contains(&size), RESTORE_ASSET_HASH)?;
        output.rewind()?;
        let mut checksum = Sha256::new();
        let mut output = output.take(ASSET_LIMIT + 1);
        loop {
            let count = output.read(&mut buffer)?;
            if count == 0 { break; }
            checksum.update(&buffer[..count]);
        }
        require(output.limit() == ASSET_LIMIT + 1 - size && format!("{:x}", checksum.finalize()) == *id, RESTORE_ASSET_HASH)?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use zip::{write::SimpleFileOptions, ZipWriter};

    #[test]
    fn restore_asset_png_with_checked_dimensions_and_label() {
        let folder = std::env::temp_dir().join(format!("arachne-restore-assets-{}", std::process::id()));
        fs::create_dir(&folder).unwrap();
        let archive = folder.join("assets.zip");
        let dst = folder.join("restored");
        fs::create_dir(&dst).unwrap();
        let mut pixels = Vec::new();
        {
            let mut encoder = png::Encoder::new(&mut pixels, 3, 2);
            encoder.set_color(png::ColorType::Rgba);
            encoder.write_header().unwrap().write_image_data(&[127; 24]).unwrap();
        }
        let restore = |bytes: &[u8], name: &str, purpose: Value| {
            let id = format!("{:x}", Sha256::digest(bytes));
            let file = format!("paint-{id}.png");
            let member = format!("editable/assets/{file}");
            let mut zip = ZipWriter::new(File::create(&archive).unwrap());
            zip.start_file(&member, SimpleFileOptions::default()).unwrap();
            zip.write_all(bytes).unwrap();
            zip.finish().unwrap();
            unpack_assets(
                &mut Input::open(&archive).unwrap(), &dst,
                &json!({"assets":{(&id):{"path":format!("assets/{file}"),"sha256":id,"name":name,"purpose":purpose}}}),
                &json!({"assetCount":1}), json!({(member):id}).as_object().unwrap(),
            )?;
            Ok::<_, Box<dyn std::error::Error>>((id, file))
        };
        assert_eq!(restore(&pixels, "😀".repeat(51).as_str(), json!("selection")).unwrap_err().to_string(), "交付包素材记录无效");
        assert_eq!(restore(&pixels, "蒙版", Value::Null).unwrap_err().to_string(), "交付包素材用途无效");
        // A valid archive fingerprint must never conceal damaged PNG chunks.
        assert_eq!(restore(&pixels[..pixels.len() - 1], "蒙版", json!("selection")).unwrap_err().to_string(), INVALID_ASSET_PNG);
        let mut corrupted = pixels.clone();
        let pos = corrupted.windows(4).position(|bytes| bytes == b"IDAT").unwrap() + 4;
        corrupted[pos] ^= 1;
        assert_eq!(restore(&corrupted, "蒙版", json!("selection")).unwrap_err().to_string(), INVALID_ASSET_PNG);
        assert!(!dst.join("assets.json").exists());
        let (id, file) = restore(&pixels, "\u{feff} 蒙版 ", json!("selection")).unwrap();
        assert_eq!(fs::read(dst.join(&file)).unwrap(), pixels);
        assert_eq!(read_local_json(&dst.join("assets.json")).unwrap(),
            json!({(&id):{"id":id,"file":file,"sha256":id,"name":"蒙版","width":3,"height":2,"purpose":"selection"}}));
        let published = folder.join("published");
        fs::create_dir(&published).unwrap();
        copy_assets(&dst, &published).unwrap();
        assert_eq!(fs::read(published.join(&file)).unwrap(), pixels);
        fs::write(dst.join(&file), &corrupted).unwrap();
        assert!(copy_assets(&dst, &published).is_err());
        assert_eq!(fs::read(published.join(&file)).unwrap(), pixels);
        fs::remove_file(published.join(&file)).unwrap();
        assert_eq!(copy_assets(&dst, &published).unwrap_err().to_string(), RESTORE_ASSET_HASH);
        fs::remove_dir_all(folder).unwrap();
    }

    #[test]
    fn restore_legacy_delivery_and_reject_duplicate_zip_members() {
        let folder = std::env::temp_dir().join(format!("arachne-restore-{}", std::process::id()));
        fs::create_dir(&folder).unwrap();
        let archive = folder.join("legacy.zip");
        let dst = folder.join("restored");
        fs::create_dir(&dst).unwrap();
        let model = "1".repeat(64);
        let uv = "2".repeat(64);
        let geometry = json!({"material":"外壳","modelSha256":model,"uvSha256":uv,"registrationSha256":"3".repeat(64)});
        let manifest = json!({"format":"arachne-pbr-paint","version":1,"name":"旧版涂装","revision":2,"previewId":"baked",
            "geometry":geometry,"paint":{"assets":{}}});
        let bytes = serde_json::to_vec(&manifest).unwrap();
        let checks = json!({"source_sha256":model,"uv_before":uv,"uv_after":uv});
        let write = |manifest: &Value, expected: Option<String>| {
            let bytes = serde_json::to_vec(manifest).unwrap();
            let mut zip = ZipWriter::new(File::create(&archive).unwrap());
            zip.start_file(MANIFEST, SimpleFileOptions::default()).unwrap();
            zip.write_all(&bytes).unwrap();
            zip.start_file("Editable/manifest.json", SimpleFileOptions::default()).unwrap();
            zip.write_all(b"other").unwrap();
            zip.start_file(DELIVERY, SimpleFileOptions::default()).unwrap();
            zip.write_all(&serde_json::to_vec(&json!({
                "revision":manifest["revision"],"previewId":manifest["previewId"],"uv":checks,"cycles":checks,
                "editable":{"manifestPath":MANIFEST,"geometry":manifest["geometry"],"assetCount":0},
                "fileSha256":{(MANIFEST):expected.unwrap_or_else(|| format!("{:x}", Sha256::digest(&bytes)))}
            })).unwrap()).unwrap();
            zip.finish().unwrap();
        };
        write(&manifest, Some("0".repeat(64)));
        assert_eq!(unpack(&archive, &dst).unwrap_err().to_string(), FINGERPRINT);
        for (key, value) in [("name", json!("\u{feff} ")), ("revision", json!(9_007_199_254_740_992u64)), ("previewId", json!("不可用"))] {
            let mut invalid = manifest.clone();
            invalid[key] = value;
            write(&invalid, None);
            assert_eq!(unpack(&archive, &dst).unwrap_err().to_string(), INVALID);
            assert!(!dst.join("assets.json").exists());
        }
        let mut invalid = manifest.clone();
        invalid["paint"]["unsupported"] = json!(true);
        write(&invalid, None);
        assert_eq!(unpack(&archive, &dst).unwrap_err().to_string(), "不支持的属性");
        write(&manifest, None);
        unpack(&archive, &dst).unwrap();
        assert_eq!(fs::read(dst.join("manifest.json")).unwrap(), bytes);
        let mut zip = fs::read(&archive).unwrap();
        let name = b"Editable/manifest.json";
        let positions: Vec<_> = zip.windows(name.len()).enumerate().filter_map(|(i, v)| (v == name).then_some(i)).collect();
        assert_eq!(positions.len(), 2);
        for position in positions { zip[position] = b'e'; }
        fs::write(&archive, zip).unwrap();
        assert_eq!(Input::open(&archive).err().unwrap().to_string(), "交付包包含重名条目");
        fs::remove_dir_all(folder).unwrap();
    }
}
