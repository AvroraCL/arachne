//! Parse archive metadata without accepting ambiguous duplicate fields.

use serde::de::{self, Deserialize, Deserializer, MapAccess, SeqAccess, Visitor};
use serde_json::{Map, Number, Value};
use std::fmt;

pub(crate) fn is_digest(value: &str) -> bool {
    value.len() == 64 && value.bytes().all(|c| matches!(c, b'0'..=b'9' | b'a'..=b'f'))
}

struct Json(Value);

impl<'de> Deserialize<'de> for Json {
    fn deserialize<D: Deserializer<'de>>(input: D) -> Result<Self, D::Error> {
        input.deserialize_any(Strict).map(Self)
    }
}

struct Strict;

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
    fn visit_str<E: de::Error>(self, v: &str) -> Result<Value, E> { Ok(Value::String(v.to_owned())) }
    fn visit_string<E: de::Error>(self, v: String) -> Result<Value, E> { Ok(Value::String(v)) }
    fn visit_seq<A: SeqAccess<'de>>(self, mut seq: A) -> Result<Value, A::Error> {
        let mut output = Vec::new();
        while let Some(Json(item)) = seq.next_element()? {
            output.push(item);
        }
        Ok(Value::Array(output))
    }
    fn visit_map<A: MapAccess<'de>>(self, mut map: A) -> Result<Value, A::Error> {
        let mut output = Map::new();
        while let Some((key, Json(item))) = map.next_entry()? {
            if output.insert(key, item).is_some() {
                return Err(de::Error::custom("duplicate object key"));
            }
        }
        Ok(Value::Object(output))
    }
}

pub(crate) fn parse(data: &[u8]) -> Result<Value, &'static str> {
    serde_json::from_slice::<Json>(data).map(|json| json.0)
        .map_err(|_| "涂装交付包的 JSON 数据无效")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reject_duplicate_keys_even_inside_an_array() {
        assert!(parse(br#"{"layers":[{"id":"one","id":"two"}]}"#).is_err());
        assert_eq!(parse(br#"{"layers":[{"id":"one"}]}"#).unwrap()["layers"][0]["id"], "one");
    }
}
