//! Read the lossless stroke blocks already stored by the workbench.

use base64::{engine::general_purpose::STANDARD, Engine};
use flate2::bufread::GzDecoder;
use indexmap::IndexMap;
use serde::de::{self, Deserialize, Deserializer, IgnoredAny, MapAccess, Visitor};
use serde_json::value::{to_raw_value, RawValue};
use serde_json::Number;
use std::fmt;
use std::io::Read;
use std::ptr::null_mut;
use std::slice::from_raw_parts;

const MAX_BYTES: usize = 8 * 1024 * 1024;
const MAX_ENCODED: usize = MAX_BYTES.div_ceil(3) * 4;
const MAX_STROKES: usize = 64;

fn inflate(encoded: &[u8]) -> Option<Vec<u8>> {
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

type Stroke<'a> = IndexMap<String, &'a RawValue>;

#[derive(serde::Deserialize)]
#[serde(field_identifier)]
enum StrokeField {
    #[serde(rename = "strokeBlock")]
    Block,
    #[serde(other)]
    Other,
}

struct PlainStroke;

impl<'de> Deserialize<'de> for PlainStroke {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        struct Object;
        impl<'de> Visitor<'de> for Object {
            type Value = PlainStroke;

            fn expecting(&self, output: &mut fmt::Formatter<'_>) -> fmt::Result {
                output.write_str("an uncompressed stroke object")
            }

            fn visit_map<M: MapAccess<'de>>(self, mut map: M) -> Result<Self::Value, M::Error> {
                while let Some(field) = map.next_key::<StrokeField>()? {
                    if matches!(field, StrokeField::Block) {
                        return Err(de::Error::custom("nested stroke block"));
                    }
                    map.next_value::<IgnoredAny>()?;
                }
                Ok(PlainStroke)
            }
        }
        deserializer.deserialize_map(Object)
    }
}

fn decode(encoded: &[u8], count: usize, inverted: bool) -> Option<Vec<u8>> {
    if encoded.is_empty() || encoded.len() > MAX_ENCODED || !(1..=MAX_STROKES).contains(&count) {
        return None;
    }
    let json = inflate(encoded)?;
    if !inverted {
        let strokes: Vec<PlainStroke> = serde_json::from_slice(&json).ok()?;
        return (strokes.len() == count).then_some(json);
    }
    let mut strokes: Vec<Stroke<'_>> = serde_json::from_slice(&json).ok()?;
    if strokes.len() != count
        || strokes
            .iter()
            .any(|stroke| stroke.contains_key("strokeBlock"))
    {
        return None;
    }
    let values: Vec<_> = strokes
        .iter()
        .map(|stroke| {
            let value: Number = serde_json::from_str(stroke.get("value")?.get()).ok()?;
            if let Some(integer) = value.as_i64().and_then(|n| 1i64.checked_sub(n)) {
                return to_raw_value(&integer).ok();
            }
            to_raw_value(&(1.0 - value.as_f64()?)).ok()
        })
        .collect::<Option<_>>()?;
    for (stroke, value) in strokes.iter_mut().zip(&values) {
        *stroke.get_mut("value")? = value;
    }
    serde_json::to_vec(&strokes).ok()
}

/// # Safety
/// `encoded` must be readable for `encoded_len` bytes and `length` must be
/// writable. Release the result with `arachne_free_document_png_v1`.
#[no_mangle]
pub unsafe extern "C" fn arachne_decode_stroke_block_v1(
    encoded: *const u8,
    encoded_len: usize,
    count: usize,
    inverted: bool,
    length: *mut usize,
) -> *mut u8 {
    if encoded.is_null() || length.is_null() || encoded_len > MAX_ENCODED {
        return null_mut();
    }
    let Some(json) = decode(
        unsafe { from_raw_parts(encoded, encoded_len) },
        count,
        inverted,
    ) else {
        return null_mut();
    };
    unsafe { *length = json.len() };
    Box::into_raw(json.into_boxed_slice()).cast::<u8>()
}

#[cfg(test)]
mod tests {
    use super::*;
    use flate2::{write::GzEncoder, Compression};
    use std::io::Write;

    fn gzip(json: &[u8]) -> Vec<u8> {
        let mut member = GzEncoder::new(Vec::new(), Compression::fast());
        member.write_all(json).unwrap();
        member.finish().unwrap()
    }

    #[test]
    fn decodes_existing_blocks_and_inverts_only_mask_values() {
        let json = br#"[{"value":0,"surfaceBinding":"original","stamps":[[0.1,0.2]]},{"value":0.25,"erase":false}]"#;
        let cut = json.len() / 2;
        let mut stream = gzip(&json[..cut]);
        stream.extend_from_slice(&[0; 3]);
        stream.extend(gzip(&json[cut..]));
        stream.extend_from_slice(&[0; 4]);
        let encoded = STANDARD.encode(stream);
        assert_eq!(decode(encoded.as_bytes(), 2, false).unwrap(), json);
        assert_eq!(decode(encoded.as_bytes(), 2, true).unwrap(),
            br#"[{"value":1,"surfaceBinding":"original","stamps":[[0.1,0.2]]},{"value":0.75,"erase":false}]"#);
        assert!(decode(encoded.as_bytes(), 1, false).is_none());
    }

    #[test]
    fn rejects_excess_output_bad_checksums_and_nested_strokes() {
        assert!(decode(b"not base64", 1, false).is_none());
        assert!(decode(
            STANDARD.encode(gzip(&vec![b' '; MAX_BYTES + 1])).as_bytes(),
            1,
            false
        )
        .is_none());
        assert!(decode(
            STANDARD
                .encode(gzip(br#"[{"strokeBlock":"AAAA"}]"#))
                .as_bytes(),
            1,
            false
        )
        .is_none());
        assert!(decode(
            STANDARD.encode(gzip(br#"[{"value":"0"}]"#)).as_bytes(),
            1,
            true
        )
        .is_none());
        let mut stream = gzip(b"[{}]");
        let checksum = stream.len() - 8;
        stream[checksum] ^= 1;
        assert!(decode(STANDARD.encode(stream).as_bytes(), 1, false).is_none());
    }
}
