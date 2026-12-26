//! Persist personal library entries and stream content-addressed images and fonts.
use crate::file_checks::{verify_reader, Check};
use crate::file_hash::digest_hex;
use arachne_project_transaction::{valid_font_entry, FONT_UPLOAD_LIMIT};
use indexmap::IndexMap;
use serde::{Deserialize, Serialize};
use serde_json::value::RawValue;
use sha2::{Digest, Sha256};
use std::fs::{self, File, OpenOptions};
use std::io::{self, Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{SystemTime, UNIX_EPOCH};

type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;
pub(crate) type Fields = IndexMap<String, Box<RawValue>>;
const MAX_PNG: u64 = 64 * 1024 * 1024;
const ASSET_RECORD: &str = "图片素材记录无效";
const ASSET_CHANGED: &str = "图片素材指纹或尺寸已改变";
const DEST_CHANGED: &str = "资源文件指纹变化";
const PRESET_CHANGED: &str = "智能材质的图层数据指纹变化";

#[derive(Deserialize)]
struct CopyRequest {
    source: PathBuf,
    destination: PathBuf,
    // Linked projects can already own a verified copy under an older revision.
    reuse: Option<PathBuf>,
    assets: Vec<Asset>,
    #[serde(default)]
    fonts: Vec<FontCopy>,
}

#[derive(Deserialize)]
pub(crate) struct FontCopy {
    id: String,
    source: serde_json::Value,
    destination: Option<serde_json::Value>,
}

impl FontCopy {
    fn filename<'a>(&self, entry: &'a serde_json::Value) -> Result<&'a str> {
        if !valid_font_entry(&self.id, entry) {
            return Err("工程字体登记无效".into());
        }
        Ok(entry["file"].as_str().expect("validated font filename"))
    }
}

#[derive(Debug, Clone, Copy, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) enum Kind {
    Materials,
    Brushes,
    Images,
    SmartMaterials,
    SmartMasks,
}

pub(crate) fn raw(value: &impl Serialize) -> Box<RawValue> {
    serde_json::value::to_raw_value(value).expect("personal library values are serializable")
}

#[derive(Deserialize)]
pub(crate) struct Asset {
    id: String,
    sha256: String,
    file: String,
    width: u32,
    height: u32,
}

impl Asset {
    pub(crate) fn from_record(id: &str, record: &RawValue) -> Result<Self> {
        let asset: Self = serde_json::from_str(record.get()).map_err(|_| ASSET_RECORD)?;
        if asset.id != id {
            return Err(ASSET_RECORD.into());
        }
        Ok(asset)
    }

    fn check(&self, directory: &Path) -> Result<Check> {
        if self.id.len() != 64
            || !self
                .id
                .bytes()
                .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
            || self.sha256 != self.id
            || self.file != format!("paint-{}.png", self.id)
        {
            return Err(ASSET_RECORD.into());
        }
        Ok(Check {
            file: directory.join(&self.file),
            sha256: self.sha256.clone(),
            png_size: Some([self.width, self.height]),
        })
    }
}

#[derive(Deserialize)]
pub(crate) struct TextFile {
    pub(crate) path: PathBuf,
    pub(crate) text: String,
}

struct StagedFile {
    path: PathBuf,
    destination: PathBuf,
}

impl StagedFile {
    fn create(destination: PathBuf) -> io::Result<(Self, File)> {
        static NEXT: AtomicU64 = AtomicU64::new(0);
        let directory = destination
            .ancestors()
            .skip(1)
            .find(|parent| parent.is_dir())
            .ok_or_else(|| io::Error::new(io::ErrorKind::NotFound, "缺少资源目录"))?;
        let serial = NEXT.fetch_add(1, Ordering::Relaxed);
        let time = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_nanos();
        let path = directory.join(format!(
            ".arachne-library-{}-{time}-{serial}.tmp",
            std::process::id()
        ));
        let file = OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&path)?;
        Ok((Self { path, destination }, file))
    }

    fn publish(self) -> io::Result<()> {
        fs::create_dir_all(self.destination.parent().unwrap())?;
        fs::rename(&self.path, &self.destination)
    }
}

