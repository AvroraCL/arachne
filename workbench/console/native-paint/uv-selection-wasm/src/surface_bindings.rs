//! Validate retained projection surfaces without reserializing modeling history.

use super::model_state;
use crate::file_hash::digest_hex;
use indexmap::IndexMap;
use serde::Deserialize;
use serde_json::value::RawValue;
use sha2::{Digest, Sha256};

const LIMIT: usize = 6 * 1024 * 1024;
const INVALID_TABLE: &str = "绘制表面版本超出工程限制";
const INVALID_ORIGINAL: &str = "原始绘制表面无效";
const INVALID_FINGERPRINT: &str = "绘制表面指纹不一致";
const INVALID_REFERENCE: &str = "绘制表面版本不存在或不适用于此内容";

#[derive(Deserialize)]
struct History<'a> {
    #[serde(borrow)]
    steps: Vec<&'a RawValue>,
}

fn digest_key(key: &str) -> bool {
    key.len() == 64
        && key
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

fn check_history(key: &str, raw: &[u8]) -> Result<(), &'static str> {
    if !model_state::validate(raw, false) {
        return Err(model_state::INVALID);
    }
    let history: History = serde_json::from_slice(raw).map_err(|_| model_state::INVALID)?;
    let matches = if history.steps.is_empty() {
        key == "original"
    } else {
        // Hash the original JSON.stringify bytes, including saved field order.
        digest_key(key) && digest_hex(Sha256::digest(raw)) == key
    };
    matches.then_some(()).ok_or(INVALID_FINGERPRINT)
}

pub(super) fn validate(bindings: &[u8], references: &[u8]) -> Result<(), &'static str> {
    if bindings.len() > LIMIT {
        return Err(INVALID_TABLE);
    }
    let bindings: IndexMap<String, &RawValue> =
        serde_json::from_slice(bindings).map_err(|_| INVALID_TABLE)?;
    for (key, state) in &bindings {
        if state.get() == "null" {
            if key != "original" && !digest_key(key) {
                return Err(INVALID_ORIGINAL);
            }
        } else {
            check_history(key, state.get().as_bytes())?;
        }
    }
    let references: Vec<(bool, &RawValue)> =
        serde_json::from_slice(references).map_err(|_| INVALID_REFERENCE)?;
    for (allowed, value) in references {
        if !allowed
            || !serde_json::from_str::<String>(value.get())
                .is_ok_and(|key| bindings.contains_key(&key))
        {
            return Err(INVALID_REFERENCE);
        }
    }
    Ok(())
}
