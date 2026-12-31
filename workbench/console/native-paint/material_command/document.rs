//! Load only the data consumed by a material query. Edits still patch the
//! complete original snapshot and verify the complete paint tree afterwards.
use super::{Error, Value};
use indexmap::IndexMap;
use serde_json::{value::RawValue, Map};
use sha2::{Digest, Sha256};
use std::{collections::BTreeMap, path::Path};

type Fields<'a> = IndexMap<String, &'a RawValue>;

#[derive(Clone, Copy, PartialEq)]
pub(super) enum Mode {
    Inventory,
    Edit,
    Verify,
}

pub(super) struct MaterialDocument {
    pub value: Value,
    pub source: Option<Box<RawValue>>,
    // Only changed layers need value-level comparison. Other top-level paint
    // fields must survive byte for byte, including unknown future extensions.
    pub untouched: BTreeMap<String, [u8; 32]>,
}

fn project(fields: Fields<'_>, mode: Mode) -> serde_json::Result<MaterialDocument> {
    let mut untouched = BTreeMap::new();
    let mut selected = Map::new();
    for key in ["name", "workflowType", "source", "revision"] {
        if let Some(raw) = fields.get(key) {
            selected.insert(key.to_owned(), serde_json::from_str(raw.get())?);
        }
    }
    if let Some(paint) = fields.get("paint") {
        let value = if paint.get().starts_with('{') {
            let entries: Fields = serde_json::from_str(paint.get())?;
            let mut selected = Map::new();
            for (key, raw) in entries {
                if matches!(key.as_str(), "layers" | "textureSets" | "assets") {
                    selected.insert(key, serde_json::from_str(raw.get())?);
                } else if mode != Mode::Inventory {
                    // The patcher writes these RawValues verbatim. Fingerprint
                    // both reads independently without decoding an entire clip
                    // or retaining an extra in-memory copy of the panorama.
                    untouched.insert(key, Sha256::digest(raw.get().as_bytes()).into());
                }
            }
            Value::Object(selected)
        } else {
            serde_json::from_str(paint.get())?
        };
        selected.insert("paint".into(), value);
    }
    Ok(MaterialDocument {
        untouched,
        value: Value::Object(selected),
        source: if mode == Mode::Edit {
            Some(serde_json::value::to_raw_value(&fields)?)
        } else {
            None
        },
    })
}

pub(super) fn read(
    root: &Path,
    id: &str,
    layout: &RawValue,
    mode: Mode,
) -> Result<MaterialDocument, Error> {
    let result =
        arachne_project_transaction::inspect_registered_project(root, id, layout, |fields| {
            project(fields, mode)
        })
        .map_err(Error::io)?;
    match result {
        Ok(value) => value.map_err(Error::io),
        Err(_) if mode == Mode::Verify => Err(Error::new("verification_failed", "回读工程失败")),
        Err(reason) => Err(Error::new(
            if reason == "missing" {
                "not_found"
            } else {
                "invalid_project"
            },
            format!("无法打开工程 {id}（{reason}）"),
        )),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn queries_keep_all_layer_references_but_never_write_a_projection() {
        let source = r#"{"name":"M","revision":2,"paint":{"textureSets":{"B":{"layers":[{"id":"2"}]}},"assets":{"0":{"name":"decal"}},"layers":[{"mask":"0"}],"animation":{"fps":2.40e1},"renderLighting":{"world":{"hdr":"data"}}},"future":[3.140]}"#;
        let read = |mode| project(serde_json::from_str(source).unwrap(), mode).unwrap();
        let query = read(Mode::Inventory);
        let edit = read(Mode::Edit);
        let saved = read(Mode::Verify);
        assert!(query.source.is_none() && saved.source.is_none());
        assert_eq!(edit.source.unwrap().get(), source);
        assert_eq!(edit.value["paint"], saved.value["paint"]);
        assert_eq!(edit.untouched, saved.untouched);
        assert!(query.untouched.is_empty());
        for changed in [
            source.replace("2.40e1", "24"),
            source.replace("data", "DATA"),
            source.replace("animation", "newField"),
        ] {
            let saved = project(serde_json::from_str(&changed).unwrap(), Mode::Verify).unwrap();
            assert_eq!(edit.value["paint"], saved.value["paint"]);
            assert_ne!(edit.untouched, saved.untouched);
        }
        for key in ["animation", "renderLighting"] {
            assert!(query.value["paint"].get(key).is_none());
        }
        for key in ["layers", "textureSets", "assets"] {
            assert_eq!(query.value["paint"][key], edit.value["paint"][key]);
        }
    }
}
