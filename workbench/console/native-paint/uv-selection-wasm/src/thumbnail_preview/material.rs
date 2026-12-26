use super::{digest_hex, hash_part, CAPACITY};
use crate::material_graph::paint_channels;
use indexmap::{IndexMap, IndexSet};
use serde::{Deserialize, Serialize};
use serde_json::{json, value::RawValue, Value};
use sha2::{Digest, Sha256};
use std::{cell::RefCell, collections::VecDeque};

type Fields<'a> = IndexMap<String, &'a RawValue>;

const MASK_FIELDS: &[&str] = &[
    "kind",
    "mask",
    "maskBase",
    "geometryMask",
    "maskStrokes",
    "maskStrokeOrder",
    "image",
    "projector",
    "space",
    "x",
    "y",
    "scale",
    "rotation",
    "uvScale",
];

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", rename_all_fields = "camelCase")]
pub(super) enum Request<'a> {
    Geometry {
        #[serde(borrow)]
        files: &'a RawValue,
        modeling: Option<&'a RawValue>,
        surface_bindings: Option<&'a RawValue>,
    },
    Plan {
        project: String,
        revision: Option<u64>,
        geometry: &'a str,
        #[serde(borrow)]
        layers: Vec<Fields<'a>>,
        graphs: Fields<'a>,
        targets: Vec<Target>,
        schedule: bool,
    },
    Take {
        allowed: bool,
    },
    Finish {
        key: String,
        result: ResultKind,
    },
    Clear,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Target {
    id: String,
    mask: bool,
    #[serde(skip_serializing)]
    channel: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Item {
    #[serde(flatten)]
    target: Target,
    key: String,
    project: String,
    revision: Option<u64>,
    channel: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) enum ResultKind {
    Ready,
    Paused,
    Discarded,
}

#[derive(Default)]
struct State {
    cached: IndexSet<String>,
    desired: IndexMap<String, Item>,
    queue: VecDeque<String>,
    running: Option<String>,
}

thread_local! {
    static STATE: RefCell<State> = RefCell::default();
}

fn raw<'a>(fields: &'a Fields<'_>, name: &str) -> &'a str {
    fields.get(name).map_or("null", |value| value.get())
}

fn item(
    target: Target,
    layer: &Fields<'_>,
    project: &str,
    geometry: &str,
    revision: Option<u64>,
    graphs: &Fields<'_>,
) -> Item {
    let effects: Vec<Fields<'_>> =
        serde_json::from_str(raw(layer, "maskEffects")).unwrap_or_default();
    let mut hash = Sha256::new();
    for part in [
        project,
        geometry,
        &target.id,
        if target.mask { "mask" } else { "layer" },
    ] {
        hash_part(&mut hash, part);
    }
    if effects
        .iter()
        .any(|effect| matches!(raw(effect,"kind"), "\"anchor\"" | "\"compare\"" | "\"microRelief\""))
        || raw(layer,"blend")=="\"passthrough\"" || raw(layer,"channelBlend").contains("\"passthrough\"")
    {
        hash_part(&mut hash, &revision.unwrap_or_default().to_string());
    }
    let channel = if target.mask {
        for field in MASK_FIELDS {
            hash_part(&mut hash, raw(layer, field));
        }
        for effect in effects {
            hash_part(&mut hash, "effect");
            for (name, value) in effect.into_iter().filter(|(name, _)| name != "id") {
                hash_part(&mut hash, &name);
                hash_part(&mut hash, value.get());
            }
        }
        "color".into()
    } else {
        for (name, value) in layer {
            if !matches!(name.as_str(), "name" | "visible" | "locked" | "parentId") {
                hash_part(&mut hash, name);
                hash_part(&mut hash, value.get());
            }
        }
        if let Ok(material) = serde_json::from_str::<String>(raw(layer, "materialId")) {
            hash_part(&mut hash, raw(graphs, &material));
        }
        let channels: Fields<'_> = serde_json::from_str(raw(layer, "channels")).unwrap_or_default();
        let names = paint_channels();
        let channel = target.channel.as_ref()
            .filter(|key| names.contains_key(*key) && raw(&channels, key) == "true")
            .or_else(|| names.keys().find(|key| raw(&channels, key) == "true"))
            .map_or_else(|| "color".into(), Clone::clone);
        hash_part(&mut hash, &channel);
        if raw(layer, "documentMaps") != "null" {
            hash_part(&mut hash, &revision.unwrap_or_default().to_string());
        }
        channel
    };
    Item {
        target,
        key: digest_hex(hash.finalize()),
        project: project.into(),
        revision,
        channel,
    }
}

pub(super) fn process(request: Request<'_>) -> Value {
    match request {
        Request::Geometry {
            files,
            modeling,
            surface_bindings,
        } => {
            let mut hash = Sha256::new();
            for value in [Some(files), modeling, surface_bindings] {
                hash_part(&mut hash, value.map_or("null", RawValue::get));
            }
            json!(digest_hex(hash.finalize()))
        }
        Request::Plan {
            project,
            revision,
            geometry,
            layers,
            graphs,
            targets,
            schedule,
        } => {
            let layers: IndexMap<String, _> = layers
                .iter()
                .filter_map(|layer| {
                    serde_json::from_str::<String>(raw(layer, "id"))
                        .ok()
                        .map(|id| (id, layer))
                })
                .collect();
            let items: Vec<Item> = targets
                .into_iter()
                .filter_map(|target| {
                    let layer = *layers.get(&target.id)?;
                    Some(item(target, layer, &project, geometry, revision, &graphs))
                })
                .collect();
            STATE.with_borrow_mut(|state| {
                let entries: Vec<_> = items.iter().map(|item| {
                    json!({"id":item.target.id,"mask":item.target.mask,"channel":item.channel,"key":item.key,"ready":state.cached.contains(&item.key)})
                }).collect();
                if schedule {
                    state.desired = items.into_iter().filter(|item| !state.cached.contains(&item.key))
                        .map(|item| (item.key.clone(), item)).collect();
                    state.queue = state.desired.keys().filter(|key| state.running.as_ref() != Some(*key)).cloned().collect();
                }
                let cancel = schedule && state.running.as_ref().is_some_and(|key| !state.desired.contains_key(key));
                json!({"entries":entries,"cancel":cancel})
            })
        }
        Request::Take { allowed } => STATE.with_borrow_mut(|state| {
            if state.running.is_some() || state.queue.is_empty() {
                return Value::Null;
            }
            if !allowed {
                return json!({"wait":true});
            }
            let key = state.queue.pop_front().expect("pending thumbnail");
            let item = &state.desired[&key];
            state.running = Some(key);
            json!({"item":item})
        }),
        Request::Finish { key, result } => STATE.with_borrow_mut(|state| {
            if state.running.as_ref() != Some(&key) {
                return Value::Null;
            }
            state.running = None;
            match result {
                ResultKind::Ready => {
                    state.cached.shift_remove(&key);
                    state.cached.insert(key);
                    if state.cached.len() > CAPACITY {
                        return json!(state.cached.shift_remove_index(0));
                    }
                }
                ResultKind::Paused if state.desired.contains_key(&key) => {
                    state.queue.push_front(key)
                }
                _ => {}
            }
            Value::Null
        }),
        Request::Clear => STATE.with_borrow_mut(|state| {
            state.queue.clear();
            state.desired.clear();
            Value::Null
        }),
    }
}
