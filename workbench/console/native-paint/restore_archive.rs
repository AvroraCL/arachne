//! Restore portable project and historical delivery ZIPs into a staging directory.

use crate::{archive_json, archive_panorama, archive_sound};
use crate::archive_json::is_digest;
use crate::editable_manifest::{MANIFEST, PAINT_FIELDS, PROJECT_FORMAT, REGISTRATION, SURFACE};
use crate::registration_fingerprint::{find_archive_project, ArchiveGeometry, Source};
use crate::asset_png::{validate_png, ASSET_LIMIT};
#[cfg(test)]
use crate::asset_png::INVALID_ASSET_PNG;
use crate::registered_uv_matches;
use indexmap::IndexMap;
use serde::{Deserialize, Serialize};
use serde_json::value::{to_raw_value, RawValue};
use serde_json::{Map, Value};
use crate::file_hash::digest_hex;
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, BTreeSet};
use std::fs::{self, File, OpenOptions};
use std::io::{self, BufReader, Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};
use zip::{read::ZipFile, ZipArchive};

const MIB: u64 = 1 << 20;
const MAX_ENTRIES: usize = 32768;
const PROJECT: &str = "project-report.json";
const DELIVERY: &str = "delivery-report.json";
const INVALID: &str = "涂装 ZIP 的可编辑清单无效";
const BAD_ZIP: &str = "涂装交付包损坏或格式无效";
const FINGERPRINT: &str = "交付包内容指纹不一致";
const ENTRY_LIMIT: &str = "交付包文件超出导入大小限制";
const PNG_LIMIT: u64 = 72 * MIB;
pub(crate) const RESTORE_ASSET_HASH: &str = "恢复时素材指纹变化";
const MAPS: [&str; 8] = ["BaseColor", "metallic", "roughness", "normal", "height", "emission", "alpha", "ao"];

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
    supported_fields(manifest, &["format", "version", "name", "revision", "previewId", "geometry", "paint", "modeling", "composition"])?;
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
    supported_fields(field(manifest, "paint")?, PAINT_FIELDS)
}

pub(crate) fn zip_count(file: &mut BufReader<File>) -> Result<usize> {
    const END: usize = 22;
    let size = file.get_ref().metadata()?.len();
    let bytes = size.min((END + 65535 + 20) as u64);
    let mut tail = vec![0; bytes as usize];
    file.seek(SeekFrom::Start(size - bytes))?;
    file.read_exact(&mut tail)?;
    let Some(position) = tail.windows(4).rposition(|window| window == b"PK\x05\x06") else {
        return Err("ZIP 文件损坏".into());
    };
    require(tail.len() - position >= END, "ZIP 文件损坏")?;
    let end = &tail[position..];
    let u16 = |at| u16::from_le_bytes(end[at..at + 2].try_into().unwrap()) as usize;
    let u32 = |at| u32::from_le_bytes(end[at..at + 4].try_into().unwrap()) as u64;
    let count = u16(10);
    let zip64 = position >= 20 && &tail[position - 20..position - 16] == b"PK\x06\x07";
    require(!zip64 && count <= MAX_ENTRIES && u32(12) <= 16 * MIB, "ZIP 目录超出大小限制")?;
    require(u16(4) == 0 && u16(6) == 0 && u16(8) == count && end.len() == END + u16(20)
        && u32(16) + u32(12) <= size - bytes + position as u64, "ZIP 目录无效")?;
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
        require(file.get_ref().metadata()?.len() <= crate::capacity::ARCHIVE_MIB * MIB, ENTRY_LIMIT)?;
        let count = zip_count(&mut file).map_err(|error|format!("涂装 {error}"))?;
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
            require(digest_hex(digest.finalize()) == expected, FINGERPRINT)?;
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
        create_checked(target, |mut file| self.transfer(name, limit, Some(expected), &mut file))
    }

    // Validate PNG chunks, fingerprint and ZIP CRC in the same pass for
    // verification (sink) and restore (staged file).
    fn transfer_png(&mut self, name: &str, expected: &str, mut output: impl Write) -> Result<(u32, u32)> {
        struct HashReader<R>(R, Sha256);
        impl<R: Read> Read for HashReader<R> {
            fn read(&mut self, bytes: &mut [u8]) -> io::Result<usize> {
                let count = self.0.read(bytes)?;
                self.1.update(&bytes[..count]);
                Ok(count)
            }
        }
        let index = self.index(name)?;
        let entry = self.zip.by_index(index).map_err(|_| BAD_ZIP)?;
        require(valid_file(&entry), "交付包包含无效的文件条目")?;
        let size = entry.size();
        let mut reader = BufReader::new(HashReader(entry, Sha256::new()));
        let dimensions = validate_png(&mut reader, size, &mut self.buffer, &mut output)?;
        require(reader.read(&mut [0]).map_err(|_| BAD_ZIP)? == 0, BAD_ZIP)?;
        require(digest_hex(reader.into_inner().1.finalize()) == expected, FINGERPRINT)?;
        output.flush()?;
        Ok(dimensions)
    }
}

