//! Exclusive creation of conversion outputs in host-managed staging folders.
use std::fs::{self, File};
use std::io::{BufWriter, Write};
use std::path::Path;

type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;

/// Close the writer before removing a failed output, including on Windows.
/// A pre-existing destination is neither truncated nor removed.
pub fn write_new(
    path: &Path,
    encode: impl FnOnce(&mut BufWriter<File>) -> Result<()>,
) -> Result<()> {
    let mut out = BufWriter::new(File::create_new(path)?);
    let result = encode(&mut out).and_then(|()| Ok(out.flush()?));
    drop(out);
    if result.is_err() {
        let _ = fs::remove_file(path);
    }
    result
}
