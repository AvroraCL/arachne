//! Fingerprint the saved JSON form of a nonempty modeling history.

use crate::file_hash::digest_hex;
use serde::Deserialize;
use serde_json::value::RawValue;
use sha2::{Digest, Sha256};

#[derive(Deserialize)]
struct History<'a> {
    #[serde(borrow)]
    steps: Vec<&'a RawValue>,
}

pub(crate) fn fingerprint(bytes: &[u8]) -> serde_json::Result<Option<String>> {
    let history: Option<History<'_>> = serde_json::from_slice(bytes)?;
    Ok(history
        .filter(|history| !history.steps.is_empty())
        .map(|_| digest_hex(Sha256::digest(bytes))))
}