// Only clean up files we created, after closing the handle on all platforms.
fn create_checked<T>(target: &Path, write: impl FnOnce(File) -> Result<T>) -> Result<T> {
    let file = OpenOptions::new().read(true).write(true).create_new(true).open(target)?;
    write(file).inspect_err(|_| { let _ = fs::remove_file(target); })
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

fn texture_sets(
    input: &mut Input, report: &Value, paint: &Value, hashes: &Object, unused: &BTreeSet<&str>,
) -> Result<()> {
    let revision = field(report, "revision")?;
    project_textures(input, report, hashes, revision, "")?;
    if let Some(stacks) = report.get("textureSets") {
        let stacks = object(stacks)?;
        let slots = paint.get("textureSets").map(object).transpose()?;
        require(stacks.len() + unused.len() == slots.map_or(0, Object::len)
            && unused.iter().all(|&name| !stacks.contains_key(name) && slots.is_some_and(|map| map.contains_key(name)))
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
            require(historical_bytes <= crate::capacity::ARCHIVE_MIB * MIB, "工程副本的历史投影登记文件超过 3 GiB")?;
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

fn unpack_assets<'a>(
    input: &mut Input, output: Option<&Path>, paint: &'a Value, editable: &Value, hashes: &Object,
) -> Result<BTreeMap<&'a str, RestoredAsset<'a>>> {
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
        require(size <= 2048 * MIB, "交付包的可编辑素材总计不能超过 2 GiB")?;
        let Some(output) = output else {
            input.transfer_png(&member, id, io::sink())?;
            continue;
        };
        let path = output.join(&file);
        let (width, height) = create_checked(&path, |file| {
            input.transfer_png(&member, id, io::BufWriter::with_capacity(64 * 1024, file))
        })?;
        index.insert(id.as_str(), RestoredAsset { id, file, sha256: id, name, width, height, purpose });
    }
    if let Some(output) = output {
        let mut metadata = io::BufWriter::new(File::create_new(output.join("assets.json"))?);
        serde_json::to_writer(&mut metadata, &index)?;
        metadata.flush()?;
    }
    Ok(index)
}

const CHECKED_ANIMATION: &str = "checked-animation.json";
const CLIP_LIMIT: u64 = 64 * MIB;

fn stage_animation(folder: &Path, raw: &RawValue) -> Result<Option<String>> {
    if raw.get().len() < 512 * 1024 {
        return Ok(None);
    }
    let Some(clip) = crate::animation::Clip::prepare_archive(raw) else {
        return Ok(None);
    };
    let bytes = clip.get().as_bytes();
    if bytes.len() as u64 > CLIP_LIMIT {
        return Ok(None);
    }
    File::create_new(folder.join(CHECKED_ANIMATION))?.write_all(bytes)?;
    Ok(Some(digest_hex(Sha256::digest(bytes))))
}

struct Restored {
    manifest: Box<RawValue>,
    checked_animation: Option<String>,
}

fn restore_manifest(
    original: &[u8], panorama: Option<&[u8]>, assets: &BTreeMap<&str, RestoredAsset<'_>>,
    staging: Option<&Path>,
) -> Result<Restored> {
    type Fields<'a> = IndexMap<String, &'a RawValue>;
    // Borrow nested paint, stroke and model records without rewriting their order.
    let manifest: Fields<'_> = serde_json::from_slice(original)?;
    let mut paint: Fields<'_> = serde_json::from_str(manifest["paint"].get())?;
    // Only take the clip out of the usual editor validation path after
    // native Clip::prepare has successfully validated it in full.
    let checked_animation = match staging.zip(paint.get("animation")) {
        Some((folder, raw)) => stage_animation(folder, raw)?,
        None => None,
    };
    if checked_animation.is_some() {
        paint.shift_remove("animation");
    }
    let lighting;
    if let Some(bytes) = panorama {
        lighting = archive_panorama::embed(paint["renderLighting"],bytes)?;
        paint.insert("renderLighting".into(),&lighting);
    }
    let original_assets: Fields<'_> = serde_json::from_str(paint["assets"].get())?;
    let checked: IndexMap<_, _> = original_assets.keys().map(|id| (id, &assets[id.as_str()])).collect();
    let checked = to_raw_value(&checked)?;
    paint.insert("assets".into(), &checked);
    // Write paint inline. The embedded panorama and animation can occupy
    // most of the manifest, so serializing paint separately doubles peak RAM.
    #[derive(Serialize)]
    #[serde(untagged)]
    enum Field<'a> {
        Paint(&'a Fields<'a>),
        Raw(&'a RawValue),
    }
    let document: IndexMap<_, _> = manifest.into_iter().map(|(key, raw)| {
        let field = if key == "paint" { Field::Paint(&paint) } else { Field::Raw(raw) };
        (key, field)
    }).collect();
    Ok(Restored { manifest: to_raw_value(&document)?, checked_animation })
}

fn unpack_checked(archive: &Path, output: &Path, native_animation: bool) -> Result<Restored> {
    check_archive(archive, output, Some(output), |_, bytes, sky, assets| {
        restore_manifest(bytes, sky, assets, native_animation.then_some(output))
    })
}

fn compatible(manifest:&Value, report:&Value) -> bool {
    matches!(manifest["version"].as_u64(), Some(1 | 2))
        && archive_panorama::reference(manifest,report).is_ok()
        && archive_sound::references(manifest,report).is_ok()
        && report["editable"].get("environment").is_none_or(|env|
            matches!(env["schema"].as_u64(),Some(1 | 2 | archive_sound::SCHEMA)) && env["format"] == manifest["version"] && env["storage"] == 1
            && env["api"].as_u64().is_some_and(|api| api <= crate::WORKBENCH_API as u64))
}

fn check_archive<T>(
    archive: &Path, output: &Path, asset_dir: Option<&Path>,
    finish: impl FnOnce(&Value, &[u8], Option<&[u8]>, &BTreeMap<&str, RestoredAsset<'_>>) -> Result<T>,
) -> Result<T> {
    let mut input = Input::open(archive)?;
    require(input.entries.contains_key(MANIFEST), "此 ZIP 缺少可编辑清单，请从新版涂装工作台重新交付")?;
    let project = input.entries.contains_key(PROJECT);
    require(project != input.entries.contains_key(DELIVERY), "涂装包缺少有效的校验报告")?;
    let report = input.json(if project { PROJECT } else { DELIVERY }, 8 * MIB, None)?;
    let hashes = object(field(&report, "fileSha256")?)?;
    let manifest_bytes = input.read(MANIFEST, 64 * MIB, Some(hash_of(hashes, MANIFEST)?))?;
    let manifest = archive_json::manifest_metadata(&manifest_bytes)?;
    require(compatible(&manifest,&report), "工程需要不同的格式或运行环境，请使用对应版本打开")?;
    metadata_matches(&manifest, &report, project)?;
    check_editable_manifest(&manifest, project)?;
    let sky = if let Some(sha) = archive_panorama::reference(&manifest,&report)? {
        let name = archive_panorama::MEMBER;
        require(hash_of(hashes,name)? == sha && input.size(name)? == archive_panorama::SIZE as u64, INVALID)?;
        let bytes = input.read(name,archive_panorama::SIZE as u64,Some(sha))?;
        require(archive_panorama::valid(&bytes),INVALID)?;
        Some(bytes)
    } else { None };
    // Older projects retain their existing manifest, asset and geometry checks.
    if let Some(expected) = report["editable"].get("inventory") {
        crate::editable_manifest::check_inventory(&manifest_bytes, expected)?;
    }
    let paint = field(&manifest, "paint")?;
    if project {
        let mut unused = BTreeSet::new();
        if let Some(list) = report.get("unusedTextureSets") {
            let list = list.as_array().ok_or(INVALID)?;
            require(report.get("bake").is_some() && report.get("textureSets").is_some(), INVALID)?;
            for name in list {
                require(unused.insert(text(name)?), INVALID)?;
            }
        }
        if report.get("bake").is_some() {
            texture_sets(&mut input, &report, paint, hashes, &unused)?;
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
        // A report cannot opt a visible surface out of the verified delivery.
        // Validate any claimed exceptions against the embedded GLB itself.
        if !unused.is_empty() {
            require(report.get("registration").is_some() || report["delivery"].get("registration").is_some(), INVALID)?;
            let scene = crate::model_file_binding::read_render_scene_info(
                &output.join("registration/model.glb"), digest(field(geometry, "modelSha256")?)?,
            )?;
            require(unused.iter().all(|&name| scene.unused_texture_slots.contains(name)),
                "交付包跳过了仍有物体使用的纹理集")?;
        }
    }
    for id in archive_sound::references(&manifest,&report)? {
        let member = archive_sound::member(id);
        require(hash_of(hashes, &member)? == id, "工程音频校验失败")?;
        let size = input.size(&member)?;
        require((1..=archive_sound::MAX_BYTES).contains(&size), ENTRY_LIMIT)?;
        if let Some(dir) = asset_dir {
            input.extract(&member, size, id, &dir.join(archive_sound::file(id)))?;
        } else {
            input.transfer(&member, size, Some(id), &mut io::sink())?;
        }
    }
    if let Some(composition) = manifest.get("composition") {
        let mut total = 0;
        for id in crate::editable_manifest::composition_hashes(composition)? {
            let member = format!("editable/composition/{id}");
            require(hash_of(hashes, &member)? == id, INVALID)?;
            let size = input.size(&member)?;
            total += size;
            require((1..=96 * MIB).contains(&size) && total <= 2048 * MIB, ENTRY_LIMIT)?;
            if let Some(dir) = asset_dir {
                input.extract(&member, size, id, &dir.join(format!("composition-{id}")))?;
            } else {
                input.transfer(&member, size, Some(id), &mut io::sink())?;
            }
        }
    }
    let assets = unpack_assets(&mut input, asset_dir, paint, field(&report, "editable")?, hashes)?;
    finish(&manifest, &manifest_bytes, sky.as_deref(), &assets)
}

/// Inspect the hash-bound manifest only. No extraction, registration or migration.
/// Unknown versions may be described but never passed to an older writer.
pub fn inspect(archive: &Path, output: impl Write) -> Result<()> {
    use base64::{engine::general_purpose::STANDARD, Engine};
    let mut input = Input::open(archive)?;
    let project = input.entries.contains_key(PROJECT);
    require(project != input.entries.contains_key(DELIVERY), BAD_ZIP)?;
    let report = input.json(if project { PROJECT } else { DELIVERY }, 8 * MIB, None)?;
    let hashes = object(field(&report, "fileSha256")?)?;
    let bytes = input.read(MANIFEST, 64 * MIB, Some(hash_of(hashes, MANIFEST)?))?;
    let manifest = archive_json::manifest_metadata(&bytes)?;
    drop(bytes);
    let version = number(field(&manifest, "version")?)?;
    let env = report["editable"].get("environment");
    let supported = compatible(&manifest,&report)
        && metadata_matches(&manifest, &report, project).is_ok()
        && check_editable_manifest(&manifest, project).is_ok();
    let paint = &manifest["paint"];
    let layers = paint["layers"].as_array().map_or(0, Vec::len);
    let sets = paint["textureSets"].as_object();
    let extra_layers = sets.into_iter().flat_map(Map::values)
        .filter_map(|set| set["layers"].as_array()).map(Vec::len).sum::<usize>();
    let mut thumbnail = None;
    let model = "registration/model.glb";
    if supported && input.entries.contains_key(model) && input.size(model)? <= 32 * MIB {
        // A delivery contains two GLBs. Only preview the registered source
        // that will actually be restored, never the baked export.
        let source = &manifest["geometry"]["modelSha256"];
        let uv = match report.get("delivery") {
            Some(d) if d["version"] == 1 && d["model"]["sourceGlbSha256"] == *source
                && d["registration"][model] == *source && report["fileSha256"][model] == *source =>
                d["model"]["uvSha256"].as_str(),
            Some(_) => None,
            None => report["registration"]["uvSha256"].as_str(),
        };
        if let Some(uv) = uv {
            let bytes = input.read(model, 32 * MIB, Some(hash_of(hashes, model)?))?;
            thumbnail = crate::ProofViews::archive(&bytes, uv).ok().map(|png| STANDARD.encode(png));
        }
    }
    serde_json::to_writer(output, &serde_json::json!({
        "version":version,"supported":supported,"environment":env,"thumbnail":thumbnail,
        "name":text(field(&manifest,"name")?)?.chars().take(120).collect::<String>(),
        "revision":manifest["revision"].as_u64(),
        "layers":layers,"totalLayers":layers+extra_layers,
        "sets":sets.map_or(0,Map::len)+1,
        "cameras":paint["renderBookmarks"].as_array().map_or(0,Vec::len),
        "model":manifest["geometry"]["modelSha256"].as_str().unwrap_or("").chars().take(64).collect::<String>()
    }))?;
    Ok(())
}

pub(crate) fn verify_snapshot(archive: &Path, staging: &Path, doc: &Value) -> Result<()> {
    fs::create_dir(staging)?;
    let source = &doc["source"];
    let sha = source["reviewSource"].as_str().and_then(|path| source["files"].get(path));
    check_archive(archive, staging, None, |manifest, _, _, _| {
        require(
            doc["revision"] == manifest["revision"] && doc["name"] == manifest["name"]
                && sha == Some(&manifest["geometry"]["modelSha256"])
                && staging.join("registration").is_dir(),
            "归档回读不匹配，已保留原输出文件",
        )
    })
}

/// Inspect the registered model without installing it or forking a paint project.
/// The staging directory must be new and is removed by the caller.
pub fn list_archive_parts(archive: &Path, staging: &Path) -> Result<Value> {
    fs::create_dir(staging)?;
    check_archive(archive, staging, None, |_, _, _, _| Ok(()))?;
    let model = staging.join("registration/model.glb");
    require(model.is_file(), "工程包未包含可读取的登记模型")?;
    crate::part_edit::list(&model)
}

pub fn prepare(
    archive: &Path, staging: &Path, projects: &Path, input: impl Read, mut output: impl Write,
) -> Result<()> {
    #[derive(Deserialize)]
    struct Request {
        layout: Box<RawValue>,
        preferred: Vec<String>,
        #[serde(default, rename = "nativeAnimation")]
        native_animation: bool,
    }
    #[derive(Deserialize)]
    struct Manifest { geometry: ArchiveGeometry }
    #[derive(Serialize)]
    #[serde(rename_all = "camelCase")]
    struct Prepared {
        manifest: Box<RawValue>,
        source: Option<Box<RawValue>>,
        has_registration: bool,
        #[serde(skip_serializing_if = "Option::is_none")]
        checked_animation: Option<String>,
    }

    let Request { layout, preferred, native_animation } = serde_json::from_reader(input)?;
    fs::create_dir(staging)?;
    let Restored { manifest, checked_animation } = unpack_checked(archive, staging, native_animation)?;
    let Manifest { geometry } = serde_json::from_str(manifest.get())?;
    let source = find_archive_project(projects, &layout, &preferred, &geometry)?;
    let has_registration = staging.join("registration").is_dir();
    serde_json::to_writer(&mut output, &Prepared { manifest, source, has_registration, checked_animation })?;
    output.flush()?;
    Ok(())
}

pub fn install_registration(
    data: &Path, staging: &Path, input: impl Read, output: impl Write,
) -> Result<()> {
    let geometry: ArchiveGeometry = serde_json::from_reader(input)?;
    crate::install_checked_glb_registration(data, staging, |document| {
        // The description was computed from the staged files, with their final
        // paths. Match its actual digests before publishing the registration.
        let source: Source = serde_json::from_value(document["source"].clone())?;
        require(geometry.matches(&source)?, "包内登记模型与工程清单不一致")
    }, output)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SnapshotCheck {
    geometry: Value,
    scene: Option<RegisteredScene>,
    glb_source: Option<PathBuf>,
    checked_animation: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RegisteredScene {
    texture_slots: BTreeSet<String>,
    #[serde(flatten)]
    source_materials: crate::RegisteredSourceMaterials,
}

// The private staging path comes from the host. Never follow a filename
// supplied by the archive or accept a different clip after validation.
fn restore_animation(
    paint: &mut Box<RawValue>, staging: &Path, expected: &str,
) -> Result<()> {
    const CHANGED: &str = "恢复期间动画数据发生变化，请重新打开工程包";
    let path = staging.join(CHECKED_ANIMATION);
    let meta = fs::symlink_metadata(&path)?;
    require(meta.is_file() && meta.len() <= CLIP_LIMIT, CHANGED)?;
    let mut bytes = Vec::with_capacity(meta.len() as usize);
    File::open(path)?.take(CLIP_LIMIT + 1).read_to_end(&mut bytes)?;
    require(bytes.len() as u64 == meta.len() && digest_hex(Sha256::digest(&bytes)) == expected, CHANGED)?;
    let clip: &RawValue = serde_json::from_slice(&bytes)?;
    let mut fields: IndexMap<String, &RawValue> = serde_json::from_str(paint.get())?;
    require(fields.insert("animation".into(), clip).is_none(), CHANGED)?;
    *paint = to_raw_value(&fields)?;
    Ok(())
}

impl SnapshotCheck {
    pub(crate) fn attach_media(
        &self, snapshot: &mut IndexMap<String, Box<RawValue>>, staging: Option<&Path>,
    ) -> Result<()> {
        if let Some(hash) = &self.checked_animation {
            restore_animation(snapshot.get_mut("paint").ok_or(INVALID)?, staging.ok_or(INVALID)?, hash)?;
        }
        Ok(())
    }

    pub(crate) fn validate(&self, snapshot: &IndexMap<String, Box<RawValue>>) -> Result<Option<IndexMap<String, Value>>> {
        #[derive(Deserialize)]
        #[serde(rename_all = "camelCase")]
        struct Source {
            material: String,
            format: Option<String>,
            history: Option<Vec<String>>,
        }
        #[derive(Deserialize)]
        #[serde(rename_all = "camelCase")]
        struct Paint<'a> {
            #[serde(borrow)]
            texture_sets: Option<IndexMap<String, &'a RawValue>>,
            source_materials: Option<Value>,
            text_fonts: Option<IndexMap<String, Value>>,
            surface_bindings: Option<IndexMap<String, Option<Binding>>>,
        }
        #[derive(Deserialize)]
        #[serde(rename_all = "camelCase")]
        struct Binding { model_sha256: Option<String> }

        let source: Source = serde_json::from_str(snapshot.get("source").ok_or(INVALID)?.get()).map_err(|_| INVALID)?;
        let paint: Paint = serde_json::from_str(snapshot.get("paint").ok_or(INVALID)?.get()).map_err(|_| INVALID)?;
        let model = self.geometry["modelSha256"].as_str().ok_or(INVALID)?;
        let glb = source.format.as_deref() == Some("glb");
        let native_scene = if glb && (paint.texture_sets.is_some() || paint.source_materials.is_some()) {
            let folder = self.glb_source.as_deref().and_then(Path::parent).ok_or(INVALID)?;
            let (texture_slots, source_materials) = crate::model_file_binding::registered_material_slots(
                &folder.join("model.glb"), model, true,
            )?;
            Some(RegisteredScene { texture_slots, source_materials })
        } else { None };
        let scene = native_scene.as_ref().or(self.scene.as_ref());
        if paint.texture_sets.as_ref().is_some_and(|sets| sets.keys().any(|name| {
            name == &source.material || !scene.is_some_and(|scene| scene.texture_slots.contains(name))
        })) {
            return Err("纹理集与登记的材质槽不匹配".into());
        }
        if let Some(records) = paint.source_materials {
            crate::check_source_materials(&records, Some(&source.material),
                scene.map(|scene| &scene.source_materials))?;
        }

        if glb {
            let history = source.history.unwrap_or_default();
            for (key, state) in paint.surface_bindings.into_iter().flatten() {
                let sha = state.as_ref().and_then(|state| state.model_sha256.as_deref())
                    .unwrap_or(if key == "original" { model } else { &key });
                if sha != model && !history.iter().any(|saved| saved == sha) {
                    return Err("工程副本缺少投放时的历史模型".into());
                }
            }
        }
        if let Some(state) = snapshot.get("modeling") {
            // The snapshot wire uses the same JSON.stringify bytes as Wasm.
            // Archive formatting must not change the saved model fingerprint.
            let fingerprint = crate::validated_model_history_fingerprint(state.get().as_bytes())?;
            let state: Binding = serde_json::from_str(state.get()).map_err(|_| INVALID)?;
            let expected = self.geometry.get("modelFingerprint");
            if expected != Some(&fingerprint.map_or(Value::Null, Value::String))
                || glb && state.model_sha256.as_deref() != Some(model)
            {
                return Err("建模修改指纹与工程副本不一致".into());
            }
        }
        Ok(paint.text_fonts)
    }
}

pub(crate) fn copy_assets(staging: &Path, destination: &Path) -> Result<()> {
    let index = read_local_json(&staging.join("assets.json"))?;
    let mut buffer = vec![0; MIB as usize];
    for id in object(&index)?.keys() {
        require(is_digest(id), RESTORE_ASSET_HASH)?;
        let file = format!("paint-{id}.png");
        let source = File::open(staging.join(&file))?;
        create_checked(&destination.join(file), |mut output| {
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
            require(output.limit() == ASSET_LIMIT + 1 - size && digest_hex(checksum.finalize()) == *id, RESTORE_ASSET_HASH)
        })?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use zip::{write::SimpleFileOptions, ZipWriter};

    fn unpack(archive: &Path, output: &Path) -> Result<Box<RawValue>> {
        Ok(unpack_checked(archive, output, false)?.manifest)
    }

    #[test]
    fn dense_clip_roundtrip_matches_editor_and_refuses_tampered_data() {
        let stage = std::env::temp_dir().join(format!("clip-{}", uuid::Uuid::new_v4()));
        fs::create_dir(&stage).unwrap();
        let clip = json!({
            "start":1,"end":25,"fps":24,"tracks":[
                {"kind":"opacity","target":"a","keys":[{"frame":1,"values":[0.5],"interpolation":"linear"}]}
            ],
            "toon":{"enabled":true,"bands":3,"shadow":0.33,"lightAngle":15,"outline":0.3,
                "distanceFade":0.25,"face":0.8,"hair":1,"eye":1,"rim":1,"bloom":0.3,"aperture":0.1,
                "focus":1,"fringe":0.1,"head":"head","materials":{}}
        });
        let expected = json!(crate::animation::Clip::read(clip.clone()).unwrap());
        let input = |value: &Value| {
            // Keep this fixture cheap while forcing the large-payload path.
            let padded = value.to_string().replacen('{', &format!("{{{}", " ".repeat(512 * 1024)), 1);
            [r#"{"paint":{"assets":{},"animation":"#, &padded, "}}"].concat()
        };
        let original = input(&clip);
        let legacy = restore_manifest(original.as_bytes(), None, &BTreeMap::new(), None).unwrap();
        assert!(legacy.checked_animation.is_none() && legacy.manifest.get().contains("animation"));
        let restore = |s: &str| restore_manifest(s.as_bytes(), None, &BTreeMap::new(), Some(&stage)).unwrap();
        let invalid = restore(&input(&json!({"start":0})));
        assert!(invalid.checked_animation.is_none() && invalid.manifest.get().contains("animation"));
        let prepared = restore(&original);
        assert!(!prepared.manifest.get().contains("animation"));
        let hash = prepared.checked_animation.unwrap();
        let mut paint = to_raw_value(&json!({"layers":[]})).unwrap();
        restore_animation(&mut paint, &stage, &hash).unwrap();
        let view: Value = serde_json::from_str(paint.get()).unwrap();
        assert_eq!(view, json!({"layers":[],"animation":expected}));
        assert!(restore_animation(&mut paint, &stage, &hash).is_err());
        fs::write(stage.join(CHECKED_ANIMATION), b"{}").unwrap();
        let mut empty = to_raw_value(&json!({})).unwrap();
        assert!(restore_animation(&mut empty, &stage, &hash).is_err());
        assert_eq!(empty.get(), "{}");
        fs::remove_dir_all(stage).unwrap();
    }

    #[test]
    fn bundled_history_opens_without_rewriting_sources() {
        let examples = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../../examples");
        for (name, layers, cameras) in [
            ("m01/M-01.arcd", 22, 6),
            ("tide-station-r17.zip", 49, 5),
            ("tidewing-04.zip", 3, 4),
            ("mavic-4-pro.zip", 1, 2),
            ("mavic-4-pro-studio.zip", 1, 2),
        ] {
            let archive = examples.join(name);
            let before = Sha256::digest(fs::read(&archive).unwrap());
            let mut summary = Vec::new();
            inspect(&archive, &mut summary).unwrap();
            let preview: Value = serde_json::from_slice(&summary).unwrap();
            assert_eq!(preview["supported"], true, "{name}");
            assert_eq!(preview["layers"], layers, "{name}");
            assert_eq!(preview["cameras"], cameras, "{name}");
            let dst = std::env::temp_dir().join(format!("arachne-history-{}", uuid::Uuid::new_v4()));
            fs::create_dir(&dst).unwrap();
            let result = unpack(&archive, &dst);
            fs::remove_dir_all(dst).unwrap();
            let saved: Value = serde_json::from_str(result.unwrap().get()).unwrap();
            assert_eq!(saved["geometry"]["modelSha256"], preview["model"], "{name}");
            assert_eq!(saved["revision"], preview["revision"], "{name}");
            assert_eq!(Sha256::digest(fs::read(&archive).unwrap()), before, "{name}");
        }
    }

    #[test]
    fn format_and_runtime_matrix() {
        for version in [1,2] {
            let manifest=json!({"version":version});
            assert!(compatible(&manifest,&json!({})));
            let report=json!({"editable":{"environment":{"schema":1,"storage":1,"format":version,"api":crate::WORKBENCH_API}}});
            assert!(compatible(&manifest,&report));
            for key in ["format","schema","storage","api"] {
                let mut future=report.clone();
                future["editable"]["environment"][key]=json!(99);
                assert!(!compatible(&manifest,&future));
            }
        }
        assert!(!compatible(&json!({"version":3}),&json!({})));
    }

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
            let id = digest_hex(Sha256::digest(bytes));
            let file = format!("paint-{id}.png");
            let member = format!("editable/assets/{file}");
            let mut zip = ZipWriter::new(File::create(&archive).unwrap());
            zip.start_file(&member, SimpleFileOptions::default()).unwrap();
            zip.write_all(bytes).unwrap();
            zip.finish().unwrap();
            let mut input = Input::open(&archive).unwrap();
            let checked = input.transfer_png(&member, &id, io::sink());
            unpack_assets(
                &mut Input::open(&archive).unwrap(), Some(&dst),
                &json!({"assets":{(&id):{"path":format!("assets/{file}"),"sha256":id,"name":name,"purpose":purpose}}}),
                &json!({"assetCount":1}), json!({(member.clone()):id}).as_object().unwrap(),
            ).inspect_err(|error| {
                if error.to_string() == INVALID_ASSET_PNG {
                    assert_eq!(checked.as_ref().unwrap_err().to_string(), INVALID_ASSET_PNG);
                }
            })?;
            checked?;
            assert_eq!(input.transfer_png(&member, &"0".repeat(64), io::sink()).unwrap_err().to_string(), FINGERPRINT);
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
        assert_eq!(fs::read_dir(&dst).unwrap().count(), 0, "invalid PNGs must not block retry");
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
        assert!(!published.join(&file).exists());
        fs::write(dst.join(&file), &pixels).unwrap();
        copy_assets(&dst, &published).unwrap();
        assert_eq!(fs::read(published.join(&file)).unwrap(), pixels);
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
                "fileSha256":{(MANIFEST):expected.unwrap_or_else(|| digest_hex(Sha256::digest(&bytes)))}
            })).unwrap()).unwrap();
            zip.finish().unwrap();
        };
        let mut future = manifest.clone();
        future["version"] = json!(99);
        write(&future,None);
        let mut summary = Vec::new();
        inspect(&archive,&mut summary).unwrap();
        assert_eq!(serde_json::from_slice::<Value>(&summary).unwrap()["supported"],false);
        assert!(unpack(&archive,&dst).is_err());
        assert_eq!(fs::read_dir(&dst).unwrap().count(),0);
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
        assert_eq!(unpack(&archive, &dst).unwrap().get().as_bytes(), bytes);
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
