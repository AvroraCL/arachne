//! Bounded decoding for the workbench stroke block format.

use base64::{engine::general_purpose::STANDARD, Engine};
use flate2::bufread::GzDecoder;
use std::io::Read;

pub(super) const MAX_BYTES: usize = 8 * 1024 * 1024;
pub(super) const MAX_ENCODED: usize = MAX_BYTES.div_ceil(3) * 4;
pub(super) const MAX_STROKES: usize = 64;

pub(super) fn inflate(encoded: &[u8]) -> Option<Vec<u8>> {
    if encoded.is_empty() || encoded.len() > MAX_ENCODED {
        return None;
    }
    let compressed = STANDARD.decode(encoded).ok()?;
    let mut rest = compressed.as_slice();
    let mut json = Vec::new();
    while !rest.is_empty() {
        let remaining = MAX_BYTES + 1 - json.len();
        GzDecoder::new(&mut rest)
            .take(remaining as u64)
            .read_to_end(&mut json)
            .ok()?;
        if json.len() > MAX_BYTES {
            return None;
        }
        // Preserve the zero padding accepted by gzip's previous reader.
        rest = &rest[rest.iter().take_while(|&&byte| byte == 0).count()..];
    }
    Some(json)
}
