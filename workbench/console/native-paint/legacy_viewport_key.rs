use crate::file_hash::digest_hex;
use serde::Serialize;
use sha2::{Digest, Sha256};

pub(crate) const LEGACY_VIEWPORT_FORMATS: [&str; 2] = [
    "4f288442d8fea3498ad964a551cd7fcf9721507591f86f8886cf17524968f1bf",
    "931f5b8bcdb391004d580142726c877ec72071853c3877938fe5f914f9a69ee7",
];

pub(crate) fn viewport_key(
    source_sha: impl Serialize,
    format: &str,
    material: impl Serialize,
) -> Result<String, serde_json::Error> {
    let json = serde_json::to_vec(&(source_sha, format, material))?;
    let digest = Sha256::digest(json);
    Ok(digest_hex(&digest[..16]))
}
