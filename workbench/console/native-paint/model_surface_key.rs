//! Geometry cache identity shared by browser jobs and offline previews.

use crate::file_hash::digest_hex;
use serde::Serialize;
use sha2::{Digest, Sha256};

#[cfg_attr(target_arch = "wasm32", no_mangle)]
pub extern "C" fn model_geometry_cache_kind(
    edited: bool,
    texture_set: bool,
    native: bool,
    preserved: bool,
    local_registration: bool,
) -> u32 {
    if edited || texture_set {
        2
    } else if !native || preserved {
        0
    } else if local_registration {
        1
    } else {
        2
    }
}

pub(crate) fn surface_key(
    material: impl Serialize,
    files: impl Serialize,
    fingerprint: Option<&str>,
    versions: &[&str],
) -> serde_json::Result<String> {
    let bytes = serde_json::to_vec(&(material, files, fingerprint, versions))?;
    Ok(digest_hex(Sha256::digest(bytes)))
}
