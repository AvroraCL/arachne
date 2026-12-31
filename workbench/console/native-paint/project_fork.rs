//! Materialize a new project snapshot and copy its verified local assets.

use crate::file_checks::{copy_files, CopyFile, Reason};
use indexmap::IndexMap;
use serde::{Deserialize, Serialize};
use serde_json::{value::RawValue, Value};
use std::fs;
use std::io::{self, Read, Write};
use std::path::{Path, PathBuf};
use uuid::Uuid;

type Fields = IndexMap<String, Box<RawValue>>;
type Result<T> = std::result::Result<T, CopyError>;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Request {
    source_assets: PathBuf,
    snapshot: Fields,
    name: Box<RawValue>,
    updated: String,
    copy_paint_assets: bool,
    paint_assets_source: Option<PathBuf>,
    restored_paint_source: Option<PathBuf>,
    restore_check: Option<crate::restore_archive::SnapshotCheck>,
    draft: bool,
}

#[derive(Serialize)]
struct CopyError {
    error: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    status: Option<u16>,
}

impl From<&str> for CopyError {
    fn from(error: &str) -> Self {
        Self {
            error: error.into(),
            status: None,
        }
    }
}

impl From<io::Error> for CopyError {
    fn from(error: io::Error) -> Self {
        Self {
            error: error.to_string(),
            status: None,
        }
    }
}

#[derive(Deserialize)]
struct BaseAsset {
    file: PathBuf,
    sha256: String,
}

#[derive(Deserialize)]
struct PaintAsset {
    file: String,
    name: Option<Box<RawValue>>,
}

#[derive(Default, Deserialize)]
#[serde(rename_all = "camelCase")]
struct PaintAssets {
    assets: IndexMap<String, PaintAsset>,
    text_fonts: Option<IndexMap<String, Value>>,
}

#[derive(Serialize)]
struct Fork {
    stage: Option<String>,
    document: Fields,
}

fn valid_digest(value: &str) -> bool {
    value.len() == 64
        && value
            .bytes()
            .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
}

fn materialize_assets(request: &Request, destination: &Path) -> Result<()> {
    let base: IndexMap<String, BaseAsset> = request
        .snapshot
        .get("assets")
        .ok_or("基线素材登记无效")
        .and_then(|raw| serde_json::from_str(raw.get()).map_err(|_| "基线素材登记无效"))?;
    let base = base
        .into_values()
        .map(|asset| {
            let file = asset
                .file
                .file_name()
                .and_then(|name| name.to_str())
                .ok_or("基线素材登记无效")?
                .to_owned();
            Ok(CopyFile {
                file,
                sha256: asset.sha256,
                sidecar: true,
            })
        })
        .collect::<Result<Vec<_>>>()?;
    if let Some(failure) = copy_files(&request.source_assets, destination, &base) {
        let file = &base[failure.index].file;
        return Err(match failure.reason {
            Reason::Missing => format!("缺少工程素材：{file}"),
            Reason::Changed => "基线素材不完整或已改变".into(),
            Reason::Unreadable => format!("无法复制工程素材：{file}"),
        }
        .as_str()
        .into());
    }
    if !request.copy_paint_assets && request.paint_assets_source.is_none() {
        return Ok(());
    }
    let paint: PaintAssets = request
        .snapshot
        .get("paint")
        .ok_or("涂装素材登记无效")
        .and_then(|raw| serde_json::from_str(raw.get()).map_err(|_| "涂装素材登记无效"))?;
    let mut files = Vec::new();
    let mut messages = Vec::new();
    for (id, entry) in paint.text_fonts.into_iter().flatten() {
        if !arachne_project_transaction::valid_font_entry(&id, &entry) {
            return Err("工程字体登记无效".into());
        }
        let family = entry["family"].as_str().unwrap();
        let style = entry["style"].as_str().unwrap();
        let message = format!("缺少字体或文件已变化：{family} · {style}。请重新添加原字体文件");
        let file = entry["file"].as_str().unwrap().into();
        files.push(CopyFile {
            file,
            sha256: id,
            sidecar: false,
        });
        messages.push((message.clone(), message, Some(422)));
    }
    for (id, entry) in paint.assets {
        if !valid_digest(&id) || entry.file != format!("paint-{id}.png") {
            return Err("涂装素材登记无效".into());
        }
        let name = entry
            .name
            .and_then(|raw| serde_json::from_str::<String>(raw.get()).ok())
            .unwrap_or_else(|| entry.file.clone());
        files.push(CopyFile {
            file: entry.file,
            sha256: id,
            sidecar: false,
        });
        messages.push((
            format!("缺少涂装素材：{name}"),
            "复制时素材指纹变化：".to_owned() + &name,
            None,
        ));
    }
    let paint_assets_source = request
        .paint_assets_source
        .as_deref()
        .unwrap_or(&request.source_assets);
    if let Some(failure) = copy_files(paint_assets_source, destination, &files) {
        let (missing, changed, status) = &messages[failure.index];
        return Err(match failure.reason {
            Reason::Missing => CopyError {
                error: missing.clone(),
                status: *status,
            },
            Reason::Changed => CopyError {
                error: changed.clone(),
                status: *status,
            },
            Reason::Unreadable => format!("无法复制工程素材：{}", files[failure.index].file)
                .as_str()
                .into(),
        });
    }
    Ok(())
}

