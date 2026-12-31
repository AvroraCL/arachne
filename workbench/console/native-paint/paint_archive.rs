//! Write the portable project ZIP with the frozen member fingerprints.

use crate::asset_png::ASSET_LIMIT;
use crate::{editable_manifest, texture_pack};
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};
use crate::{file_hash::digest_hex, texture_archive_plan::{archive_plan, ArchivePlan, Bake as BakeInput, StackPlan}};
use indexmap::IndexMap;
use sha2::{Digest, Sha256};
use std::collections::BTreeMap;
use std::fs::{self, File, OpenOptions};
use std::io::{BufReader, BufWriter, Cursor, Read, Seek, Write};
use std::path::{Path, PathBuf};
use zip::write::SimpleFileOptions;
use zip::{CompressionMethod, ZipWriter};

const REPORT: &str = "project-report.json";
const MIB: u64 = 1024 * 1024;
const ARCHIVE_LIMIT: u64 = crate::capacity::ARCHIVE_MIB * MIB;
const ALL_ASSETS_LIMIT: u64 = 2048 * MIB;

type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;
type Hashes = BTreeMap<String, String>;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct PackConfig {
    out: PathBuf,
    files: BTreeMap<String, PathBuf>,
    report: Value,
    #[serde(default)]
    expected: Hashes,
    #[serde(default)]
    write_report: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct TextureStack {
    bake: Option<Bake>,
    texture_output: Option<TextureOutput>,
}

#[derive(Deserialize)]
struct ProjectArchive {
    #[serde(flatten)]
    editable: editable_manifest::Config,
    textures: Option<TextureSource>,
    delivery: Option<Delivery>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Delivery {
    confirmed_at: Option<String>,
    material: String,
    model_sha256: String,
    source_glb_sha256: String,
    uv_sha256: String,
    active_channels: Vec<String>,
}

struct PreparedDelivery {
    files: BTreeMap<String, PathBuf>,
    expected: Hashes,
    report: Value,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct DeliveryRender {
    engine: String,
    revision: u64,
    model_sha256: String,
    uv_sha256: String,
    resolution: [u32; 2],
    sha256: String,
    png_sha256: String,
    exr_sha256: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct TextureSource {
    root: PathBuf,
    preview_id: String,
    preset: Option<Value>,
    bake: BakeInput,
    #[serde(default)]
    texture_set_bakes: IndexMap<String, SetBake>,
    #[serde(default)]
    unused_texture_sets: Vec<String>,
}

#[derive(Deserialize)]
struct SetBake {
    report: BakeInput,
}

#[derive(Serialize)]
pub struct ArchiveSummary {
    portable: bool,
}

#[derive(Deserialize)]
struct Bake {
    files: Hashes,
}

#[derive(Deserialize)]
struct TextureOutput {
    files: BTreeMap<String, OutputImage>,
}

#[derive(Deserialize)]
struct OutputImage {
    sha256: String,
}

fn expected_hashes(config: &PackConfig) -> Result<Hashes> {
    let mut expected = config.expected.clone();
    let secondary = config.report.get("textureSets").and_then(Value::as_object)
        .into_iter().flat_map(|sets| sets.values());
    for stack in std::iter::once(&config.report).chain(secondary) {
        let TextureStack { bake, texture_output } = TextureStack::deserialize(stack)?;
        if let Some(bake) = bake {
            expected.extend(bake.files);
        }
        if let Some(output) = texture_output {
            expected.extend(output.files.into_iter().map(|(name, item)| (name, item.sha256)));
        }
    }
    if expected.keys().any(|name| !config.files.contains_key(name)) {
        return Err("交付包缺少文件".into());
    }
    Ok(expected)
}

fn valid_member(name: &str) -> bool {
    !name.contains(['\\', '\0', ':'])
        && name.split('/').all(|part| !matches!(part, "" | "." | ".."))
}

fn write_member<W: Write + Seek>(
    archive: &mut ZipWriter<W>, name: &str, file: &mut File,
    length: u64, options: SimpleFileOptions, buf: &mut [u8],
) -> Result<String> {
    archive.start_file(name, options)?;
    let mut remaining = length;
    let mut digest = Sha256::new();
    loop {
        let count = file.read(buf)?;
        if count == 0 {
            break;
        }
        remaining = remaining.checked_sub(count as u64).ok_or("打包时交付文件大小变化")?;
        digest.update(&buf[..count]);
        archive.write_all(&buf[..count])?;
    }
    if remaining != 0 {
        return Err("打包时交付文件大小变化".into());
    }
    Ok(digest_hex(digest.finalize()))
}

fn bake_file(root: &Path, member: &str) -> Result<PathBuf> {
    if !valid_member(member) {
        return Err("交付包的文件名无效".into());
    }
    Ok(root.join(member))
}

fn prepare_stack(
    plan: StackPlan, preset: &str, root: &Path, scratch: &Path,
    files: &mut BTreeMap<String, PathBuf>,
) -> Result<Value> {
    let StackPlan { directory, prefix, bake, sources } = plan;
    if !directory.is_empty() && !valid_member(&directory) {
        return Err("交付包的文件名无效".into());
    }
    let resolution = bake.resolution;
    let mut stack = json!({ "bake":bake });
    if !directory.is_empty() {
        stack["directory"] = json!(directory);
    }
    if let Some(sources) = sources {
        let sources = sources.into_iter().map(|(channel, member)| {
            Ok((channel, bake_file(root, &member)?))
        }).collect::<Result<_>>()?;
        let packed = texture_pack::pack_preset(
            scratch.join(directory).join("packed"), resolution, sources, preset.to_owned(), prefix,
        )?;
        files.extend(packed.files);
        stack["textureOutput"] = packed.texture_output;
    }
    Ok(stack)
}

fn prepare_textures(
    root: &Path,
    plan: ArchivePlan,
    scratch: &Path,
    files: &mut BTreeMap<String, PathBuf>,
) -> Result<Map<String, Value>> {
    for (member, path) in plan.files {
        files.insert(member, bake_file(root, &path)?);
    }
    let primary = prepare_stack(plan.primary, &plan.preset, root, scratch, files)?;
    let mut report = primary.as_object().cloned().expect("material bake report is an object");
    if !plan.sets.is_empty() {
        let mut sets = Map::new();
        for (name, stack) in plan.sets {
            sets.insert(name, prepare_stack(stack, &plan.preset, root, scratch, files)?);
        }
        report.insert("textureSets".into(), Value::Object(sets));
    }
    Ok(report)
}

fn prepare_delivery(
    out: &Path,
    delivery: Delivery,
    revision: u64,
    primary: &BakeInput,
    sets: &IndexMap<String, BakeInput>,
    plan: &ArchivePlan,
) -> Result<PreparedDelivery> {
    let validation = out.join("frame/validation.json");
    let render: DeliveryRender = serde_json::from_reader(BufReader::new(File::open(&validation)?))?;
    if render.revision != revision || render.model_sha256 != delivery.source_glb_sha256
        || render.uv_sha256 != delivery.uv_sha256 {
        return Err("渲染报告与交付工程的修订、模型或原 UV 不一致".into());
    }
    let mut materials = json!({
        "format":"arachne-pbr-material","version":1,"revision":revision,
        "material":delivery.material,"model":"model.glb","uv":"TEXCOORD_0",
        "uvSha256":delivery.uv_sha256,"resolution":primary.resolution,
        "channels":primary.manifest("", Some(&delivery.active_channels)),
    });
    if !sets.is_empty() {
        let manifests: Map<_, _> = sets.iter().map(|(name, report)| {
            let prefix = &plan.sets[name].prefix;
            (name.clone(), json!({"channels":report.manifest(prefix, None)}))
        }).collect();
        materials["textureSets"] = Value::Object(manifests);
    }
    let manifest = out.join("materials.json");
    let mut stream = BufWriter::new(File::create_new(&manifest)?);
    serde_json::to_writer(&mut stream, &materials)?;
    stream.write_all(b"
")?;
    stream.flush()?;

    let mut files = BTreeMap::from([
        ("model.glb".into(), out.join("model.glb")),
        ("materials.json".into(), manifest),
        ("render.png".into(), out.join("frame/render.png")),
        ("render-report.json".into(), validation),
    ]);
    let mut expected = BTreeMap::from([
        ("model.glb".into(), delivery.model_sha256.clone()),
        ("render.png".into(), render.png_sha256.clone()),
    ]);
    let primary_render = if let Some(sha256) = render.exr_sha256 {
        files.insert("render.exr".into(), out.join("frame/render.exr"));
        expected.insert("render.exr".into(), sha256);
        "render.exr"
    } else {
        "render.png"
    };
    let mut report = json!({
        "version":1,"model":{"file":"model.glb","sha256":delivery.model_sha256,
            "sourceGlbSha256":delivery.source_glb_sha256,"uvSha256":delivery.uv_sha256},
        "material":"materials.json","render":{"file":primary_render,"preview":"render.png",
            "report":"render-report.json","engine":render.engine,"resolution":render.resolution,
            "sha256":render.sha256,"pngSha256":render.png_sha256}
    });
    if let Some(confirmed_at) = delivery.confirmed_at {
        report["confirmedAt"] = json!(confirmed_at);
    }
    Ok(PreparedDelivery { files, expected, report })
}

pub fn pack_project(file: &Path) -> Result<ArchiveSummary> {
    let ProjectArchive { editable, textures, delivery } =
        serde_json::from_reader(BufReader::new(File::open(file)?))?;
    pack_project_from(editable.out, textures, delivery, |scratch| {
        editable_manifest::prepare_file(&editable.snapshot, &editable.asset_root, scratch)
    })
}

/// Pack into a private staging folder. The caller publishes the ZIP only after
/// the same member, registration, UV and asset checks as a regular restore.
pub fn pack_checked_snapshot(doc: &Value, asset_root: &Path, staging: &Path) -> Result<PathBuf> {
    pack_verified(serde_json::to_vec(doc)?, doc, asset_root, staging)
}

/// Save an existing project without building a second tree of animation keys
/// or embedded pixels. Keep the same independent verification after packing.
pub fn pack_registered_snapshot(
    doc: Box<serde_json::value::RawValue>, id: &str, asset_root: &Path, staging: &Path,
) -> Result<(PathBuf, String, u64)> {
    let raw: Box<str> = doc.into();
    pack_registered_bytes(String::from(raw).into_bytes(), id, asset_root, staging)
}

/// The file-backed CLI already owns a validated working buffer. Check its
/// identity and JSON syntax again before compacting it in place.
pub fn pack_registered_bytes(
    mut bytes: Vec<u8>, id: &str, asset_root: &Path, staging: &Path,
) -> Result<(PathBuf, String, u64)> {
    #[derive(Deserialize)]
    struct Header {
        id: String,
        name: String,
        revision: u64,
        source: Value,
    }
    let header: Header = serde_json::from_slice(&bytes)?;
    if header.id != id {
        return Err("工程 ID 与登记目录不匹配".into());
    }
    crate::compact_json::compact_json(&mut bytes);
    let mut expected = json!({"name": header.name, "revision": header.revision});
    expected["source"] = header.source;
    let archive = pack_verified(bytes, &expected, asset_root, staging)?;
    Ok((archive, header.name, header.revision))
}

fn pack_verified(bytes: Vec<u8>, expected: &Value, asset_root: &Path, staging: &Path) -> Result<PathBuf> {
    let out = staging.join("archive");
    let archive = out.join("project.zip");
    pack_project_from(out, None, None, move |scratch| {
        editable_manifest::prepare(&bytes, asset_root, scratch)
    })?;
    crate::restore_archive::verify_snapshot(&archive, &staging.join("verify"), expected)?;
    Ok(archive)
}

fn pack_project_from(
    out: PathBuf, textures: Option<TextureSource>, delivery: Option<Delivery>,
    prepare: impl FnOnce(&Path) -> Result<editable_manifest::Prepared>,
) -> Result<ArchiveSummary> {
    let write_report = delivery.is_some();
    if write_report && textures.is_none() {
        return Err("交付包缺少已核验的纹理集".into());
    }
    let textures = textures.map(|source| {
        let sets = source.texture_set_bakes.into_iter().map(|(name, set)| (name, set.report)).collect();
        let plan = archive_plan(&source.preview_id, source.preset.as_ref(), &source.bake, &sets)?;
        if plan.primary.sources.is_some() {
            println!("ARACHNE_ARCHIVE_STAGE 生成 {} 贴图并打包", plan.label);
        }
        Ok::<_, &'static str>((source.root, source.bake, sets, plan, source.unused_texture_sets))
    }).transpose()?;
    fs::create_dir_all(&out)?;
    let scratch = out.join(".archive-assets");
    fs::create_dir(&scratch)?;
    let editable_manifest::Prepared { revision, editable, mut files, registration, mut expected } =
        prepare(&scratch)?;
    let portable = registration.is_some();
    let mut report = json!({ "format":editable_manifest::PROJECT_FORMAT, "revision":revision, "editable":editable });
    if let Some((root, bake, sets, plan, unused)) = textures {
        if !unused.is_empty() {
            report["unusedTextureSets"] = json!(unused);
            report["textureSets"] = json!({});
        }
        if let Some(delivery) = delivery {
            let prepared = prepare_delivery(&out, delivery, revision, &bake, &sets, &plan)?;
            files.extend(prepared.files);
            expected.extend(prepared.expected);
            report["delivery"] = prepared.report;
        }
        let stacks = prepare_textures(&root, plan, &scratch, &mut files)?;
        report.as_object_mut().unwrap().extend(stacks);
    }
    if let Some(registration) = registration {
        if write_report {
            report["delivery"]["registration"] = registration["files"].clone();
        } else {
            report["registration"] = registration;
        }
    }
    pack(PackConfig { out, files, report, expected, write_report })?;
    fs::remove_dir_all(scratch)?;
    Ok(ArchiveSummary { portable })
}

// DEFLATE streams are independent across ZIP entries. Keep the first large
// entry on the caller, compress later ones in bounded scratch buffers, and
// merge them in the original order using zip's own header/offset handling.
mod model;
enum Packed {
    Member(zip::ZipArchive<Cursor<Vec<u8>>>),
    Model(model::Model),
}
type Compressed = (Packed, String);
type Task<'s> = std::thread::ScopedJoinHandle<'s, std::result::Result<Compressed, String>>;
type Pending<'s> = BTreeMap<&'static str, Task<'s>>;

fn precompress<'s, 'env: 's>(
    scope: &'s std::thread::Scope<'s, 'env>, files: &BTreeMap<String, PathBuf>,
    options: SimpleFileOptions, workers: usize, mut budget: u64,
) -> Pending<'s> {
    let mut tasks = Pending::new();
    let mut first = true;
    for name in [crate::archive_panorama::MEMBER, editable_manifest::MANIFEST, model::MODEL] {
        if tasks.len() + 1 >= workers || budget < 4 * MIB {
            break;
        }
        let Some(path) = files.get(name) else { continue };
        let Ok(size) = fs::metadata(path).map(|m| m.len()) else { continue };
        if size < 4 * MIB { continue; }
        let pool = if name == model::MODEL {
            let free = crate::pixel_bands::worker_count(6).saturating_sub(tasks.len() + 1);
            model::Pool::reserve(size, budget, free)
        } else { None };
        if first && pool.is_none() {
            first = false;
            continue;
        }
        if size > budget { continue; }
        let Ok(mut file) = File::open(path) else { continue };
        // Leave room for DEFLATE overhead and the single-member ZIP records.
        // Allocation or thread creation failure falls back to direct streaming.
        let mut scratch = Vec::new();
        if scratch.try_reserve_exact((size + MIB) as usize).is_err() {
            continue;
        }
        let task = std::thread::Builder::new().spawn_scoped(scope, move || {
            if let Some(pool) = pool {
                let (model, hash) = pool.compress(file, size, scratch).map_err(|e| e.to_string())?;
                return Ok((Packed::Model(model), hash));
            }
            let mut archive = ZipWriter::new(Cursor::new(scratch));
            let mut buf = vec![0; MIB as usize];
            let hash = write_member(&mut archive, name, &mut file, size, options, &mut buf)
                .map_err(|e| e.to_string())?;
            let member = archive.finish_into_readable().map_err(|e| e.to_string())?;
            Ok((Packed::Member(member), hash))
        });
        if let Ok(task) = task {
            budget -= size;
            tasks.insert(name, task);
        }
    }
    tasks
}

fn pack(mut config: PackConfig) -> Result<()> {
    let expected = expected_hashes(&config)?;
    let output = config.out.join("project.zip");
    let file = OpenOptions::new().write(true).create_new(true).open(&output)?;
    let mut archive = ZipWriter::new(BufWriter::new(file));
    let deflate = SimpleFileOptions::default().compression_method(CompressionMethod::Deflated)
        .compression_level(Some(3));
    let stored = SimpleFileOptions::default().compression_method(CompressionMethod::Stored);
    let hashes = std::thread::scope(|scope| {
        let workers = crate::pixel_bands::worker_count(3);
        let budget = (crate::capacity::memory_mib() / 64).min(128) as u64 * MIB;
        let tasks = precompress(scope, &config.files, deflate, workers, budget);
        write_files(&mut archive, &config.files, &expected, tasks, deflate, stored)
    })?;
    config.report["fileSha256"] = serde_json::to_value(hashes)?;
    let report = serde_json::to_vec_pretty(&config.report)?;
    archive.start_file(REPORT, deflate)?;
    archive.write_all(&report)?;
    archive.finish()?.flush()?;
    if fs::metadata(output)?.len() > ARCHIVE_LIMIT {
        return Err("涂装 ZIP 超过 3 GiB，无法恢复".into());
    }
    if config.write_report {
        fs::write(config.out.join(REPORT), report)?;
    }
    Ok(())
}

fn write_files(
    archive: &mut ZipWriter<BufWriter<File>>, files: &BTreeMap<String, PathBuf>,
    expected: &Hashes, mut tasks: Pending<'_>, deflate: SimpleFileOptions, stored: SimpleFileOptions,
) -> Result<Hashes> {
    let (mut asset_bytes, mut history_bytes, mut media_bytes) = (0, 0, 0);
    let mut hashes = Hashes::new();
    let mut buf = vec![0; MIB as usize];
    for (name, source) in files {
        if !valid_member(name) || name == REPORT {
            return Err("交付包的文件名无效".into());
        }
        if let Some(task) = tasks.remove(name.as_str()) {
            let (member, hash) = task.join().map_err(|_| "工程压缩任务中断")??;
            if expected.get(name).is_some_and(|digest| digest != &hash) {
                return Err("打包时交付文件指纹变化".into());
            }
            match member {
                Packed::Member(zip) => archive.merge_archive(zip)?,
                Packed::Model(model) => model.append(archive)?,
            }
            hashes.insert(name.clone(), hash);
            continue;
        }
        let mut file = File::open(source).map_err(|error| {
            if error.kind() == std::io::ErrorKind::NotFound {
                std::io::Error::new(error.kind(), format!("工程缺少打包文件：{name}"))
            } else {
                error
            }
        })?;
        let length = file.metadata()?.len();
        if name.starts_with("registration/history/") {
            history_bytes += length;
            if history_bytes > ARCHIVE_LIMIT {
                return Err("工程副本的历史投影登记文件超过 3 GiB".into());
            }
        }
        let media = name.strip_prefix("editable/composition/");
        if media.is_some() {
            media_bytes += length;
            if !(1..=96 * MIB).contains(&length) || media_bytes > ALL_ASSETS_LIMIT {
                return Err("动画合成素材过大".into());
            }
        }
        let asset = name.starts_with("editable/assets/");
        if asset {
            if !(1..=ASSET_LIMIT).contains(&length) {
                return Err("工程副本包含超出 8K PNG 容量的素材".into());
            }
            asset_bytes += length;
            if asset_bytes > ALL_ASSETS_LIMIT {
                return Err("工程副本的可编辑素材总计不能超过 2 GiB".into());
            }
        }
        let digest = write_member(archive, name, &mut file, length, if asset || media.is_some() { stored } else { deflate }, &mut buf)?;
        if media.is_some_and(|id| id != digest) || expected.get(name).is_some_and(|hash| hash != &digest) {
            return Err("打包时交付文件指纹变化".into());
        }
        if asset && *name != format!("editable/assets/paint-{digest}.png") {
            return Err("打包时涂装素材指纹变化".into());
        }
        hashes.insert(name.clone(), digest);
    }
    Ok(hashes)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use zip::ZipArchive;

    #[test]
    fn parallel_members_keep_stream_order_digests_and_sizes() {
        let root = std::env::temp_dir().join(format!("arachne-pack-{}", uuid::Uuid::new_v4()));
        fs::create_dir(&root).unwrap();
        let a = root.join("a");
        let b = root.join("b");
        fs::write(&a, vec![35u8; 4 * MIB as usize]).unwrap();
        fs::write(&b, vec![101u8; 4 * MIB as usize]).unwrap();
        let files = BTreeMap::from([
            (editable_manifest::MANIFEST.to_owned(), a),
            ("registration/model.glb".to_owned(), b),
        ]);
        let encode = |budget: u64, expected: &Hashes| -> Result<_> {
            let target = root.join(format!("{budget}.zip"));
            let mut zip = ZipWriter::new(BufWriter::new(File::create(&target)?));
            let deflate = SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);
            let hashes = std::thread::scope(|scope| {
                let tasks = precompress(scope, &files, deflate, 2, budget);
                assert_eq!(tasks.len(), usize::from(budget >= 4 * MIB));
                write_files(&mut zip, &files, expected, tasks, deflate, SimpleFileOptions::default())
            })?;
            zip.finish()?.flush()?;
            Ok((hashes, fs::read(target)?))
        };
        let serial = encode(0, &Hashes::new()).unwrap();
        let parallel = encode(4 * MIB, &serial.0).unwrap();
        assert_eq!(parallel.0, serial.0);
        assert!(parallel.1 == serial.1);
        let bad = BTreeMap::from([("registration/model.glb".to_owned(), "0".repeat(64))]);
        assert!(encode(4 * MIB, &bad).unwrap_err().to_string().contains("指纹变化"));
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn registered_snapshot_checks_identity_before_resolving_assets() {
        let raw = serde_json::value::RawValue::from_string(
            r#"{ "id": "other", "revision": 4, "name": "project", "source": {} }"#.into(),
        ).unwrap();
        let path = Path::new("");
        assert_eq!(
            pack_registered_snapshot(raw, "expected", path, path).unwrap_err().to_string(),
            "工程 ID 与登记目录不匹配",
        );
    }

    #[test]
    fn pack_records_frozen_digests_and_rejects_changed_members() {
        let folder = std::env::temp_dir().join(format!("arachne-zip-{}", std::process::id()));
        fs::create_dir(&folder).unwrap();
        let source = folder.join("图层.png");
        fs::write(&source, b"abc").unwrap();
        let digest = "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad";
        let asset = format!("editable/assets/paint-{digest}.png");
        let texture = "texture-sets/01-外壳/textures/f_16xl_normal.png";
        let config = |out, expected| PackConfig {
            out,
            files: BTreeMap::from([(asset.clone(), source.clone()), (texture.into(), source.clone())]),
            report: json!({"textureSets":{"外壳":{"bake":{"files":{(texture):expected}}}}}),
            expected: Hashes::new(),
            write_report: true,
        };
        pack(config(folder.clone(), digest)).unwrap();
        let mut zip = ZipArchive::new(File::open(folder.join("project.zip")).unwrap()).unwrap();
        let report: Value = serde_json::from_reader(zip.by_name(REPORT).unwrap()).unwrap();
        assert_eq!(report["fileSha256"][&asset], digest);
        assert_eq!(report["fileSha256"][texture], digest);
        assert_eq!(zip.by_name(&asset).unwrap().compression(), CompressionMethod::Stored);
        assert_eq!(zip.by_name(texture).unwrap().compression(), CompressionMethod::Deflated);
        assert_eq!(report, serde_json::from_slice::<Value>(&fs::read(folder.join(REPORT)).unwrap()).unwrap());
        drop(zip);
        let other = folder.join("changed");
        fs::create_dir(&other).unwrap();
        assert_eq!(pack(config(other, "outdated")).unwrap_err().to_string(), "打包时交付文件指纹变化");
        let missing = folder.join("missing");
        fs::create_dir(&missing).unwrap();
        fs::remove_file(&source).unwrap();
        let error = pack(config(missing, digest)).unwrap_err();
        assert_eq!(error.downcast_ref::<std::io::Error>().unwrap().kind(), std::io::ErrorKind::NotFound);
        assert_eq!(error.to_string(), format!("工程缺少打包文件：{asset}"));
        fs::remove_dir_all(folder).unwrap();
    }
}
