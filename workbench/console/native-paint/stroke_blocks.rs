//! Read the lossless stroke blocks already stored by the workbench.

use crate::stroke_inflate::{inflate_bounded, MAX_BYTES, MAX_ENCODED, MAX_STROKES};
use indexmap::IndexMap;
use serde::de::{self, Deserialize, Deserializer, IgnoredAny, MapAccess, Visitor};
use serde_json::value::{to_raw_value, RawValue};
use serde_json::Number;
use std::fmt;
use std::ptr::null_mut;
use std::slice::from_raw_parts;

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

pub(crate) fn decode(encoded: &[u8], count: usize, inverted: bool) -> Option<Vec<u8>> {
    decode_bounded(encoded, count, inverted, MAX_BYTES)
}

fn decode_bounded(encoded: &[u8], count: usize, inverted: bool, limit: usize) -> Option<Vec<u8>> {
    if encoded.len() > MAX_ENCODED || !(1..=MAX_STROKES).contains(&count) {
        return None;
    }
    let json = inflate_bounded(encoded, limit)?;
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
    use base64::{engine::general_purpose::STANDARD, Engine};
    use flate2::{write::GzEncoder, Compression};
    use std::io::Write;

    fn gzip(json: &[u8]) -> Vec<u8> {
        let mut member = GzEncoder::new(Vec::new(), Compression::fast());
        member.write_all(json).unwrap();
        member.finish().unwrap()
    }

    #[test]
    fn speculative_limit_spans_all_members_and_keeps_full_decode_available() {
        let mut json = br#"[{"stamps":[]}]"#.to_vec();
        json.resize(128 * 1024, b' ');
        let mut stream = gzip(&json[..65536]);
        stream.extend_from_slice(&[0; 3]);
        stream.extend(gzip(&json[65536..]));
        let encoded = STANDARD.encode(&stream);
        assert_eq!(
            decode_bounded(encoded.as_bytes(), 1, false, json.len()).unwrap(),
            json
        );
        stream.extend(gzip(b" "));
        let encoded = STANDARD.encode(&stream);
        assert!(decode_bounded(encoded.as_bytes(), 1, false, json.len()).is_none());
        json.push(b' ');
        assert_eq!(decode(encoded.as_bytes(), 1, false).unwrap(), json);
        stream.pop();
        assert!(decode(STANDARD.encode(stream).as_bytes(), 1, false).is_none());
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

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Block<'a> {
    pub stroke_block: &'a str,
    pub count: usize,
    #[serde(default)]
    pub inverted: bool,
}

impl Block<'_> {
    /// Speculative decode for a small batch. Larger blocks and any errors
    /// return to the ordinary reader with the full format limits.
    pub(crate) fn read_small<T: serde::de::DeserializeOwned>(&self) -> Option<Vec<T>> {
        let json = decode_bounded(
            self.stroke_block.as_bytes(),
            self.count,
            self.inverted,
            128 * 1024,
        )?;
        serde_json::from_slice(&json).ok()
    }

    pub(crate) fn read<T: serde::de::DeserializeOwned>(&self) -> Result<Vec<T>, Box<dyn std::error::Error>> {
        let json = decode(self.stroke_block.as_bytes(), self.count, self.inverted)
            .ok_or("无法读取压实蒙版笔触")?;
        Ok(serde_json::from_slice(&json)?)
    }
}

pub(crate) fn decode_strokes<T: serde::de::DeserializeOwned>(
    strokes: &[serde_json::Value],
) -> Result<Vec<T>, Box<dyn std::error::Error>> {
    let mut result = Vec::new();
    for item in strokes {
        if item.get("strokeBlock").is_some() {
            result.extend(Block::deserialize(item)?.read::<T>()?);
        } else {
            result.push(T::deserialize(item)?);
        }
    }
    Ok(result)
}
