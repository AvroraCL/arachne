//! Only driver-produced data from the local user's cache is eligible. Never
//! read executable pipeline state from project data, portable kits or imports.
use sha2::{Digest, Sha256};
use std::{
    fs,
    io::{Read, Write},
    path::{Path, PathBuf},
};

const LIMIT: u64 = 16 << 20;
pub(super) fn path(info: &wgpu::AdapterInfo, shader: &str) -> Option<PathBuf> {
    let key = wgpu::util::pipeline_cache_key(info)?;
    let base = if cfg!(windows) {
        PathBuf::from(std::env::var_os("LOCALAPPDATA")?)
    } else {
        PathBuf::from(std::env::var_os("HOME")?).join(".cache")
    };
    if !base.is_absolute() {
        return None;
    }
    let dir = base.join("arachne-pipelines");
    let mut builder = fs::DirBuilder::new();
    #[cfg(unix)]
    {
        use std::os::unix::fs::DirBuilderExt;
        builder.mode(0o700);
    }
    builder.recursive(true).create(&dir).ok()?;
    let meta = dir.symlink_metadata().ok()?;
    if !meta.is_dir() {
        return None;
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        if meta.mode() & 0o077 != 0 || meta.uid() != unsafe { libc::geteuid() } {
            return None;
        }
    }
    let version = format!("wgpu-27.0.1:{info:?}:{shader}");
    let digest: String = Sha256::digest(version)
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect();
    Some(dir.join(format!("{key}-{digest}.bin")))
}

pub(super) fn read(path: &Path) -> Option<Vec<u8>> {
    let meta = path.symlink_metadata().ok()?;
    if !meta.is_file() || meta.len() <= 32 || meta.len() > LIMIT + 32 {
        return None;
    }
    let mut file = fs::File::open(path).ok()?;
    let mut expected = [0; 32];
    file.read_exact(&mut expected).ok()?;
    let mut bytes = Vec::new();
    file.take(LIMIT + 1).read_to_end(&mut bytes).ok()?;
    (bytes.len() as u64 + 32 == meta.len() && Sha256::digest(&bytes)[..] == expected)
        .then_some(bytes)
}

pub(super) fn save(path: &Path, data: &[u8]) -> std::io::Result<()> {
    if data.is_empty() || data.len() as u64 > LIMIT {
        return Ok(());
    }
    let tmp = path.with_extension(uuid::Uuid::new_v4().to_string());
    let mut file = fs::File::create_new(&tmp)?;
    let result = (|| {
        file.write_all(&Sha256::digest(data))?;
        file.write_all(data)?;
        drop(file);
        fs::rename(&tmp, path)
    })();
    if result.is_err() {
        let _ = fs::remove_file(tmp);
    }
    result
}

#[test]
fn reject_corruption_and_partial_writes() {
    let path = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
    save(&path, b"cache").unwrap();
    assert_eq!(read(&path).unwrap(), b"cache");
    let mut data = fs::read(&path).unwrap();
    data[33] ^= 1;
    fs::write(&path, &data).unwrap();
    assert!(read(&path).is_none());
    fs::write(&path, &data[..22]).unwrap();
    assert!(read(&path).is_none());
    fs::remove_file(path).unwrap();
}
