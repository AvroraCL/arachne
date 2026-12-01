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

enum Kind<'a> {
    Mark,
    Layer {
        projected: bool,
        id: Option<&'a str>,
    },
    Stroke {
        projected: bool,
    },
    Block(&'a [&'a RawValue]),
}

#[derive(Serialize)]
#[serde(untagged)]
enum Path {
    Mark([usize; 1]),
    Layer([usize; 2]),
    Stroke([usize; 4]),
}

struct Item<'a> {
    path: Path,
    kind: Kind<'a>,
    binding: Option<&'a RawValue>,
}

impl Item<'_> {
    fn applies(&self) -> bool {
        match self.kind {
            Kind::Mark | Kind::Block(_) => true,
            Kind::Layer { projected, .. } | Kind::Stroke { projected } => projected,
        }
    }

    fn needs_pin(&self, pin: &Pin<'_>) -> bool {
        !matches!(self.kind, Kind::Block(_))
            && self.applies()
            && (self.binding.is_none()
                || matches!(self.kind, Kind::Layer { id: Some(id), .. } if pin.reproject.iter().any(|key| key == id)))
    }
}

#[derive(Deserialize)]
struct Mark<'a> {
    #[serde(
        rename = "surfaceBinding",
        default,
        borrow,
        deserialize_with = "present"
    )]
    binding: Option<&'a RawValue>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Stroke<'a> {
    #[serde(default, borrow, deserialize_with = "present")]
    surface_binding: Option<&'a RawValue>,
    #[serde(default, borrow)]
    bindings: Vec<&'a RawValue>,
    block: bool,
    uv: bool,
    selection: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Layer<'a> {
    id: Option<String>,
    kind: Option<String>,
    space: Option<String>,
    #[serde(default, borrow, deserialize_with = "present")]
    surface_binding: Option<&'a RawValue>,
    #[serde(borrow)]
    strokes: [Vec<Stroke<'a>>; 2],
}

#[derive(Deserialize)]
struct Inputs<'a> {
    #[serde(borrow)]
    marks: Vec<Option<Mark<'a>>>,
    #[serde(borrow)]
    stacks: Vec<Vec<Layer<'a>>>,
}

impl Inputs<'_> {
    fn items(&self, pin: bool) -> Vec<Item<'_>> {
        let mut items = Vec::new();
        for (index, mark) in self.marks.iter().enumerate() {
            if let Some(mark) = mark.as_ref().filter(|mark| pin || mark.binding.is_some()) {
                items.push(Item {
                    path: Path::Mark([index]),
                    kind: Kind::Mark,
                    binding: mark.binding,
                });
            }
        }
        for (stack, layers) in self.stacks.iter().enumerate() {
            for (index, layer) in layers.iter().enumerate() {
                let projected =
                    layer.kind.as_deref() == Some("decal") && layer.space.as_deref() != Some("uv");
                if layer.surface_binding.is_some() || pin && projected {
                    let id = if stack == 0 {
                        layer.id.as_deref()
                    } else {
                        None
                    };
                    items.push(Item {
                        path: Path::Layer([stack, index]),
                        kind: Kind::Layer { projected, id },
                        binding: layer.surface_binding,
                    });
                }
                for (field, strokes) in layer.strokes.iter().enumerate() {
                    for (stroke_index, stroke) in strokes.iter().enumerate() {
                        let path = Path::Stroke([stack, index, field, stroke_index]);
                        if stroke.block {
                            if !stroke.bindings.is_empty() {
                                items.push(Item {
                                    path,
                                    kind: Kind::Block(&stroke.bindings),
                                    binding: None,
                                });
                            }
                        } else {
                            let projected = !stroke.uv && !stroke.selection;
                            if stroke.surface_binding.is_some() || pin && projected {
                                items.push(Item {
                                    path,
                                    kind: Kind::Stroke { projected },
                                    binding: stroke.surface_binding,
                                });
                            }
                        }
                    }
                }
            }
        }
        items
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Pin<'a> {
    #[serde(borrow)]
    modeling: Option<&'a RawValue>,
    #[serde(default)]
    reproject: Vec<String>,
    modeling_available: bool,
}

#[derive(Deserialize)]
struct Request<'a> {
    #[serde(borrow)]
    pin: Option<Pin<'a>>,
}

#[derive(Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Plan {
    entries: Vec<(String, BindingSource)>,
    edits: Vec<(Path, Option<String>)>,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    needs_model: bool,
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
    for item in items {
        let allowed = item.applies();
        if let Kind::Block(keys) = item.kind {
            for key in keys {
                used.insert(reference(key, true)?);
            }
            continue;
        }
        if matches!(item.kind, Kind::Layer { .. }) && !allowed {
            if item.binding.is_some() {
                edits.push((item.path, None));
            }
            continue;
        }
        if item.needs_pin(&pin) {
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
            edits.push((item.path, Some(key)));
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
        needs_model: false,
    })
}

pub(super) fn process(
    bindings: &[u8],
    inputs: &[u8],
    request: &[u8],
) -> Result<Plan, &'static str> {
    let request: Request = serde_json::from_slice(request).map_err(|_| INVALID_REFERENCE)?;
    let inputs: Inputs<'_> = serde_json::from_slice(inputs).map_err(|_| INVALID_REFERENCE)?;
    let items = inputs.items(request.pin.is_some());
    if request.pin.is_some() && items.is_empty() {
        return Ok(Plan::default());
    }
    if request.pin.is_none() && bindings.len() > LIMIT {
        return Err(INVALID_TABLE);
    }
    let bindings = serde_json::from_slice(bindings).map_err(|_| INVALID_TABLE)?;
    if let Some(pin) = request.pin {
        if pin.modeling_available
            && pin.modeling.is_none()
            && items.iter().any(|item| item.needs_pin(&pin))
        {
            return Ok(Plan {
                needs_model: true,
                ..Plan::default()
            });
        }
        return plan(bindings, items, pin);
    }
    check_bindings(&bindings)?;
    for item in items {
        let allowed = item.applies();
        if let Kind::Block(keys) = item.kind {
            for key in keys {
                check_reference(key, &bindings, true)?;
            }
        } else if let Some(key) = item.binding {
            check_reference(key, &bindings, allowed)?;
        }
    }
    Ok(Plan::default())
}