impl Drop for StagedFile {
    fn drop(&mut self) {
        let _ = fs::remove_file(&self.path);
    }
}

struct CopyReader<'a> {
    source: std::io::Take<File>,
    destination: Option<&'a mut File>,
    write_error: Option<io::Error>,
}

impl Read for CopyReader<'_> {
    fn read(&mut self, buffer: &mut [u8]) -> io::Result<usize> {
        let count = self.source.read(buffer)?;
        if let Some(destination) = &mut self.destination {
            if let Err(error) = destination.write_all(&buffer[..count]) {
                let kind = error.kind();
                self.write_error = Some(error);
                return Err(kind.into());
            }
        }
        Ok(count)
    }
}

fn verify_resource(check: &Check, destination: Option<&mut File>, buffer: &mut [u8]) -> Result<()> {
    let (limit, changed) = if check.png_size.is_some() {
        (MAX_PNG, ASSET_CHANGED)
    } else {
        (FONT_UPLOAD_LIMIT, "字体文件指纹已改变")
    };
    let file = File::open(&check.file)?;
    if file.metadata()?.len() > limit {
        return Err(changed.into());
    }
    let mut copy = CopyReader {
        source: file.take(limit + 1),
        destination,
        write_error: None,
    };
    let verified = verify_reader(&mut copy, check, buffer);
    if let Some(error) = copy.write_error {
        return Err(error.into());
    }
    verified.map_err(|_| changed)?;
    if copy.source.limit() == 0 {
        return Err(changed.into());
    }
    Ok(())
}

fn stage_text(text: TextFile) -> Result<StagedFile> {
    let (stage, mut file) = StagedFile::create(text.path)?;
    file.write_all(text.text.as_bytes())?;
    file.sync_all()?;
    Ok(stage)
}

pub(crate) fn copy_resources(
    source: &Path,
    destination: &Path,
    assets: &[Asset],
    fonts: &[FontCopy],
    preset: Option<TextFile>,
    reuse: Option<&Path>,
) -> Result<Option<String>> {
    let mut staged = Vec::new();
    let mut buffer = vec![0; 512 * 1024];
    let mut copy = |check: Check, target: PathBuf| -> Result<()> {
        if let Some(dir) = reuse {
            let local = Check {
                file: dir.join(target.file_name().ok_or(ASSET_RECORD)?),
                sha256: check.sha256.clone(),
                png_size: check.png_size,
            };
            if local.file.symlink_metadata().is_ok_and(|m| m.is_file())
                && verify_resource(&local, None, &mut buffer).is_ok()
            {
                return Ok(());
            }
        }
        if target.try_exists()? {
            verify_resource(&check, None, &mut buffer)?;
            let target = Check {
                file: target,
                ..check
            };
            verify_resource(&target, None, &mut buffer).map_err(|_| DEST_CHANGED)?;
        } else {
            let (stage, mut file) = StagedFile::create(target)?;
            verify_resource(&check, Some(&mut file), &mut buffer)?;
            file.sync_all()?;
            staged.push(stage);
        }
        Ok(())
    };
    for asset in assets {
        copy(asset.check(source)?, destination.join(&asset.file))?;
    }
    for font in fonts {
        let check = Check {
            file: source.join(font.filename(&font.source)?),
            sha256: font.id.clone(),
            png_size: None,
        };
        // The same font may have been registered under a different extension.
        let entry = font.destination.as_ref().unwrap_or(&font.source);
        copy(check, destination.join(font.filename(entry)?))?;
    }
    let digest = if let Some(preset) = preset {
        let digest = digest_hex(Sha256::digest(preset.text.as_bytes()));
        if preset.path.try_exists()? {
            let file = File::open(&preset.path)?;
            let check = Check {
                file: preset.path,
                sha256: digest.clone(),
                png_size: None,
            };
            verify_reader(file, &check, &mut buffer).map_err(|_| DEST_CHANGED)?;
        } else {
            staged.push(stage_text(preset)?);
        }
        Some(digest)
    } else {
        None
    };
    // Validation completes before any resource becomes visible to the store.
    for file in staged {
        file.publish()?;
    }
    Ok(digest)
}

