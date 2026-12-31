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
use std::{borrow::Cow, fs, io::Write, path::Path};

pub(crate) const MEMBER: &str = "editable/environment.rgbe";
pub(crate) const SIZE: usize = 4096 * 2048 * 4;
const ENCODED: usize = SIZE.div_ceil(3) * 4;
const ERROR: &str = "工程包内 4K 全景图尺寸或格式无效";
type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;

pub(crate) fn valid(bytes: &[u8]) -> bool {
    bytes.len() == SIZE && valid_exponents(bytes)
}

fn valid_exponents(bytes: &[u8]) -> bool {
    bytes.chunks_exact(4).all(|pixel| pixel[3] <= 143)
}

/// Validate the exponent byte of each four-byte pixel even across short
/// DEFLATE reads. The ZIP reader checks the declared size, CRC and digest.
#[derive(Default)]
pub(crate) struct SkyCheck {
    position: usize,
    invalid: bool,
}

impl SkyCheck {
    pub(crate) fn valid(&self) -> bool {
        self.position == SIZE && !self.invalid
    }
}

impl Write for SkyCheck {
    fn write(&mut self, buf: &[u8]) -> std::io::Result<usize> {
        let first = 3 - (self.position & 3);
        self.invalid |= (first..buf.len()).step_by(4).any(|i| buf[i] > 143);
        self.position += buf.len();
        Ok(buf.len())
    }
    fn flush(&mut self) -> std::io::Result<()> {
        Ok(())
    }
}

// The RGBE payload alone is 44.7 MB of JSON. Borrow it in standard
// snapshots, but still accept escaped strings, missing fields and older skies.
fn split_hdr(lighting: &RawValue) -> Result<Option<(Value, Cow<'_, str>)>> {
    #[derive(serde::Deserialize)]
    struct Lighting<'a> {
        #[serde(borrow)]
        world: World<'a>,
        #[serde(flatten)]
        fields: serde_json::Map<String, Value>,
    }
    #[derive(serde::Deserialize)]
    struct World<'a> {
        #[serde(borrow)]
        hdr: &'a str,
        #[serde(flatten)]
        fields: serde_json::Map<String, Value>,
    }

    if let Ok(mut light) = serde_json::from_str::<Lighting>(lighting.get()) {
        light
            .fields
            .insert("world".into(), Value::Object(light.world.fields));
        return Ok(Some((
            Value::Object(light.fields),
            Cow::Borrowed(light.world.hdr),
        )));
    }
    let mut light: Value = serde_json::from_str(lighting.get())?;
    let Some(hdr) = light.pointer_mut("/world/hdr") else {
        return Ok(None);
    };
    let Value::String(data) = hdr.take() else {
        return Err(ERROR.into());
    };
    Ok(Some((light, Cow::Owned(data))))
}

// Each non-final chunk decodes to whole pixels without padding. Bound the
// staging buffer rather than holding another full panorama in memory.
fn decode_block(encoded: &[u8], bytes: &mut [u8]) -> Result<()> {
    let n = STANDARD.decode_slice(encoded, bytes).map_err(|_| ERROR)?;
    if n != bytes.len() || !valid_exponents(bytes) {
        return Err(ERROR.into());
    }
    Ok(())
}

fn write_hdr(encoded: &[u8], mut out: impl Write) -> Result<String> {
    const RGBE: usize = 192 * 1024;
    if encoded.len() != ENCODED {
        return Err(ERROR.into());
    }
    let mut buffer = vec![0; RGBE];
    let mut remaining = SIZE;
    let mut digest = Sha256::new();
    for chunk in encoded.chunks(RGBE / 3 * 4) {
        let bytes = &mut buffer[..remaining.min(RGBE)];
        decode_block(chunk, bytes)?;
        digest.update(&*bytes);
        out.write_all(bytes)?;
        remaining -= bytes.len();
    }
    Ok(digest_hex(digest.finalize()))
}

pub(crate) fn detach(lighting: &RawValue, out: &Path) -> Result<Option<(Box<RawValue>, String)>> {
    if lighting.get().len() < ENCODED {
        return Ok(None);
    }
    let Some((mut light, encoded)) = split_hdr(lighting)? else {
        return Ok(None);
    };
    if encoded.len() < ENCODED {
        return Ok(None);
    }
    if encoded.len() != ENCODED {
        return Err(ERROR.into());
    }
    let file = out.join(MEMBER);
    fs::create_dir_all(file.parent().ok_or(ERROR)?)?;
    let target = fs::File::create_new(&file)?;
    let digest = write_hdr(encoded.as_bytes(), target).inspect_err(|_| {
        let _ = fs::remove_file(&file);
    })?;
    light["world"]["hdr"] = json!({"rgbe":digest});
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
    fn borrowed_hdr_and_escaped_legacy_sky_preserve_other_lighting() {
        for (raw, borrow) in [
            (r#"{"key":[3.5],"world":{"hdr":"a/b","rotation":2}}"#, true),
            (
                r#"{"key":[3.5],"world":{"rotation":2,"hdr":"a\/b"}}"#,
                false,
            ),
        ] {
            let (mut rest, hdr) = split_hdr(serde_json::from_str(raw).unwrap())
                .unwrap()
                .unwrap();
            assert_eq!(matches!(&hdr, Cow::Borrowed(_)), borrow);
            assert_eq!(hdr, "a/b");
            rest["world"]["hdr"] = json!({"rgbe":"hash"});
            assert_eq!(
                rest,
                json!({"key":[3.5],"world":{"rotation":2,"hdr":{"rgbe":"hash"}}})
            );
        }
        assert!(split_hdr(serde_json::from_str("{}").unwrap())
            .unwrap()
            .is_none());
        assert!(split_hdr(serde_json::from_str(r#"{"world":{"hdr":null}}"#).unwrap()).is_err());
    }
    #[test]
    fn reject_short_and_malformed_sky_blocks_before_writing_them() {
        assert!(write_hdr(b"AAAA", std::io::sink()).is_err());
        assert!(decode_block(b"AAAAAP8=", &mut [0; 8]).is_err()); // premature padding
        assert!(decode_block(b"AAAA/w==", &mut [0; 4]).is_err()); // exponent 255
        assert!(decode_block(b"AAAAAA!!", &mut [0; 4]).is_err());
        let mut pixel = [0; 4];
        decode_block(b"AAECjw==", &mut pixel).unwrap();
        assert_eq!(pixel, [0, 1, 2, 143]);
    }

    #[test]
    fn streaming_check_keeps_exponent_alignment_on_short_reads() {
        for split in 0..=8 {
            for exponent in [0, 143, 144, 255] {
                let pixels = [255, 255, 255, 143, 255, 255, 255, exponent];
                let mut check = SkyCheck {
                    position: SIZE - pixels.len(),
                    invalid: false,
                };
                check.write_all(&pixels[..split]).unwrap();
                assert_eq!(check.valid(), split == pixels.len() && exponent <= 143);
                check.write_all(&pixels[split..]).unwrap();
                assert_eq!(check.valid(), valid_exponents(&pixels));
            }
        }
    }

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