struct Stage {
    directory: Option<PathBuf>,
    name: String,
}

impl Stage {
    fn create(projects: &Path) -> io::Result<Self> {
        let directory = fs::DirBuilder::new();
        #[cfg(unix)]
        let directory = {
            use std::os::unix::fs::DirBuilderExt;
            let mut directory = directory;
            directory.mode(0o700);
            directory
        };
        loop {
            let suffix = Uuid::new_v4().simple().to_string();
            let name = format!(".new-project-{}", &suffix[..6]);
            let path = projects.join(&name);
            match directory.create(&path) {
                Ok(()) => {
                    return Ok(Self {
                        directory: Some(path),
                        name,
                    })
                }
                Err(error) if error.kind() == io::ErrorKind::AlreadyExists => continue,
                Err(error) => return Err(error),
            }
        }
    }
}

impl Drop for Stage {
    fn drop(&mut self) {
        if let Some(path) = &self.directory {
            let _ = fs::remove_dir_all(path);
        }
    }
}

/// Archives can carry only the font registration and raster fallback. Reconnect
/// an identical imported file from this workspace without embedding a user's
/// fonts in a shared ZIP, matching by family name, or modifying older projects.
fn recover_archived_fonts(projects: &Path, destination: &Path, mut missing: IndexMap<String, Value>) -> Result<()> {
    for (id, entry) in &missing {
        if !arachne_project_transaction::valid_font_entry(id, entry) {
            return Err("工程字体登记无效".into());
        }
    }
    if missing.is_empty() {
        return Ok(());
    }
    for dir in fs::read_dir(projects)?.flatten() {
        if !dir.file_type().is_ok_and(|ty| ty.is_dir())
            || !dir.file_name().to_str().is_some_and(|id| Uuid::try_parse(id).is_ok())
        {
            continue;
        }
        let root = dir.path().join("assets");
        if !root.symlink_metadata().is_ok_and(|m| m.is_dir()) {
            continue;
        }
        let Ok(files) = fs::read_dir(root) else { continue };
        for file in files.flatten() {
            let name = file.file_name();
            let Some(id) = name.to_str().and_then(|s| s.strip_prefix("font-"))
                .and_then(|s| s.strip_suffix(".ttf").or_else(|| s.strip_suffix(".otf")))
            else { continue };
            let Some(entry) = missing.get(id) else { continue };
            if !file.metadata().is_ok_and(|m| m.is_file()
                && m.len() <= arachne_project_transaction::FONT_UPLOAD_LIMIT)
            {
                continue;
            }
            let output = destination.join(entry["file"].as_str().unwrap());
            if crate::file_hash::copy_verified_file(&file.path(), &output, id)? {
                missing.shift_remove(id);
                if missing.is_empty() {
                    return Ok(());
                }
            } else {
                // A stale file must not hide a healthy copy in a different project.
                fs::remove_file(output)?;
            }
        }
    }
    Ok(())
}

