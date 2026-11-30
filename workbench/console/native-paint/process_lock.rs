use std::fs::{self, File, OpenOptions};
use std::io::{self, Write};
use std::path::Path;

/// Keep the lock inode in place so older and newer services synchronize
/// against the same OS lock, even across crashes and cache rebuilds.
pub fn open_process_lock(path: &Path) -> io::Result<File> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
    }
    let mut file = OpenOptions::new().read(true).write(true).create(true).truncate(false).open(path)?;
    if cfg!(windows) && file.metadata()?.len() == 0 {
        // Older Windows workers use a byte-range lock on the first byte.
        if let Err(error) = file.write_all(&[0]) {
            // A concurrent opener may have initialized and locked the byte.
            if file.metadata()?.len() == 0 {
                return Err(error);
            }
        }
    }
    Ok(file)
}
