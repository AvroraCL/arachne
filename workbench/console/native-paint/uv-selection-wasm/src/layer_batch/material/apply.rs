//! Apply material layer commands without decoding retained stroke payloads.
use super::preset::{duplicate_layer, utf16_json};
use super::{run, EditRequest, ATTRIBUTES};
use crate::{
    layer_batch::{identifier, Error, Request},
    material_graph::valid_paint_channel,
    material_stack::MASK_FIELDS,
};
use indexmap::IndexMap;
use serde::{Deserialize, Serialize};
use serde_json::{value::RawValue, Map, Value};

const INVALID: &str = "材质图层编辑数据无效";
type Fields<'a> = IndexMap<String, &'a RawValue>;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
enum Edit<'a> {
    EffectDrop {
        count: usize,
        source: usize,
        target: usize,
        above: bool,
        copy: bool,
    },
    Duplicate {
        #[serde(borrow)]
        copies: Vec<Copy<'a>>,
        name: Vec<u16>,
    },
    Masks {
        #[serde(borrow)]
        sources: Vec<Option<Fields<'a>>>,
    },
    Properties {
        plan: Box<Request>,
        #[serde(borrow)]
        patch: Option<&'a RawValue>,
        #[serde(default, borrow)]
        current: Fields<'a>,
        #[serde(default, rename = "hasText")]
        has_text: bool,
    },
    Base {
        #[serde(borrow)]
        previous: Option<Fields<'a>>,
        #[serde(borrow)]
        patch: Option<&'a RawValue>,
    },
}

#[derive(Deserialize)]
struct Copy<'a> {
    id: &'a str,
    layer: &'a RawValue,
    name: Option<Vec<u16>>,
    parent: Option<usize>,
    anchors: Vec<(usize, usize)>,
}

#[derive(Serialize)]
struct Mask<'a> {
    remove: Vec<&'static str>,
    patch: Fields<'a>,
}

fn apply(bytes: &[u8]) -> Result<Vec<u8>, Error> {
    let edit: Edit<'_> = serde_json::from_slice(bytes).map_err(|_| INVALID)?;
    match edit {
        Edit::EffectDrop { count, source, target, above, copy } => {
            // Both effect views show the last operation first. Plan in stored order,
            // returning the destination index after removal, or null for a no-op.
            let limit = crate::material_stack::EFFECT_LIMIT;
            let dest = if source >= count || target >= count || count > limit || copy && count == limit {
                None
            } else {
                let gap = target + usize::from(above);
                let index = gap - usize::from(!copy && source < gap);
                (copy || index != source).then_some(index)
            };
            Ok(serde_json::to_vec(&dest).map_err(|_| INVALID)?)
        }
        Edit::Duplicate { copies, name } => {
            let name = utf16_json(&name).map_err(|_| INVALID)?;
            let id_at = |index: usize| copies.get(index).map(|copy| copy.id).ok_or(INVALID);
            let layers: Vec<_> = copies
                .iter()
                .enumerate()
                .map(|(index, copy)| {
                    if !identifier(copy.id) {
                        return Err(INVALID);
                    }
                    let parent = copy.parent.map(id_at).transpose()?;
                    let anchors = copy
                        .anchors
                        .iter()
                        .map(|&(effect, link)| Ok((effect, id_at(link)?)))
                        .collect::<Result<Vec<_>, _>>()?;
                    let extra_name = copy.name.as_deref().map(utf16_json).transpose().map_err(|_| INVALID)?;
                    duplicate_layer(
                        copy.layer,
                        copy.id,
                        parent,
                        anchors,
                        if index == 0 { Some(&name) } else { extra_name.as_deref() },
                    )
                    .map_err(|_| INVALID)
                })
                .collect::<Result<_, _>>()?;
            Ok(serde_json::to_vec(&layers).map_err(|_| INVALID)?)
        }
        Edit::Masks { sources } => {
            let patches: Vec<_> = sources
                .into_iter()
                .map(|source| {
                    let mut patch = source.unwrap_or_default();
                    patch.retain(|key, _| MASK_FIELDS.contains(&key.as_str()));
                    patch.entry("mask".into()).or_insert(RawValue::NULL);
                    let remove = MASK_FIELDS
                        .iter()
                        .copied()
                        .filter(|key| !patch.contains_key(*key))
                        .collect();
                    Mask { remove, patch }
                })
                .collect();
            Ok(serde_json::to_vec(&patches).map_err(|_| INVALID)?)
        }
        Edit::Properties {
            mut plan,
            patch,
            current,
            has_text,
        } => {
            let updating = plan.operation == "materialUpdate";
            let patch: Fields<'_> = match patch {
                Some(patch) => serde_json::from_str(patch.get()).map_err(|_| ATTRIBUTES)?,
                None if !updating => Fields::new(),
                None => return Err(ATTRIBUTES.into()),
            };
            let images = if let Some(image) = patch.get("image").filter(|_| updating) {
                let mut changes = Map::new();
                if let Some(original) = current.get("image") {
                    changes.insert(
                        "before".into(),
                        serde_json::from_str(original.get()).map_err(|_| ATTRIBUTES)?,
                    );
                }
                changes.insert(
                    "after".into(),
                    serde_json::from_str(image.get()).map_err(|_| ATTRIBUTES)?,
                );
                Some(changes)
            } else {
                None
            };
            let placement = plan.material_edit.take().and_then(|edit| edit.placement);
            plan.material_edit = Some(EditRequest {
                keys: Some(patch.keys().cloned().collect()),
                source_id: None,
                copy: None,
                has_text,
                images,
                placement,
            });
            let mut result = run(&plan)?;
            if result.get("lockOwner").is_some() {
                return Ok(serde_json::to_vec(&result).map_err(|_| INVALID)?);
            }
            let serialized;
            let edits = if updating {
                patch
            } else {
                serialized = serde_json::to_vec(&result["layer"]).map_err(|_| INVALID)?;
                let mut layer: Fields<'_> =
                    serde_json::from_slice(&serialized).map_err(|_| INVALID)?;
                layer.extend(patch);
                result.as_object_mut().ok_or(INVALID)?.remove("layer");
                layer
            };
            #[derive(Serialize)]
            struct Applied<'a> {
                plan: Value,
                fields: Fields<'a>,
            }
            Ok(serde_json::to_vec(&Applied {
                plan: result,
                fields: edits,
            })
            .map_err(|_| INVALID)?)
        }
        Edit::Base { previous, patch } => {
            let patch = patch.ok_or(ATTRIBUTES)?;
            let patch: Fields<'_> = serde_json::from_str(patch.get()).map_err(|_| ATTRIBUTES)?;
            if !patch.keys().all(|key| valid_paint_channel(key)) {
                return Err(ATTRIBUTES.into());
            }
            let mut base = previous.unwrap_or_default();
            base.extend(patch);
            Ok(serde_json::to_vec(&base).map_err(|_| INVALID)?)
        }
    }
}

pub(crate) fn process(bytes: &[u8]) -> Vec<u8> {
    apply(bytes).unwrap_or_else(|error| serde_json::to_vec(&error).unwrap())
}
