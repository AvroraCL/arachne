use crate::file_hash::digest_hex;
use crate::icc_upload::{output_mode, HEADER_LENGTH, UPLOAD_LIMIT};
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::ffi::OsString;
use std::fs::{self, File, OpenOptions};
use std::io::{self, Read, Seek, SeekFrom, Write};
use std::path::Path;

#[derive(Serialize)]
struct Profile<'a> {
    id: String,
    group: &'a str,
    name: String,
    mode: &'static str,
    path: String,
}

fn unavailable(error: &io::Error) -> bool {
    if matches!(
        error.kind(),
        io::ErrorKind::NotFound | io::ErrorKind::NotADirectory | io::ErrorKind::PermissionDenied
    ) {
        return true;
    }
    #[cfg(unix)]
    if error.raw_os_error() == Some(libc::ELOOP) {
        return true;
    }
    false
}

fn open_profile(path: &Path) -> io::Result<File> {
    let mut options = OpenOptions::new();
    options.read(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK);
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::{MetadataExt, OpenOptionsExt};
        const OPEN_REPARSE_POINT: u32 = 0x0020_0000;
        const REPARSE_POINT: u32 = 0x0000_0400;
        let file = options.custom_flags(OPEN_REPARSE_POINT).open(path)?;
        if file.metadata()?.file_attributes() & REPARSE_POINT != 0 {
            return Err(io::ErrorKind::NotFound.into());
        }
        return Ok(file);
    }
    #[cfg(not(windows))]
    options.open(path)
}

fn profile_header(file: &mut File) -> io::Result<Option<(&'static str, u64)>> {
    let stat = file.metadata()?;
    let size = stat.len();
    if !stat.is_file() || !(132..=UPLOAD_LIMIT as u64).contains(&size) {
        return Ok(None);
    }
    let mut header = [0; HEADER_LENGTH];
    match file.read_exact(&mut header) {
        Ok(()) => {}
        Err(error) if error.kind() == io::ErrorKind::UnexpectedEof => return Ok(None),
        Err(error) => return Err(error),
    }
    // Device links and named-color tables are not valid output targets.
    if !matches!(
        &header[12..16],
        b"mntr" | b"scnr" | b"prtr" | b"spac" | b"abst"
    ) {
        return Ok(None);
    }
    Ok(output_mode(&header, size).ok().map(|mode| (mode, size)))
}

fn visit<'a>(
    group: &'a str,
    root: &Path,
    dir: &Path,
    profiles: &mut Vec<Profile<'a>>,
) -> io::Result<()> {
    let entries = match fs::read_dir(dir) {
        Ok(entries) => entries,
        Err(error) if unavailable(&error) => return Ok(()),
        Err(error) => return Err(error),
    };
    for entry in entries {
        let entry = entry?;
        let kind = entry.file_type()?;
        let path = entry.path();
        if kind.is_dir() {
            visit(group, root, &path, profiles)?;
            continue;
        }
        if !kind.is_file()
            || !path
                .extension()
                .and_then(|ext| ext.to_str())
                .is_some_and(|ext| {
                    ext.eq_ignore_ascii_case("icc") || ext.eq_ignore_ascii_case("icm")
                })
        {
            continue;
        }
        let mode = match open_profile(&path).and_then(|mut file| profile_header(&mut file)) {
            Ok(Some((mode, _))) => mode,
            Ok(None) => continue,
            Err(error) if unavailable(&error) => continue,
            Err(error) => return Err(error),
        };
        let Some(filename) = path.to_str() else {
            continue;
        };
        profiles.push(Profile {
            id: digest_hex(Sha256::digest(filename.as_bytes())),
            group,
            name: path
                .strip_prefix(root)
                .unwrap()
                .to_string_lossy()
                .into_owned(),
            mode,
            path: filename.to_owned(),
        });
    }
    Ok(())
}

pub fn list_installed_profiles(folders: &[OsString], output: impl Write) -> io::Result<()> {
    let mut profiles = Vec::new();
    for pair in folders.chunks_exact(2) {
        let group = pair[0].to_str().ok_or(io::ErrorKind::InvalidInput)?;
        let root = Path::new(&pair[1]);
        visit(group, root, root, &mut profiles)?;
    }
    serde_json::to_writer(output, &profiles).map_err(io::Error::other)
}

pub fn read_installed_profile(path: &Path) -> io::Result<Option<Vec<u8>>> {
    let result = (|| {
        let mut file = open_profile(path)?;
        let (_, size) = profile_header(&mut file)?
            .ok_or_else(|| io::Error::other("此文件已变更或不支持颜色输出"))?;
        let mut bytes = Vec::with_capacity(size as usize);
        file.seek(SeekFrom::Start(0))?;
        file.take(UPLOAD_LIMIT as u64 + 1).read_to_end(&mut bytes)?;
        output_mode(&bytes, bytes.len() as u64).map_err(io::Error::other)?;
        Ok(bytes)
    })();
    match result {
        Ok(bytes) => Ok(Some(bytes)),
        Err(error) if unavailable(&error) => Ok(None),
        Err(error) => Err(error),
    }
}
