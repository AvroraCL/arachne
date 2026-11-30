use std::fs::TryLockError;
use std::io::{self, Read, Write};
use std::path::Path;

pub(crate) fn hold(path: &Path) -> io::Result<()> {
    let file = arachne_paint::open_process_lock(path)?;
    match file.try_lock() {
        Ok(()) => {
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
