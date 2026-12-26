//! Layer thumbnail identity, pixel cache indexing and request retry policy.

use crate::file_hash::digest_hex;
use indexmap::IndexMap;
use serde::Deserialize;
use serde_json::{json, value::RawValue, Value};
use sha2::{Digest, Sha256};
use std::{cell::RefCell, collections::HashMap};

mod material;

const CAPACITY: usize = 128;
const RETRY_MS: [u32; 8] = [150, 300, 600, 1200, 2400, 4000, 4000, 4000];
const MASK_FIELDS: &[&str] = &[
    "maskBase",
    "maskStrokes",
    "maskGradient",
    "maskRaster",
    "maskDensity",
    "maskFeather",
    "maskTransform",
    "maskWarpSteps",
];
const PAINT_FIELDS: &[&str] = &[
    "kind",
    "styles",
    "edgeDecontaminate",
    "visible",
    "opacity",
    "raster",
    "cloneSources",
    "strokes",
    "gradient",
    "gradientTransform",
];
const PLACEMENT_FIELDS: &[&str] = &[
    "asset", "shape", "x", "y", "scale", "rotation", "stretch", "warp",
];
const STROKE_SOURCES: &[&str] = &["selectionSources", "brushSources"];

thread_local! {
    // The browser keeps ImageData by content key. Only identity and recency live here.
    static CACHE: RefCell<IndexMap<String, String>> = RefCell::default();
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", rename_all_fields = "camelCase")]
enum Request<'a> {
    Material(#[serde(borrow)] material::Request<'a>),
    Plan {
        project_id: &'a str,
        document_id: &'a str,
        layer_id: &'a str,
        revision: u64,
        mask: bool,
        color_space: Option<&'a str>,
        display_space: &'a str,
        #[serde(borrow)]
        geometry: Option<&'a RawValue>,
        layer: HashMap<String, &'a RawValue>,
    },
    Lookup {
        slot: String,
        key: &'a str,
    },
    Store {
        slot: String,
        key: String,
    },
    Response {
        status: u16,
        revision_changed: bool,
    },
    Retry {
        attempt: usize,
        jitter: f64,
    },
}

fn hash_part(hash: &mut Sha256, part: &str) {
    hash.update((part.len() as u64).to_le_bytes());
    hash.update(part.as_bytes());
}

fn response_action(status: u16, revision_changed: bool) -> &'static str {
    match status {
        204 if revision_changed => "resubmit",
        204 => "drop",
        503 => "retry",
        200..=299 => "read",
        _ => "drop",
    }
}

pub(super) fn process(bytes: &[u8]) -> Value {
    let Ok(request) = serde_json::from_slice::<Request<'_>>(bytes) else {
        return json!({"error": "图层缩略图参数无效"});
    };
    match request {
        Request::Material(request) => material::process(request),
        Request::Plan {
            project_id,
            document_id,
            layer_id,
            revision,
            mask,
            color_space,
            display_space,
            geometry,
            layer,
        } => {
            let slot = json!([project_id, document_id, layer_id, mask]).to_string();
            let field = |name: &str| layer.get(name).map_or("null", |value| value.get());
            let mut hash = Sha256::new();
            for part in [
                slot.as_str(),
                color_space.unwrap_or(""),
                display_space,
                geometry.map_or("null", RawValue::get),
            ] {
                hash_part(&mut hash, part);
            }
            let mut add_fields = |fields: &[&str]| {
                for name in fields {
                    hash_part(&mut hash, field(name));
                }
            };
            if !mask {
                add_fields(PAINT_FIELDS);
                if matches!(field("kind"), "\"image\"" | "\"shape\"") {
                    add_fields(PLACEMENT_FIELDS);
                }
            }
            if mask || field("maskEnabled") == "true" {
                add_fields(MASK_FIELDS);
            }
            add_fields(STROKE_SOURCES);
            if !mask && field("embedded") != "null" {
                hash_part(&mut hash, field("embedded"));
                hash.update(revision.to_le_bytes());
            }
            json!({ "slot": slot, "key": digest_hex(hash.finalize()) })
        }
        Request::Lookup { slot, key } => CACHE.with_borrow_mut(|cache| {
            if let Some((index, _, stored)) = cache.get_full(&slot) {
                if stored == key {
                    cache.move_index(index, cache.len() - 1);
                    return json!(true);
                }
            }
            json!(false)
        }),
        Request::Store { slot, key } => CACHE.with_borrow_mut(|cache| {
            let replaced = cache
                .shift_remove(&slot)
                .filter(|previous| previous != &key);
            cache.insert(slot, key);
            let retired = if cache.len() > CAPACITY {
                cache.shift_remove_index(0).map(|(_, key)| key)
            } else {
                replaced
            };
            json!(retired)
        }),
        Request::Response {
            status,
            revision_changed,
        } => json!(response_action(status, revision_changed)),
        Request::Retry { attempt, jitter } => json!(RETRY_MS
            .get(attempt)
            .map(|delay| { (f64::from(*delay) * (0.8 + jitter * 0.4)).round() as u32 })),
    }
}
