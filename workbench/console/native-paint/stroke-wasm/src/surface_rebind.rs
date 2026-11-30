//! Pin original-space stroke blocks to the former model before GLB replacement.

use super::{decode_block, encode_block, Block, MAX_ENCODED, MAX_STROKES};
use indexmap::IndexMap;
use serde::Deserialize;
use serde_json::{
    json,
    value::{to_raw_value, RawValue},
};
use std::collections::HashSet;

const ORIGINAL: &str = "original";
const INVALID: &str = "笔触压实块无效";
const DECODE: &str = "无法读取压实笔触，原始工程未修改";
const ENCODE: &str = "笔触压实失败，已保存的绘制未更改。请保留待保存笔触，重试保存。";

#[derive(Deserialize)]
struct Reference<'a> {
    #[serde(borrow)]
    binding: Option<&'a RawValue>,
    #[serde(borrow)]
    block: Option<&'a RawValue>,
    #[serde(default)]
    mask: bool,
}

#[derive(Deserialize)]
struct Request<'a> {
    sha: &'a str,
    #[serde(borrow)]
    items: Vec<Reference<'a>>,
}

fn digest(value: &str) -> bool {
    value.len() == 64
        && value
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

fn rebind(input: &RawValue, mask: bool, replacement: &RawValue) -> Result<Block, &'static str> {
    let fields: IndexMap<String, &RawValue> =
        serde_json::from_str(input.get()).map_err(|_| INVALID)?;
    let block: Block = serde_json::from_str(input.get()).map_err(|_| INVALID)?;
    if fields.keys().any(|name| {
        !matches!(
            name.as_str(),
            "strokeBlock" | "count" | "bindings" | "inverted"
        )
    }) || block.stroke_block.is_empty()
        || block.stroke_block.len() > MAX_ENCODED
        || !(1..=MAX_STROKES).contains(&block.count)
        || block.bindings.is_empty()
        || block.bindings.len() > block.count
        || block.bindings.iter().collect::<HashSet<_>>().len() != block.bindings.len()
        || block
            .bindings
            .iter()
            .any(|key| key != ORIGINAL && !digest(key))
        || fields
            .get("inverted")
            .is_some_and(|value| !mask || value.get() != "true")
    {
        return Err(INVALID);
    }
    let json = decode_block(&block).ok_or(DECODE)?;
    let mut strokes: Vec<IndexMap<String, &RawValue>> =
        serde_json::from_slice(&json).map_err(|_| DECODE)?;
    for stroke in &mut strokes {
        if let Some(binding) = stroke.get_mut("surfaceBinding") {
            if serde_json::from_str::<String>(binding.get()).is_ok_and(|key| key == ORIGINAL) {
                *binding = replacement;
            }
        }
    }
    let json = serde_json::to_vec(&strokes).map_err(|_| ENCODE)?;
    let mut rebound = encode_block(&json).ok_or(ENCODE)?;
    rebound.inverted = block.inverted;
    Ok(rebound)
}

fn edits(input: &[u8]) -> Result<Vec<(usize, Option<Block>)>, &'static str> {
    let request: Request = serde_json::from_slice(input).map_err(|_| INVALID)?;
    if !digest(request.sha) {
        return Err(INVALID);
    }
    let replacement = to_raw_value(request.sha).map_err(|_| INVALID)?;
    let mut updates = Vec::new();
    for (index, item) in request.items.into_iter().enumerate() {
        if let Some(block) = item.block {
            updates.push((index, Some(rebind(block, item.mask, &replacement)?)));
        } else if item.binding.is_some_and(|value| {
            serde_json::from_str::<String>(value.get()).is_ok_and(|key| key == ORIGINAL)
        }) {
            updates.push((index, None));
        }
    }
    Ok(updates)
}

pub(super) fn freeze(input: &[u8]) -> Vec<u8> {
    match edits(input) {
        Ok(edits) => serde_json::to_vec(&edits),
        Err(ENCODE) => serde_json::to_vec(&json!({ "error": ENCODE, "status": 503 })),
        Err(error) => serde_json::to_vec(&json!({ "error": error })),
    }
    .expect("surface rebind reply is JSON")
}
