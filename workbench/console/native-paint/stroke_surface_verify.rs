//! Validate immutable stroke payloads independently of the workbench's
//! compression and registration code. Rebinding may change gzip bytes and the
//! surface key, but must not alter a stamp, a parameter or a mask flag.
use crate::{file_hash::valid_sha256, stroke_payload};
use indexmap::IndexMap;
use serde::Deserialize;
use serde_json::{json, value::RawValue, Value};

const INVALID: &str = "工程回读的表面笔触与原稿不一致";

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Block<'a> {
    stroke_block: &'a str,
    count: usize,
    bindings: Vec<String>,
    inverted: Option<bool>,
}

impl Block<'_> {
    fn bytes(&self) -> Option<Vec<u8>> {
        stroke_payload::decode(self.stroke_block.as_bytes(), self.count, &self.bindings)
    }
}

type Stroke<'a> = IndexMap<String, &'a RawValue>;

fn same_payload(before: &Value, after: &Value, sha: &str) -> Option<bool> {
    if before.get("inverted") != after.get("inverted") {
        return None;
    }
    let src = Block::deserialize(before).ok()?;
    let dst = Block::deserialize(after).ok()?;
    if src.inverted != dst.inverted || src.count != dst.count {
        return None;
    }
    let a = src.bytes()?;
    let b = dst.bytes()?;
    let strokes: Vec<Stroke> = serde_json::from_slice(&a).ok()?;
    let updates: Vec<Stroke> = serde_json::from_slice(&b).ok()?;
    Some(strokes.iter().zip(updates).all(|(stroke, update)| {
        stroke.len() == update.len()
            && stroke.iter().all(|(key, field)| {
                let Some(actual) = update.get(key) else {
                    return false;
                };
                if key == "surfaceBinding"
                    && serde_json::from_str::<String>(field.get()).is_ok_and(|v| v == "original")
                {
                    serde_json::from_str::<String>(actual.get()).is_ok_and(|v| v == sha)
                } else {
                    field.get() == actual.get()
                }
            })
    }))
}

fn pin(item: &mut Value, sha: &str) {
    if item["surfaceBinding"] == "original" {
        item["surfaceBinding"] = json!(sha);
    }
}

fn pin_stack(stack: &mut Value, actual: &Value, sha: &str) -> Result<(), &'static str> {
    let Some(layers) = stack.get_mut("layers").and_then(Value::as_array_mut) else {
        return Ok(());
    };
    for (i, layer) in layers.iter_mut().enumerate() {
        pin(layer, sha);
        for key in ["strokes", "maskStrokes"] {
            let Some(strokes) = layer.get_mut(key).and_then(Value::as_array_mut) else {
                continue;
            };
            for (j, stroke) in strokes.iter_mut().enumerate() {
                if stroke.get("strokeBlock").is_some()
                    && stroke["bindings"]
                        .as_array()
                        .is_some_and(|keys| keys.iter().any(|v| v == "original"))
                {
                    let block = &actual["layers"][i][key][j];
                    if same_payload(stroke, block, sha) != Some(true) {
                        return Err(INVALID);
                    }
                    *stroke = block.clone();
                } else {
                    pin(stroke, sha);
                }
            }
        }
    }
    Ok(())
}

/// Update only the expected original-space references before comparing the
/// complete paint trees. The caller must independently verify the source SHA.
pub fn pin_verified_surfaces(
    expected: &mut Value,
    actual: &Value,
    sha: &str,
) -> Result<(), &'static str> {
    if !valid_sha256(sha) {
        return Err(INVALID);
    }
    let bindings = expected
        .get_mut("surfaceBindings")
        .and_then(Value::as_object_mut)
        .ok_or(INVALID)?;
    if bindings.remove("original") != Some(Value::Null)
        || bindings.get(sha).is_some_and(|value| !value.is_null())
    {
        return Err(INVALID);
    }
    bindings.insert(sha.to_owned(), Value::Null);
    if let Some(materials) = expected
        .get_mut("sourceMaterials")
        .and_then(Value::as_object_mut)
    {
        for material in materials.values_mut() {
            if let Some(mark) = material.get_mut("mark") {
                pin(mark, sha);
            }
        }
    }
    pin_stack(expected, actual, sha)?;
    if let Some(sets) = expected
        .get_mut("textureSets")
        .and_then(Value::as_object_mut)
    {
        for (name, stack) in sets {
            pin_stack(stack, &actual["textureSets"][name], sha)?;
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use base64::{engine::general_purpose::STANDARD, Engine};
    use flate2::{write::GzEncoder, Compression};
    use std::io::Write;

    fn block(key: &str, value: f64) -> Value {
        let stroke = json!({"surfaceBinding":key,"value":value,"stamps":[[0.2,0.1,0.0,1,0,0]]});
        let mut zipped = GzEncoder::new(Vec::new(), Compression::fast());
        zipped
            .write_all(&serde_json::to_vec(&[stroke]).unwrap())
            .unwrap();
        json!({"strokeBlock":STANDARD.encode(zipped.finish().unwrap()),"count":1,"bindings":[key],"inverted":true})
    }

    #[test]
    fn permits_only_the_recorded_surface_key_change() {
        let sha = "f".repeat(64);
        let old = block("original", 0.6);
        let new = block(&sha, 0.6);
        assert_eq!(same_payload(&old, &new, &sha), Some(true));
        for bad in [old.clone(), block(&sha, 0.61), block(&"a".repeat(64), 0.6)] {
            assert_ne!(same_payload(&old, &bad, &sha), Some(true));
        }
        for (key, value) in [
            ("inverted", json!(false)),
            ("bindings", json!(["original"])),
            ("count", json!(2)),
            ("strokeBlock", json!("bad")),
            ("extra", json!(true)),
        ] {
            let mut bad = new.clone();
            bad[key] = value;
            assert_ne!(same_payload(&old, &bad, &sha), Some(true));
        }
    }

    #[test]
    fn verifies_nested_materials_without_rewriting_arbitrary_keys() {
        let sha = "4".repeat(64);
        let paint = |key: &str| {
            json!({
                "surfaceBindings":{(key):null},
                "layers":[{"surfaceBinding":key,"name":"original","strokes":[{"surfaceBinding":key}]}],
                "textureSets":{"Tint":{"layers":[{"maskStrokes":[block(key,0.8)]}]}},
                "sourceMaterials":{"Cap":{"mark":{"surfaceBinding":key}}}
            })
        };
        let mut expected = paint("original");
        let actual = paint(&sha);
        pin_verified_surfaces(&mut expected, &actual, &sha).unwrap();
        assert_eq!(expected, actual);
    }
}
