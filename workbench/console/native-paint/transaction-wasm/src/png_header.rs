//! Inspect the PNG file header without decoding the image.

#[cfg(target_arch = "wasm32")]
use crate::transaction::{valid_digest, Failure, HostReader};
#[cfg(target_arch = "wasm32")]
use serde::Serialize;
#[cfg(target_arch = "wasm32")]
use std::io::Read;

const PNG: &[u8; 8] = b"\x89PNG\r\n\x1a\n";
pub(crate) fn be(bytes: &[u8]) -> u32 {
    u32::from_be_bytes(bytes.try_into().expect("four PNG header bytes"))
}

pub(crate) fn dimensions(header: &[u8; 26]) -> Option<[u32; 2]> {
    header
        .starts_with(PNG)
        .then(|| [be(&header[16..20]), be(&header[20..24])])
}

#[cfg(target_arch = "wasm32")]
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
enum Snapshot {
    Ready,
    InvalidId,
    Missing,
    InvalidPng,
}

#[cfg(target_arch = "wasm32")]
fn snapshot(input: &[u8]) -> Result<Snapshot, Failure> {
    let (id, grayscale): (&str, bool) =
        serde_json::from_slice(input).map_err(|_| Failure::Invalid)?;
    if !valid_digest(id) {
        return Ok(Snapshot::InvalidId);
    }
    let Some(mut file) = HostReader::open(&format!("assets/paint-{id}.png"))? else {
        return Ok(Snapshot::Missing);
    };
    let mut header = [0; 26];
    match file.read_exact(&mut header) {
        Ok(()) => (),
        Err(error) if error.kind() == std::io::ErrorKind::UnexpectedEof => {
            return Ok(Snapshot::InvalidPng)
        }
        Err(_) => return Err(Failure::Host),
    }
    let valid =
        dimensions(&header) == Some([4096, 4096]) && (!grayscale || header[24..26] == [8, 0]);
    Ok(if valid {
        Snapshot::Ready
    } else {
        Snapshot::InvalidPng
    })
}

/// Input must be readable for length initialized bytes.
#[cfg(target_arch = "wasm32")]
#[no_mangle]
pub unsafe extern "C" fn project_png_snapshot(
    _operation: u32,
    input: *const u8,
    length: usize,
) -> u64 {
    let args = unsafe { std::slice::from_raw_parts(input, length) };
    crate::output(
        snapshot(args)
            .ok()
            .and_then(|status| serde_json::to_vec(&status).ok()),
    )
}
