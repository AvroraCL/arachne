//! Keep large RGBE skies in a hash-bound archive entry. Only the new 4K
//! format needs the extra member. Existing archives retain their layout.
use crate::{archive_json::is_digest, file_hash::digest_hex};
use base64::{engine::general_purpose::STANDARD, Engine};
use serde_json::{
    json,
    value::{to_raw_value, RawValue},
    Value,
};
use sha2::{Digest, Sha256};
use std::{fs, io::Write, path::Path};

pub(crate) const MEMBER: &str = "editable/environment.rgbe";
pub(crate) const SIZE: usize = 4096 * 2048 * 4;
const ENCODED: usize = SIZE.div_ceil(3) * 4;
const ERROR: &str = "工程包内 4K 全景图尺寸或格式无效";
type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;

pub(crate) fn valid(bytes: &[u8]) -> bool {
    bytes.len() == SIZE && bytes.chunks_exact(4).all(|pixel| pixel[3] <= 143)
}

pub(crate) fn detach(lighting: &RawValue, out: &Path) -> Result<Option<(Box<RawValue>, String)>> {
    if lighting.get().len() < ENCODED {
        return Ok(None);
    }
    let mut light: Value = serde_json::from_str(lighting.get())?;
    let Some(hdr) = light.pointer_mut("/world/hdr") else {
        return Ok(None);
    };
    let encoded = hdr.as_str().ok_or(ERROR)?;
    if encoded.len() < ENCODED {
        return Ok(None);
    }
    if encoded.len() != ENCODED {
        return Err(ERROR.into());
    }
    let bytes = STANDARD.decode(encoded).map_err(|_| ERROR)?;
    if !valid(&bytes) {
        return Err(ERROR.into());
    }
    let digest = digest_hex(Sha256::digest(&bytes));
    *hdr = json!({"rgbe":digest});
    let file = out.join(MEMBER);
    fs::create_dir_all(file.parent().ok_or(ERROR)?)?;
    fs::File::create_new(file)?.write_all(&bytes)?;
    Ok(Some((to_raw_value(&light)?, digest)))
}

// Schema 2 never accepts a caller-provided path, optional sky, extra fields or
// arbitrary size. Legacy readers reject the schema before creating a project.
pub(crate) fn reference<'a>(manifest: &'a Value, report: &Value) -> Result<Option<&'a str>> {
    let hdr = &manifest["paint"]["renderLighting"]["world"]["hdr"];
    let schema = &report["editable"]["environment"]["schema"];
    if *schema != 2 && !(*schema == crate::archive_sound::SCHEMA && hdr.is_object()) {
        return if hdr.is_object() {
            Err(ERROR.into())
        } else {
            Ok(None)
        };
    }
    let obj = hdr.as_object().filter(|o| o.len() == 1).ok_or(ERROR)?;
    let id = obj
        .get("rgbe")
        .and_then(Value::as_str)
        .filter(|s| is_digest(s))
        .ok_or(ERROR)?;
    Ok(Some(id))
}

pub(crate) fn embed(lighting: &RawValue, bytes: &[u8]) -> Result<Box<RawValue>> {
    let mut light: Value = serde_json::from_str(lighting.get())?;
    let hdr = light.pointer_mut("/world/hdr").ok_or(ERROR)?;
    *hdr = Value::String(STANDARD.encode(bytes));
    Ok(to_raw_value(&light)?)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn only_explicit_schema_and_digest_are_accepted() {
        let mut manifest = json!({"paint":{"renderLighting":{"world":{"hdr":"legacy"}}}});
        let mut report = json!({});
        assert_eq!(reference(&manifest, &report).unwrap(), None);
        let sky = "/paint/renderLighting/world/hdr";
        let digest = "a".repeat(64);
        *manifest.pointer_mut(sky).unwrap() = json!({"rgbe":digest});
        assert!(reference(&manifest, &report).is_err());
        report["editable"]["environment"]["schema"] = json!(2);
        assert_eq!(
            reference(&manifest, &report).unwrap(),
            Some(digest.as_str())
        );
        for bad in [
            json!({"rgbe":digest,"path":"other"}),
            json!({"rgbe":"../"}),
            json!(null),
            json!("legacy"),
        ] {
            *manifest.pointer_mut(sky).unwrap() = bad;
            assert!(reference(&manifest, &report).is_err());
        }
        assert!(!valid(&[0; 4]));
    }
}
