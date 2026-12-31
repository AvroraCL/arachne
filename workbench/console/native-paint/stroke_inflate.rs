//! Bounded decoding for the workbench stroke block format.

use base64::{engine::general_purpose::STANDARD, Engine};
use flate2::bufread::GzDecoder;
use std::io::Read;

#[path = "stroke_format.rs"]
mod format;
pub(super) use format::{MAX_BYTES, MAX_ENCODED, MAX_STROKES};

pub(super) fn inflate(encoded: &[u8]) -> Option<Vec<u8>> {
    inflate_bounded(encoded, MAX_BYTES)
}

pub(super) fn inflate_bounded(encoded: &[u8], limit: usize) -> Option<Vec<u8>> {
    let limit = limit.min(MAX_BYTES);
    if encoded.is_empty() || encoded.len() > MAX_ENCODED {
        return None;
    }
    let compressed = STANDARD.decode(encoded).ok()?;
    let mut rest = compressed.as_slice();
    let mut json = Vec::new();
    while !rest.is_empty() {
        let remaining = limit + 1 - json.len();
        GzDecoder::new(&mut rest)
            .take(remaining as u64)
            .read_to_end(&mut json)
            .ok()?;
        if json.len() > limit {
            return None;
        }
        // Preserve the zero padding accepted by gzip's previous reader.
        rest = &rest[rest.iter().take_while(|&&byte| byte == 0).count()..];
    }
    Some(json)
}
