use serde::{de, Deserialize, Deserializer};
use std::fmt;

// The browser counts names in UTF-16. A legacy saved name can end in a lone
// surrogate after truncation, so keep its code units through unrelated edits.
pub(crate) fn units(value: &str) -> Option<Vec<u16>> {
    struct Units(Vec<u16>);
    impl<'de> Deserialize<'de> for Units {
        fn deserialize<D: Deserializer<'de>>(input: D) -> std::result::Result<Self, D::Error> {
            struct Bytes;
            impl de::Visitor<'_> for Bytes {
                type Value = Units;
                fn expecting(&self, out: &mut fmt::Formatter<'_>) -> fmt::Result {
                    out.write_str("a JSON string")
                }
                fn visit_bytes<E: de::Error>(self, bytes: &[u8]) -> std::result::Result<Units, E> {
                    let (mut output, mut start, mut i) = (Vec::new(), 0, 0);
                    while i + 2 < bytes.len() {
                        if bytes[i] == 0xed && (0xa0..=0xbf).contains(&bytes[i + 1]) {
                            output.extend(
                                std::str::from_utf8(&bytes[start..i])
                                    .map_err(E::custom)?
                                    .encode_utf16(),
                            );
                            output.push(
                                0xd000
                                    | (u16::from(bytes[i + 1] & 63) << 6)
                                    | u16::from(bytes[i + 2] & 63),
                            );
                            i += 3;
                            start = i;
                        } else {
                            i += 1;
                        }
                    }
                    output.extend(
                        std::str::from_utf8(&bytes[start..])
                            .map_err(E::custom)?
                            .encode_utf16(),
                    );
                    Ok(Units(output))
                }
            }
            input.deserialize_bytes(Bytes)
        }
    }
    if !value.starts_with('"') {
        return None;
    }
    serde_json::from_str::<Units>(value)
        .ok()
        .map(|value| value.0)
}
