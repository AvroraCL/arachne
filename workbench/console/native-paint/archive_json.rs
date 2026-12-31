//! Parse archive metadata without accepting ambiguous duplicate fields.

use serde::de::{self, DeserializeSeed, Deserializer, MapAccess, SeqAccess, Visitor};
use serde_json::{Map, Number, Value};
use std::fmt;

pub(crate) fn is_digest(value: &str) -> bool {
    value.len() == 64 && value.bytes().all(|c| matches!(c, b'0'..=b'9' | b'a'..=b'f'))
}

// Inspection and archive verification only consult the animation sound
// references. Preserve the original manifest bytes for the real restore and
// validate every key and number, without retaining a second animation tree.
#[derive(Clone, Copy)]
enum Strict {
    Full,
    Manifest,
    Paint,
    Clip,
    Validate,
}

impl Strict {
    fn field(self, name: &str) -> Self {
        match (self, name) {
            (Self::Manifest, "paint") => Self::Paint,
            (Self::Paint, "animation") => Self::Clip,
            (Self::Clip, "tracks" | "bones" | "shapes") => Self::Validate,
            _ => Self::Full,
        }
    }
}

impl<'de> DeserializeSeed<'de> for Strict {
    type Value = Value;
    fn deserialize<D: Deserializer<'de>>(self, input: D) -> Result<Value, D::Error> {
        input.deserialize_any(self)
    }
}

impl<'de> Visitor<'de> for Strict {
    type Value = Value;
    fn expecting(&self, out: &mut fmt::Formatter<'_>) -> fmt::Result {
        out.write_str("JSON with unique object keys")
    }
    fn visit_unit<E: de::Error>(self) -> Result<Value, E> { Ok(Value::Null) }
    fn visit_bool<E: de::Error>(self, v: bool) -> Result<Value, E> { Ok(Value::Bool(v)) }
    fn visit_i64<E: de::Error>(self, v: i64) -> Result<Value, E> { Ok(Value::Number(v.into())) }
    fn visit_u64<E: de::Error>(self, v: u64) -> Result<Value, E> { Ok(Value::Number(v.into())) }
    fn visit_f64<E: de::Error>(self, v: f64) -> Result<Value, E> {
        Number::from_f64(v).map(Value::Number).ok_or_else(|| E::custom("invalid number"))
    }
    fn visit_str<E: de::Error>(self, v: &str) -> Result<Value, E> {
        Ok(if matches!(self, Self::Validate) { Value::Null } else { Value::String(v.to_owned()) })
    }
    fn visit_string<E: de::Error>(self, v: String) -> Result<Value, E> { Ok(Value::String(v)) }
    fn visit_seq<A: SeqAccess<'de>>(self, mut seq: A) -> Result<Value, A::Error> {
        if matches!(self, Self::Validate) {
            while seq.next_element_seed(self)?.is_some() {}
            return Ok(Value::Null);
        }
        let mut output = Vec::new();
        while let Some(item) = seq.next_element_seed(Self::Full)? {
            output.push(item);
        }
        Ok(Value::Array(output))
    }
    fn visit_map<A: MapAccess<'de>>(self, mut map: A) -> Result<Value, A::Error> {
        if matches!(self, Self::Validate) {
            #[derive(serde::Deserialize)]
            struct Key<'a>(#[serde(borrow)] std::borrow::Cow<'a, str>);
            let mut keys = std::collections::HashSet::new();
            while let Some(Key(key)) = map.next_key()? {
                if !keys.insert(key) {
                    return Err(de::Error::custom("duplicate object key"));
                }
                map.next_value_seed(self)?;
            }
            return Ok(Value::Null);
        }
        let mut output = Map::new();
        while let Some(key) = map.next_key::<String>()? {
            let item = map.next_value_seed(self.field(&key))?;
            if output.insert(key, item).is_some() {
                return Err(de::Error::custom("duplicate object key"));
            }
        }
        Ok(Value::Object(output))
    }
}

pub(crate) fn parse(data: &[u8]) -> Result<Value, &'static str> {
    decode(data, Strict::Full)
}

pub(crate) fn manifest_metadata(data: &[u8]) -> Result<Value, &'static str> {
    decode(data, Strict::Manifest)
}

fn decode(data: &[u8], mode: Strict) -> Result<Value, &'static str> {
    const INVALID: &str = "涂装交付包的 JSON 数据无效";
    let mut input = serde_json::Deserializer::from_slice(data);
    let value = mode.deserialize(&mut input).map_err(|_| INVALID)?;
    input.end().map_err(|_| INVALID)?;
    Ok(value)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn metadata_keeps_sound_references_and_validates_the_unmaterialized_clip() {
        let raw = br#"{"paint":{"tracks":[1],"animation":{"audio":{"id":"a"},"sounds":[{"id":"b"}],"tracks":[[1,2]],"bones":{"id":"c"},"shapes":[]}}}"#;
        let meta = manifest_metadata(raw).unwrap();
        let full = parse(raw).unwrap();
        let clip = &meta["paint"]["animation"];
        assert_eq!(clip["sounds"], full["paint"]["animation"]["sounds"]);
        assert_eq!(clip["audio"]["id"], "a");
        assert_eq!(meta["paint"]["tracks"][0], 1);
        assert!(clip["tracks"].is_null() && clip["shapes"].is_null() && clip["bones"].is_null());
        assert_eq!(full["paint"]["animation"]["tracks"][0][1], 2);
        for bad in [r#"[{"key":0,"ke\u0079":1}]"#, "[1e1000]", r#"[{"a":[{"x":0,"x":1}]}]"#] {
            let json = [r#"{"paint":{"animation":{"tracks":"#, bad, "}}}"].concat();
            assert!(manifest_metadata(json.as_bytes()).is_err());
            assert!(parse(json.as_bytes()).is_err());
        }
        assert!(manifest_metadata(b"{}{}").is_err());
    }

    #[test]
    fn reject_duplicate_keys_even_inside_an_array() {
        assert!(parse(br#"{"layers":[{"id":"one","id":"two"}]}"#).is_err());
        assert_eq!(parse(br#"{"layers":[{"id":"one"}]}"#).unwrap()["layers"][0]["id"], "one");
    }
}
