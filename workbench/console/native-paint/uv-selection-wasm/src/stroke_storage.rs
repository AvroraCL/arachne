//! Validate stroke storage without passing compressed or expanded samples to WASM.
use crate::{
    model_state::hex,
    stroke_format::{MAX_ENCODED, MAX_STROKES},
};
use serde::Deserialize;
use serde_json::{json, Value};
use std::collections::HashSet;

const BLOCK: &str = "笔触压实块无效";
const MATERIAL_PENDING: &str = "待压实的材质笔触过多，请分批保存";
const IMAGE_PENDING: &str = "待压实的图像笔触过多，请分批保存";

pub(crate) type Group = (bool, Vec<Value>);

pub(super) fn block(header: &Value, mask: bool, spatial: bool) -> Result<(), &'static str> {
    let fields = header["fields"].as_array().ok_or(BLOCK)?;
    let count = header["count"]
        .as_u64()
        .filter(|count| (1..=MAX_STROKES as u64).contains(count))
        .ok_or(BLOCK)?;
    if fields.iter().any(|key| {
        !matches!(
            key.as_str(),
            Some("strokeBlock" | "count" | "bindings" | "inverted")
        )
    }) || !fields.iter().any(|field| field == "strokeBlock")
        || !header["length"]
            .as_u64()
            .is_some_and(|length| (1..=MAX_ENCODED as u64).contains(&length))
        || header
            .get("inverted")
            .is_some_and(|inverted| !mask || inverted != true)
    {
        return Err(BLOCK);
    }
    if let Some(bindings) = header.get("bindings") {
        let bindings = bindings
            .as_array()
            .filter(|bindings| spatial && !bindings.is_empty() && bindings.len() as u64 <= count)
            .ok_or(BLOCK)?;
        let mut seen = HashSet::with_capacity(bindings.len());
        for binding in bindings {
            let key = binding
                .as_str()
                .filter(|key| *key == "original" || hex(key, 64))
                .ok_or(BLOCK)?;
            if !seen.insert(key) {
                return Err(BLOCK);
            }
        }
    }
    Ok(())
}

pub(crate) fn validate(
    groups: &[Group],
    spatial: bool,
    check_pending: bool,
) -> Result<(), &'static str> {
    let mut pending = 0u64;
    for (mask, entries) in groups {
        for entry in entries {
            if let Some([stamps, mirror]) = entry.as_array().map(Vec::as_slice) {
                if check_pending {
                    let stamps = stamps.as_u64().ok_or(if spatial {
                        MATERIAL_PENDING
                    } else {
                        IMAGE_PENDING
                    })?;
                    let count = stamps.saturating_mul(1 + u64::from(spatial && mirror == true));
                    pending = pending.saturating_add(count);
                }
            } else {
                block(entry, *mask, spatial)?;
            }
        }
    }
    if spatial && pending > 120_000 {
        return Err(MATERIAL_PENDING);
    }
    if !spatial && pending > 60_000 {
        return Err(IMAGE_PENDING);
    }
    Ok(())
}

pub(super) fn process(bytes: &[u8]) -> Value {
    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct Request {
        groups: Vec<Group>,
        spatial: bool,
        check_pending: bool,
    }
    match serde_json::from_slice::<Request>(bytes)
        .map_err(|_| BLOCK)
        .and_then(|input| validate(&input.groups, input.spatial, input.check_pending))
    {
        Ok(()) => Value::Null,
        Err(error) => json!({ "error": error }),
    }
}
