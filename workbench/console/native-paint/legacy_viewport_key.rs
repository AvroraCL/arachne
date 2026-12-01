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

#[cfg(target_arch = "wasm32")]
pub(crate) fn viewport_keys(
    source_sha: &(impl Serialize + ?Sized),
    material: &(impl Serialize + ?Sized),
    bound: Option<&str>,
) -> Result<Vec<String>, serde_json::Error> {
    let mut keys = LEGACY_VIEWPORT_FORMATS
        .into_iter()
        .map(|format| viewport_key(source_sha, format, material))
        .collect::<Result<Vec<_>, _>>()?;
    if let Some(index) = bound.and_then(|bound| keys.iter().position(|key| key == bound)) {
        keys[..=index].rotate_right(1);
    }
    Ok(keys)
}

#[cfg(target_arch = "wasm32")]
pub(crate) fn topology_tag(model: impl Serialize) -> Result<String, serde_json::Error> {
    // Keep sidecars produced by the historical topology annotation exporter.
    const VERSION: &str = "fba8f7ce7d187551b0e6dea34687cd2b416b0dd5fb2abfd1c98c30500a2259bb";
    let json = serde_json::to_vec(&(model, VERSION))?;
    let key = digest_hex(Sha256::digest(json));
    Ok(format!("topology-{}", &key[..20]))
}
