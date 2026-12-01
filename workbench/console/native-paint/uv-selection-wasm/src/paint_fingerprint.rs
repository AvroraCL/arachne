//! Hash the exact persisted material and bake inputs used by existing caches.

use crate::file_hash::digest_hex;
use indexmap::IndexMap;
use serde::Deserialize;
use serde_json::{json, value::RawValue, Value};
use sha2::{Digest, Sha256};

const BAKE_EXCLUDED: &[&str] = &[
    "objectNames",
    "sceneCursor",
    "renderBookmarks",
    "renderCamera",
    "renderAppearance",
    "renderLighting",
    "renderOptics",
    "renderPreset",
    "renderRegion",
    "renderVisibility",
    "sourceMaterials",
    "textureSets",
];

// The host serializes the individual values in project order. Borrow those bytes
// so caches retain the existing JSON number spelling, key order and escapes.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", rename_all_fields = "camelCase")]
enum Request<'a> {
    Material {
        #[serde(borrow)]
        output: &'a RawValue,
        fills: &'a RawValue,
        bindings: &'a RawValue,
        image_documents: Option<&'a RawValue>,
    },
    Bake {
        #[serde(borrow)]
        worker: &'a RawValue,
        binding: &'a RawValue,
        paint: IndexMap<String, &'a RawValue>,
    },
    Binding {
        #[serde(borrow)]
        base: &'a RawValue,
        model: &'a RawValue,
    },
}

fn hash_parts(input: &[&str]) -> String {
    let mut hash = Sha256::new();
    for piece in input {
        hash.update(piece.as_bytes());
    }
    digest_hex(hash.finalize())
}

fn bake(worker: &RawValue, binding: &RawValue, paint: IndexMap<String, &RawValue>) -> String {
    let mut hash = Sha256::new();
    for piece in ["[", worker.get(), ",", binding.get(), ",{"] {
        hash.update(piece.as_bytes());
    }
    let mut first = true;
    for (key, value) in paint {
        if BAKE_EXCLUDED.contains(&key.as_str()) {
            continue;
        }
        if !first {
            hash.update(b",");
        }
        first = false;
        hash.update(serde_json::to_vec(&key).expect("JSON string is serializable"));
        hash.update(b":");
        hash.update(value.get().as_bytes());
    }
    hash.update(b"}]");
    digest_hex(hash.finalize())
}

pub(super) fn process(bytes: &[u8]) -> Value {
    match serde_json::from_slice::<Request<'_>>(bytes) {
        Ok(Request::Material {
            output,
            fills,
            bindings,
            image_documents,
        }) => {
            let output = output.get();
            let fills = fills.get();
            let bindings = bindings.get();
            let digest = if let Some(documents) = image_documents {
                hash_parts(&[
                    "{\"output\":",
                    output,
                    ",\"fills\":",
                    fills,
                    ",\"bindings\":",
                    bindings,
                    ",\"imageDocuments\":",
                    documents.get(),
                    "}",
                ])
            } else if fills != "{}" {
                hash_parts(&["{\"output\":", output, ",\"fills\":", fills, "}"])
            } else if output != "null" {
                hash_parts(&[output])
            } else {
                return Value::Null;
            };
            json!(digest)
        }
        Ok(Request::Bake {
            worker,
            binding,
            paint,
        }) => json!(bake(worker, binding, paint)),
        Ok(Request::Binding { base, model }) => {
            json!(hash_parts(&["[", base.get(), ",", model.get(), "]"]))
        }
        Err(_) => json!({"error": "涂装缓存指纹输入无效"}),
    }
}
