//! Persist personal library entries and stream content-addressed PNGs.
use crate::file_checks::{verify_reader, Check};
use arachne_paint::file_hash::digest_hex;
use serde::Deserialize;
use sha2::{Digest, Sha256};
use std::fs::{self, File, OpenOptions};
use std::io::{self, Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{SystemTime, UNIX_EPOCH};

type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;
const MAX_PNG: u64 = 64 * 1024 * 1024;
const ASSET_RECORD: &str = "图片素材记录无效";
const ASSET_CHANGED: &str = "图片素材指纹或尺寸已改变";
const DEST_CHANGED: &str = "资源文件指纹变化";
const PRESET_CHANGED: &str = "智能材质的图层数据指纹变化";

#[derive(Deserialize)]
#[serde(
    tag = "operation",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
enum Request {
    Verify {
        directory: PathBuf,
        asset: Asset,
    },
    Copy {
        source: PathBuf,
        destination: PathBuf,
        assets: Vec<Asset>,
        preset: Option<TextFile>,
    },
    ReadPreset {
        path: PathBuf,
        sha256: String,
    },
    WriteIndex {
        index: TextFile,
    },
}

#[derive(Deserialize)]
struct Asset {
    id: String,
    sha256: String,
    file: String,
    width: u32,
    height: u32,
}

impl Asset {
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
struct TextFile {
    path: PathBuf,
    text: String,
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

fn verify_png(check: &Check, destination: Option<&mut File>, buffer: &mut [u8]) -> Result<()> {
    let file = File::open(&check.file)?;
    if file.metadata()?.len() > MAX_PNG {
        return Err(ASSET_CHANGED.into());
    }
    let mut copy = CopyReader {
        source: file.take(MAX_PNG + 1),
        destination,
        write_error: None,
    };
    let verified = verify_reader(&mut copy, check, buffer);
    if let Some(error) = copy.write_error {
        return Err(error.into());
    }
    verified.map_err(|_| ASSET_CHANGED)?;
    if copy.source.limit() == 0 {
        return Err(ASSET_CHANGED.into());
    }
    Ok(())
}

fn stage_text(text: TextFile) -> Result<StagedFile> {
    let (stage, mut file) = StagedFile::create(text.path)?;
    file.write_all(text.text.as_bytes())?;
    file.sync_all()?;
    Ok(stage)
}

fn copy_resources(
    source: &Path,
    destination: &Path,
    assets: &[Asset],
    preset: Option<TextFile>,
) -> Result<Option<String>> {
    let mut staged = Vec::new();
    let mut buffer = vec![0; 512 * 1024];
    for asset in assets {
        let check = asset.check(source)?;
        let target = destination.join(&asset.file);
        if target.try_exists()? {
            verify_png(&check, None, &mut buffer)?;
            let target = Check {
                file: target,
                ..check
            };
            verify_png(&target, None, &mut buffer).map_err(|_| DEST_CHANGED)?;
        } else {
            let (stage, mut file) = StagedFile::create(target)?;
            verify_png(&check, Some(&mut file), &mut buffer)?;
            file.sync_all()?;
            staged.push(stage);
        }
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

pub(crate) fn run(input: impl Read, mut output: impl Write) -> Result<()> {
    match serde_json::from_reader(input)? {
        Request::Verify { directory, asset } => {
            verify_png(&asset.check(&directory)?, None, &mut [0; 64 * 1024])?;
            output.write_all(b"null")?;
        }
        Request::Copy {
            source,
            destination,
            assets,
            preset,
        } => {
            serde_json::to_writer(
                output,
                &copy_resources(&source, &destination, &assets, preset)?,
            )?;
        }
        Request::ReadPreset { path, sha256 } => {
            let bytes = fs::read(path)?;
            if digest_hex(Sha256::digest(&bytes)) != sha256 {
                return Err(PRESET_CHANGED.into());
            }
            output.write_all(&bytes)?;
        }
        Request::WriteIndex { index } => {
            stage_text(index)?.publish()?;
            output.write_all(b"null")?;
        }
    }
    Ok(())
}
