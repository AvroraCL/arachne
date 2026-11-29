//! ZIP containers used when staging and publishing the Windows desktop bundle.

use std::fs::{self, File, OpenOptions};
use std::io::{self, BufReader, BufWriter, Write};
use std::path::Path;
use zip::{write::SimpleFileOptions, CompressionMethod, ZipArchive, ZipWriter};

type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;

pub(crate) fn extract(source: &Path, destination: &Path) -> Result<()> {
    let mut archive = ZipArchive::new(BufReader::new(File::open(source)?))?;
    archive.extract(destination)?;
    Ok(())
}

pub(crate) fn pack(directory: &Path, destination: &Path) -> Result<()> {
    let name = directory
        .file_name()
        .and_then(|name| name.to_str())
        .ok_or("发布包目录名必须是 UTF-8")?;
    let root = directory.canonicalize()?;
    let parent = destination
        .parent()
        .filter(|parent| !parent.as_os_str().is_empty())
        .unwrap_or_else(|| Path::new("."))
        .canonicalize()?;
    if parent.starts_with(&root) {
        return Err("发布 ZIP 须位于打包目录外".into());
    }
    let file = OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(destination)?;
    let mut archive = ZipWriter::new(BufWriter::new(file));
    let options = SimpleFileOptions::default()
        .compression_method(CompressionMethod::Deflated)
        .compression_level(Some(3));
    pack_directory(&mut archive, &root, name, options)?;
    archive.finish()?.flush()?;
    Ok(())
}

fn pack_directory(
    archive: &mut ZipWriter<BufWriter<File>>,
    directory: &Path,
    prefix: &str,
    options: SimpleFileOptions,
) -> Result<()> {
    let mut entries = fs::read_dir(directory)?.collect::<io::Result<Vec<_>>>()?;
    entries.sort_unstable_by_key(|entry| entry.file_name());
    for entry in entries {
        let name = entry.file_name();
        let name = name.to_str().ok_or("发布 ZIP 文件名必须是 UTF-8")?;
        let member = format!("{prefix}/{name}");
        let path = entry.path();
        let kind = entry.file_type()?;
        if kind.is_dir() {
            pack_directory(archive, &path, &member, options)?;
        } else if kind.is_file() {
            let mut file = File::open(&path)?;
            // Reserve space for ZIP64 fields at the same per-file threshold
            // as the previous writer, including room for incompressible data.
            let zip64 = file.metadata()?.len() >= i32::MAX as u64;
            archive.start_file(member, options.large_file(zip64))?;
            io::copy(&mut file, archive)?;
        } else {
            return Err(format!("发布目录包含非普通文件：{}", path.display()).into());
        }
    }
    Ok(())
}
