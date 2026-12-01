//! Stream verified viewport files together with their event metadata.

use crate::live_frame::{header, MAX_BODY, RAW};
use serde_json::Value;
use std::{
    fs::File,
    io::{self, BufRead, Write},
    path::Path,
};

const PREFIX: &[u8] = b"ARACHNE_CYCLES_VIEW ";

/// The frame publisher closes and verifies its PNG before emitting the event.
pub fn relay_cycles_session_events(
    folder: &Path,
    mut input: impl BufRead,
    mut output: impl Write,
    mut diagnostics: impl Write,
) -> io::Result<()> {
    let mut line = Vec::new();
    while input.read_until(b'\n', &mut line)? != 0 {
        if let Some(payload) = line.strip_prefix(PREFIX) {
            let event: Value = serde_json::from_slice(payload)?;
            let mut image = None;
            if event["kind"] == "frame" {
                let number = event["number"].as_u64().ok_or_else(|| {
                    io::Error::new(io::ErrorKind::InvalidData, "Cycles 视口画面编号无效")
                })?;
                match File::open(folder.join(format!("frame-{number}.png"))) {
                    Ok(file) => image = Some(file),
                    // A superseded frame can be removed before its event is read.
                    Err(error) if error.kind() == io::ErrorKind::NotFound => {
                        line.clear();
                        continue;
                    }
                    Err(error) => return Err(error),
                }
            }
            let image_bytes = match &image {
                Some(file) => file.metadata()?.len(),
                None => 0,
            };
            let size = image_bytes
                .checked_add(line.len() as u64)
                .filter(|size| *size <= MAX_BODY as u64)
                .ok_or_else(|| {
                    io::Error::new(io::ErrorKind::InvalidData, "Cycles 视口画面超过预览上限")
                })?;
            output.write_all(&header(0, RAW, size as usize))?;
            output.write_all(&line)?;
            if let Some(mut file) = image {
                io::copy(&mut file, &mut output)?;
            }
            output.flush()?;
        } else {
            diagnostics.write_all(&line)?;
        }
        line.clear();
    }
    Ok(())
}