fn execute(projects: &Path, mut request: Request) -> Result<Fork> {
    if let Some(check) = &request.restore_check {
        check.attach_media(&mut request.snapshot, request.restored_paint_source.as_deref())
            .map_err(|error| CopyError { error: error.to_string(), status: None })?;
    }
    arachne_project_transaction::validate_project(|key| request.snapshot.get(key).map(Box::as_ref))
        .map_err(|error| CopyError { error, status: None })?;
    let fonts = match &request.restore_check {
        None => None,
        Some(check) => check.validate(&request.snapshot).map_err(|error| CopyError {
            error: error.to_string(), status: None,
        })?,
    };
    let id = Uuid::new_v4().to_string();
    let mut stage = Stage::create(projects)?;
    let assets = stage.directory.as_ref().unwrap().join("assets");
    fs::create_dir(&assets)?;
    materialize_assets(&request, &assets)?;
    let audio = crate::archive_sound::from_paint(request.snapshot.get("paint").map(Box::as_ref))?;
    if !audio.is_empty() {
        // A new model import can stage its first track before the project exists.
        let source = request.restored_paint_source.as_ref()
            .or(request.paint_assets_source.as_ref()).unwrap_or(&request.source_assets);
        let files = audio.into_iter().map(|id| CopyFile {
            file: crate::archive_sound::file(id).into(), sha256: id.to_owned(), sidecar: false,
        }).collect::<Vec<_>>();
        if copy_files(source, &assets, &files).is_some() {
            return Err("工程音频缺失或已改变".into());
        }
    }
    if let Some(fonts) = fonts {
        recover_archived_fonts(projects, &assets, fonts)?;
    }
    if let Some(raw) = request.snapshot.get("composition") {
        let value: Value = serde_json::from_str(raw.get()).map_err(|_| "动画合成无效")?;
        let media = crate::editable_manifest::composition_hashes(&value)?.into_iter()
            .map(|sha| CopyFile {
                file: format!("composition-{sha}").into(), sha256: sha.to_owned(), sidecar: false,
            }).collect::<Vec<_>>();
        let source = request.restored_paint_source.as_ref().unwrap_or(&request.source_assets);
        if copy_files(source, &assets, &media).is_some() {
            return Err("动画合成素材缺失或已改变".into());
        }
    }
    if let Some(source) = &request.restored_paint_source {
        crate::restore_archive::copy_assets(source, &assets).map_err(|error| {
            if error.to_string() == crate::restore_archive::RESTORE_ASSET_HASH {
                CopyError::from(crate::restore_archive::RESTORE_ASSET_HASH)
            } else {
                CopyError::from("无法恢复涂装素材")
            }
        })?;
    }
    let document = &mut request.snapshot;
    document.shift_remove("strokeSaveReceipts");
    document.shift_remove("nameRevision");
    document.insert("id".into(), serde_json::value::to_raw_value(&id).unwrap());
    document.insert("name".into(), request.name);
    document.insert(
        "revision".into(),
        serde_json::value::to_raw_value(&0).unwrap(),
    );
    document.insert(
        "updated".into(),
        serde_json::value::to_raw_value(&request.updated).unwrap(),
    );
    if !request.draft {
        let mut bytes = serde_json::to_vec_pretty(document).map_err(io::Error::other)?;
        bytes.push(b'\n');
        arachne_project_transaction::publish_project(projects, &stage.name, &bytes)?;
        // Offline opening only needs the receipt. Always validate and publish
        // the full project first, and keep drafts complete for prepareAssets.
        if request.restore_check.is_some_and(|check| check.receipt_only) {
            document.retain(|key, _| matches!(key.as_str(), "id" | "name" | "revision" | "updated"));
        }
    }
    stage.directory = None;
    Ok(Fork {
        stage: request.draft.then(|| stage.name.clone()),
        document: request.snapshot,
    })
}

pub fn run(projects: &Path, input: impl Read, output: impl Write) -> io::Result<()> {
    let request = serde_json::from_reader(input).map_err(|_| CopyError::from("工程副本请求无效"));
    match request.and_then(|request| execute(projects, request)) {
        Ok(fork) => serde_json::to_writer(output, &fork)?,
        Err(error) => serde_json::to_writer(output, &error)?,
    }
    Ok(())
}
