//! Pin original-space stroke blocks to the former model before GLB replacement.

use super::{decode_block, encode_block, Block, MAX_ENCODED, MAX_STROKES};
use crate::model_history_digest::fingerprint;
use indexmap::IndexMap;
use serde::{Deserialize, Deserializer, Serialize};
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
#[serde(rename_all = "camelCase")]
struct Authored<'a> {
    surface_binding: Option<&'a RawValue>,
    #[serde(default, borrow, deserialize_with = "present")]
    stroke_block: Option<&'a RawValue>,
    #[serde(default, borrow)]
    bindings: Option<Vec<&'a RawValue>>,
}

fn present<'de, D: Deserializer<'de>>(input: D) -> Result<Option<&'de RawValue>, D::Error> {
    <&RawValue>::deserialize(input).map(Some)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Layer<'a> {
    surface_binding: Option<&'a RawValue>,
    #[serde(default, borrow)]
    strokes: Option<Vec<&'a RawValue>>,
    #[serde(default, borrow)]
    mask_strokes: Option<Vec<&'a RawValue>>,
}

#[derive(Deserialize)]
struct Stack<'a> {
    #[serde(borrow)]
    layers: Vec<Layer<'a>>,
}

#[derive(Deserialize)]
struct Material<'a> {
    #[serde(borrow)]
    mark: Option<Authored<'a>>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Request<'a> {
    sha: &'a str,
    #[serde(borrow)]
    layers: Vec<Layer<'a>>,
    #[serde(borrow)]
    source_materials: Option<IndexMap<String, Material<'a>>>,
    #[serde(borrow)]
    texture_sets: Option<IndexMap<String, Stack<'a>>>,
}

#[derive(Clone, Serialize)]
#[serde(untagged)]
enum Path {
    Field(String),
    Index(usize),
}

impl From<&str> for Path {
    fn from(key: &str) -> Self {
        Self::Field(key.to_owned())
    }
}

#[derive(Serialize)]
#[serde(untagged)]
enum Updated<'a> {
    Key(&'a str),
    Block(Block),
}

fn digest(value: &str) -> bool {
    value.len() == 64
        && value
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

fn rebind<'a>(
    input: &RawValue,
    mask: bool,
    replacement: impl Fn(&str) -> Option<&'a RawValue>,
) -> Result<Block, &'static str> {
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
            if let Some(next) = serde_json::from_str::<String>(binding.get())
                .ok()
                .and_then(|key| replacement(&key))
            {
                *binding = next;
            }
        }
    }
    let json = serde_json::to_vec(&strokes).map_err(|_| ENCODE)?;
    let mut rebound = encode_block(&json).ok_or(ENCODE)?;
    rebound.inverted = block.inverted;
    Ok(rebound)
}

fn original(binding: &RawValue) -> bool {
    serde_json::from_str::<String>(binding.get()).is_ok_and(|key| key == ORIGINAL)
}

fn pin_original<'a>(
    updates: &mut Vec<(Vec<Path>, Updated<'a>)>,
    path: &[Path],
    binding: Option<&RawValue>,
    sha: &'a str,
) {
    if binding.is_some_and(original) {
        let mut field = path.to_vec();
        field.push("surfaceBinding".into());
        updates.push((field, Updated::Key(sha)));
    }
}

fn pin_stack<'a>(
    updates: &mut Vec<(Vec<Path>, Updated<'a>)>,
    prefix: &[Path],
    layers: Vec<Layer<'a>>,
    sha: &'a str,
    replacement: &RawValue,
) -> Result<(), &'static str> {
    for (index, layer) in layers.into_iter().enumerate() {
        let mut path = prefix.to_vec();
        path.push(Path::Index(index));
        pin_original(updates, &path, layer.surface_binding, sha);
        for (field, list, mask) in [
            ("strokes", layer.strokes, false),
            ("maskStrokes", layer.mask_strokes, true),
        ] {
            let Some(strokes) = list else { continue };
            path.push(field.into());
            for (index, stroke) in strokes.into_iter().enumerate() {
                let authored: Authored<'_> =
                    serde_json::from_str(stroke.get()).map_err(|_| INVALID)?;
                path.push(Path::Index(index));
                if authored.stroke_block.is_some()
                    && authored
                        .bindings
                        .iter()
                        .flatten()
                        .any(|binding| original(binding))
                {
                    let block =
                        rebind(stroke, mask, |key| (key == ORIGINAL).then_some(replacement))?;
                    updates.push((path.clone(), Updated::Block(block)));
                } else {
                    pin_original(updates, &path, authored.surface_binding, sha);
                }
                path.pop();
            }
            path.pop();
        }
    }
    Ok(())
}