pub(crate) fn checked_asset_path(directory: &Path, asset: &Asset) -> Result<PathBuf> {
    let check = asset.check(directory)?;
    verify_resource(&check, None, &mut [0; 64 * 1024])?;
    Ok(check.file)
}

pub(crate) fn write_index(path: PathBuf, text: String) -> Result<()> {
    stage_text(TextFile { path, text })?.publish()?;
    Ok(())
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct StoredEntry {
    kind: Kind,
    name: Box<RawValue>,
    graph: Option<Box<RawValue>>,
    assets: Fields,
    image: Option<String>,
    preset_sha256: Option<String>,
}

#[derive(Deserialize)]
struct AssetIdentity {
    sha256: Option<String>,
    file: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Import {
    kind: Kind,
    name: Box<RawValue>,
    #[serde(skip_serializing_if = "Option::is_none")]
    graph: Option<Box<RawValue>>,
    resource_id: String,
    copies: Vec<Box<RawValue>>,
    assets: Fields,
    #[serde(skip_serializing_if = "Option::is_none")]
    preset: Option<Box<RawValue>>,
}

pub(crate) fn prepare_import(
    entry: &RawValue,
    mut existing: Fields,
    placement: bool,
    placement_is_object: bool,
    copy_id: String,
    preset_path: PathBuf,
) -> Result<Import> {
    let entry: StoredEntry = serde_json::from_str(entry.get())?;
    if placement
        && (!placement_is_object || !matches!(entry.kind, Kind::Materials | Kind::SmartMaterials))
    {
        return Err("材质的放置位置无效".into());
    }
    if entry.kind == Kind::Images {
        let id = entry.image.as_ref().ok_or(ASSET_RECORD)?;
        if entry.assets.len() != 1 || !entry.assets.contains_key(id) {
            return Err(ASSET_RECORD.into());
        }
    }
    let mut copies = Vec::with_capacity(entry.assets.len());
    for (id, content) in entry.assets {
        let asset = Asset::from_record(&id, &content)?;
        if let Some(installed) = existing.get(&asset.id) {
            let installed: AssetIdentity = serde_json::from_str(installed.get())?;
            if installed.sha256.as_deref() != Some(asset.sha256.as_str())
                || installed.file.as_deref() != Some(asset.file.as_str())
            {
                return Err("项目素材编号冲突".into());
            }
        }
        let copy = if entry.kind == Kind::Images {
            let mut fields: Fields = serde_json::from_str(content.get())?;
            fields.insert("name".into(), entry.name.clone());
            raw(&fields)
        } else {
            content
        };
        existing.entry(asset.id).or_insert_with(|| copy.clone());
        copies.push(copy);
    }
    let preset = if matches!(entry.kind,Kind::SmartMaterials|Kind::SmartMasks) {
        let expected = entry.preset_sha256.ok_or(PRESET_CHANGED)?;
        let bytes = fs::read(preset_path)?;
        if digest_hex(Sha256::digest(&bytes)) != expected {
            return Err(PRESET_CHANGED.into());
        }
        Some(serde_json::from_slice(&bytes)?)
    } else {
        None
    };
    let resource_id = if entry.kind == Kind::Images {
        entry.image.ok_or(ASSET_RECORD)?
    } else {
        copy_id
    };
    Ok(Import {
        kind: entry.kind,
        name: entry.name,
        graph: entry.graph,
        resource_id,
        copies,
        assets: existing,
        preset,
    })
}

pub fn run(input: impl Read, output: impl Write) -> Result<()> {
    let CopyRequest {
        source,
        destination,
        reuse,
        assets,
        fonts,
    } = serde_json::from_reader(input)?;
    serde_json::to_writer(
        output,
        &copy_resources(&source, &destination, &assets, &fonts, None, reuse.as_deref())?,
    )?;
    Ok(())
}
