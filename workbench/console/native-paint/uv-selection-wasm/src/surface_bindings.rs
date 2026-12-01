//! Validate retained projection surfaces without reserializing modeling history.

use super::model_state;
use indexmap::{IndexMap, IndexSet};
use serde::{Deserialize, Deserializer, Serialize};
use serde_json::value::RawValue;

const LIMIT: usize = 6 * 1024 * 1024;
const INVALID_TABLE: &str = "绘制表面版本超出工程限制";
const INVALID_ORIGINAL: &str = "原始绘制表面无效";
const INVALID_FINGERPRINT: &str = "绘制表面指纹不一致";
const INVALID_REFERENCE: &str = "绘制表面版本不存在或不适用于此内容";
const ORIGINAL: &str = "original";
type Bindings<'a> = IndexMap<String, &'a RawValue>;

fn present<'de, D: Deserializer<'de>>(reader: D) -> Result<Option<&'de RawValue>, D::Error> {
    <&RawValue>::deserialize(reader).map(Some)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
enum Kind {
    Mark,
    Layer,
    Stroke,
    Block,
}

#[derive(Deserialize)]
struct Item<'a> {
    kind: Kind,
    #[serde(default, borrow, deserialize_with = "present")]
    binding: Option<&'a RawValue>,
    #[serde(default, borrow)]
    bindings: Vec<&'a RawValue>,
    id: Option<String>,
    #[serde(default)]
    decal: bool,
    #[serde(default)]
    uv: bool,
    #[serde(default)]
    selection: bool,
}

impl Item<'_> {
    fn applies(&self) -> bool {
        match self.kind {
            Kind::Mark | Kind::Block => true,
            Kind::Layer => self.decal && !self.uv,
            Kind::Stroke => !self.uv && !self.selection,
        }
    }
}

#[derive(Deserialize)]
struct Pin<'a> {
    #[serde(borrow)]
    modeling: Option<&'a RawValue>,
    #[serde(default)]
    reproject: Vec<String>,
}

#[derive(Deserialize)]
struct Request<'a> {
    #[serde(borrow)]
    items: Vec<Item<'a>>,
    #[serde(borrow)]
    pin: Option<Pin<'a>>,
}

#[derive(Default, Serialize)]
pub(super) struct Plan {
    entries: Vec<(String, BindingSource)>,
    edits: Vec<(usize, Option<String>)>,
}

#[derive(Serialize)]
#[serde(rename_all = "lowercase")]
enum BindingSource {
    Retained,
    Original,
    Modeling,
}

fn check_history(key: &str, raw: &[u8]) -> Result<(), &'static str> {
    if !model_state::validate(raw, false) {
        return Err(model_state::INVALID);
    }
    let digest = model_state::fingerprint(raw)?;
    let matches = digest.as_deref().unwrap_or(ORIGINAL) == key;
    matches.then_some(()).ok_or(INVALID_FINGERPRINT)
}

fn check_bindings(bindings: &Bindings<'_>) -> Result<(), &'static str> {
    for (key, state) in bindings {
        if state.get() == "null" {
            if key != ORIGINAL && !model_state::hex(key, 64) {
                return Err(INVALID_ORIGINAL);
            }
        } else {
            check_history(key, state.get().as_bytes())?;
        }
    }
    Ok(())
}

fn reference(value: &RawValue, allowed: bool) -> Result<String, &'static str> {
    serde_json::from_str::<String>(value.get())
        .ok()
        .filter(|_| allowed)
        .ok_or(INVALID_REFERENCE)
}

fn check_reference(
    value: &RawValue,
    bindings: &Bindings<'_>,
    allowed: bool,
) -> Result<(), &'static str> {
    bindings
        .contains_key(&reference(value, allowed)?)
        .then_some(())
        .ok_or(INVALID_REFERENCE)
}

fn current(pin: &Pin<'_>) -> Result<String, &'static str> {
    if let Some(state) = pin.modeling {
        if let Some(digest) = model_state::fingerprint(state.get().as_bytes())? {
            return Ok(digest);
        }
    }
    Ok(ORIGINAL.to_owned())
}

fn plan<'a>(
    mut bindings: Bindings<'a>,
    items: Vec<Item<'a>>,
    pin: Pin<'a>,
) -> Result<Plan, &'static str> {
    let mut edits = Vec::new();
    let mut used = IndexSet::new();
    let mut active: Option<String> = None;
    let mut added = None;
    for (index, item) in items.into_iter().enumerate() {
        let allowed = item.applies();
        if matches!(item.kind, Kind::Block) {
            for key in item.bindings {
                used.insert(reference(key, true)?);
            }
            continue;
        }
        if matches!(item.kind, Kind::Layer) && !allowed {
            if item.binding.is_some() {
                edits.push((index, None));
            }
            continue;
        }
        let reproject = matches!(item.kind, Kind::Layer)
            && item
                .id
                .as_ref()
                .is_some_and(|id| pin.reproject.contains(id));
        if allowed && (item.binding.is_none() || reproject) {
            let key = if let Some(key) = &active {
                key.clone()
            } else {
                let key = current(&pin)?;
                let state = if key == ORIGINAL {
                    RawValue::NULL
                } else {
                    pin.modeling.ok_or(model_state::INVALID)?
                };
                bindings.entry(key.clone()).or_insert_with(|| {
                    added = Some(key.clone());
                    state
                });
                active = Some(key.clone());
                key
            };
            used.insert(key.clone());
            edits.push((index, Some(key)));
            continue;
        }
        if let Some(binding) = item.binding {
            used.insert(reference(binding, allowed)?);
        }
    }
    if used.iter().any(|key| !bindings.contains_key(key)) {
        return Err(INVALID_REFERENCE);
    }
    bindings.retain(|key, _| used.contains(key));
    // All retained keys are the literal "original" or lowercase hex. Count the
    // compact JSON object directly so large models need no extra serialization.
    check_bindings(&bindings)?;
    let bytes = 2
        + bindings.len().saturating_sub(1)
        + bindings
            .iter()
            .map(|(key, state)| key.len() + 3 + state.get().len())
            .sum::<usize>();
    if bytes > LIMIT {
        return Err(INVALID_TABLE);
    }
    Ok(Plan {
        // Return references to host data so retained modeling histories do not
        // need to be serialized back across the Wasm boundary.
        entries: used
            .into_iter()
            .map(|key| {
                let source = if added.as_ref() != Some(&key) {
                    BindingSource::Retained
                } else if key == ORIGINAL {
                    BindingSource::Original
                } else {
                    BindingSource::Modeling
                };
                (key, source)
            })
            .collect(),
        edits,
    })
}

pub(super) fn process(bindings: &[u8], request: &[u8]) -> Result<Plan, &'static str> {
    let request: Request = serde_json::from_slice(request).map_err(|_| INVALID_REFERENCE)?;
    if request.pin.is_none() && bindings.len() > LIMIT {
        return Err(INVALID_TABLE);
    }
    let bindings = serde_json::from_slice(bindings).map_err(|_| INVALID_TABLE)?;
    if let Some(pin) = request.pin {
        return plan(bindings, request.items, pin);
    }
    check_bindings(&bindings)?;
    for item in request.items {
        let allowed = item.applies();
        if matches!(item.kind, Kind::Block) {
            for key in item.bindings {
                check_reference(key, &bindings, true)?;
            }
        } else if let Some(key) = item.binding {
            check_reference(key, &bindings, allowed)?;
        }
    }
    Ok(Plan::default())
}