fn edits(input: &[u8]) -> Result<Vec<(Vec<Path>, Updated<'_>)>, &'static str> {
    let request: Request = serde_json::from_slice(input).map_err(|_| INVALID)?;
    if !digest(request.sha) {
        return Err(INVALID);
    }
    let replacement = to_raw_value(request.sha).map_err(|_| INVALID)?;
    let mut updates = Vec::new();
    for (name, material) in request.source_materials.into_iter().flatten() {
        if let Some(mark) = material.mark {
            pin_original(
                &mut updates,
                &["sourceMaterials".into(), Path::Field(name), "mark".into()],
                mark.surface_binding,
                request.sha,
            );
        }
    }
    pin_stack(
        &mut updates,
        &["layers".into()],
        request.layers,
        request.sha,
        &replacement,
    )?;
    for (name, stack) in request.texture_sets.into_iter().flatten() {
        pin_stack(
            &mut updates,
            &["textureSets".into(), Path::Field(name), "layers".into()],
            stack.layers,
            request.sha,
            &replacement,
        )?;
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

type Record = IndexMap<String, Box<RawValue>>;
const INVALID_BINDING: &str = "绘制表面版本不存在或不适用于此内容";

#[derive(Deserialize)]
struct Migration {
    paint: Record,
    bindings: Record,
}

fn migrate_node(node: &mut Record, lookup: &Record) -> Result<(), &'static str> {
    if let Some(binding) = node.get_mut("surfaceBinding") {
        let old: String = serde_json::from_str(binding.get()).map_err(|_| INVALID_BINDING)?;
        *binding = lookup.get(&old).ok_or(INVALID_BINDING)?.clone();
    }
    Ok(())
}

fn migrate_layers(raw_layers: &mut Box<RawValue>, lookup: &Record) -> Result<(), &'static str> {
    let mut layers: Vec<Record> =
        serde_json::from_str(raw_layers.get()).map_err(|_| INVALID_BINDING)?;
    for layer in &mut layers {
        migrate_node(layer, lookup)?;
        for field in ["strokes", "maskStrokes"] {
            let Some(raw) = layer.get_mut(field).filter(|raw| raw.get() != "null") else {
                continue;
            };
            let mut items: Vec<Box<RawValue>> =
                serde_json::from_str(raw.get()).map_err(|_| INVALID_BINDING)?;
            for item in &mut items {
                let mut record: Record =
                    serde_json::from_str(item.get()).map_err(|_| INVALID_BINDING)?;
                if record.contains_key("strokeBlock") {
                    let block: Block = serde_json::from_str(item.get()).map_err(|_| INVALID)?;
                    if !block.bindings.is_empty() {
                        if block.bindings.iter().any(|key| !lookup.contains_key(key)) {
                            return Err(INVALID_BINDING);
                        }
                        let result = rebind(item, field == "maskStrokes", |key| {
                            lookup.get(key).map(Box::as_ref)
                        })?;
                        *item = to_raw_value(&result).map_err(|_| ENCODE)?;
                    }
                } else if record.contains_key("surfaceBinding") {
                    migrate_node(&mut record, lookup)?;
                    *item = to_raw_value(&record).map_err(|_| INVALID_BINDING)?;
                }
            }
            *raw = to_raw_value(&items).map_err(|_| INVALID_BINDING)?;
        }
    }
    *raw_layers = to_raw_value(&layers).map_err(|_| INVALID_BINDING)?;
    Ok(())
}

fn migration_paint(input: &[u8]) -> Result<Record, &'static str> {
    let Migration {
        mut paint,
        bindings,
    } = serde_json::from_slice(input).map_err(|_| INVALID_BINDING)?;
    let mut lookup = Record::new();
    let mut table = Record::new();
    for (old, state) in bindings {
        let new = fingerprint(state.get().as_bytes())
            .map_err(|_| INVALID_BINDING)?
            .unwrap_or_else(|| ORIGINAL.into());
        lookup.insert(old, to_raw_value(&new).map_err(|_| INVALID_BINDING)?);
        table.insert(new, state);
    }
    if let Some(raw) = paint
        .get_mut("sourceMaterials")
        .filter(|raw| raw.get() != "null")
    {
        let mut materials: IndexMap<String, Record> =
            serde_json::from_str(raw.get()).map_err(|_| INVALID_BINDING)?;
        for factors in materials.values_mut() {
            if let Some(raw_mark) = factors.get_mut("mark").filter(|mark| mark.get() != "null") {
                let mut mark: Record =
                    serde_json::from_str(raw_mark.get()).map_err(|_| INVALID_BINDING)?;
                migrate_node(&mut mark, &lookup)?;
                *raw_mark = to_raw_value(&mark).map_err(|_| INVALID_BINDING)?;
            }
        }
        *raw = to_raw_value(&materials).map_err(|_| INVALID_BINDING)?;
    }
    migrate_layers(paint.get_mut("layers").ok_or(INVALID_BINDING)?, &lookup)?;
    if let Some(raw) = paint
        .get_mut("textureSets")
        .filter(|raw| raw.get() != "null")
    {
        let mut sets: IndexMap<String, Record> =
            serde_json::from_str(raw.get()).map_err(|_| INVALID_BINDING)?;
        for stack in sets.values_mut() {
            migrate_layers(stack.get_mut("layers").ok_or(INVALID_BINDING)?, &lookup)?;
        }
        *raw = to_raw_value(&sets).map_err(|_| INVALID_BINDING)?;
    }
    paint.insert(
        "surfaceBindings".into(),
        to_raw_value(&table).map_err(|_| INVALID_BINDING)?,
    );
    Ok(paint)
}

pub(super) fn migrate(input: &[u8]) -> Vec<u8> {
    match migration_paint(input) {
        Ok(paint) => serde_json::to_vec(&paint),
        Err(ENCODE) => serde_json::to_vec(&json!({ "error": ENCODE, "status": 503 })),
        Err(error) => serde_json::to_vec(&json!({ "error": error })),
    }
    .expect("surface migration reply is JSON")
}
