use std::fs::{self, OpenOptions, TryLockError};
use std::io::{self, Read, Write};
use std::path::Path;

pub(crate) fn hold(path: &Path) -> io::Result<()> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
    }
    let file = OpenOptions::new().read(true).write(true).create(true).truncate(false).open(path)?;
    match file.try_lock() {
        Ok(()) => {
            if cfg!(windows) && file.metadata()?.len() == 0 {
                // The older Windows helper uses a byte-range lock on byte zero.
                (&file).write_all(&[0])?;
            }
            writeln!(io::stdout(), "ready")?;
            io::stdout().flush()?;
            // The service owns the writing end. Its exit closes the pipe and
            // dropping the file releases the OS lock even after a forced stop.
            let _ = io::stdin().read(&mut [0])?;
            drop(file);
            Ok(())
        }
        Err(TryLockError::WouldBlock) => {
            writeln!(io::stdout(), "busy")?;
            io::stdout().flush()
        }
        Err(TryLockError::Error(error)) => Err(error),
    }
}
