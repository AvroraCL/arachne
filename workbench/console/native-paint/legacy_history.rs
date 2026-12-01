//! Bind saved Blender-era commands to the installed GLB without changing their order.

#[cfg(not(target_arch = "wasm32"))]
use crate::model_binding::bind_steps;
use crate::model_state;
use indexmap::IndexMap;
use serde::Deserialize;
use serde_json::value::RawValue;
#[cfg(not(target_arch = "wasm32"))]
use {serde::Serialize, serde_json::value::to_raw_value};

#[cfg(not(target_arch = "wasm32"))]
type Record = IndexMap<String, Box<RawValue>>;
type Result<T> = std::result::Result<T, &'static str>;
#[cfg(not(target_arch = "wasm32"))]
const MISSING_BASELINE: &str = "无法确认旧建模记录的网格编号；原工程未修改";
const MIXED_BASELINES: &str = "旧工程包含多个模型版本，无法安全迁移建模记录";

#[derive(Deserialize)]
struct History<'a> {
    #[serde(borrow)]
    modeling: Option<&'a RawValue>,
    #[serde(borrow)]
    bindings: Option<IndexMap<String, &'a RawValue>>,
}

#[cfg(not(target_arch = "wasm32"))]
#[derive(Serialize)]
pub(crate) struct Rebound {
    modeling: Option<Record>,
    bindings: Option<IndexMap<String, Option<Record>>>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct State<'a> {
    model_sha256: &'a str,
    #[cfg(not(target_arch = "wasm32"))]
    #[serde(borrow)]
    steps: &'a RawValue,
}

pub(crate) fn baseline(bytes: &[u8]) -> Result<Option<String>> {
    let history: History = serde_json::from_slice(bytes).map_err(|_| model_state::INVALID)?;
    let mut baseline = None;
    for raw in history
        .modeling
        .into_iter()
        .chain(history.bindings.into_iter().flat_map(IndexMap::into_values))
    {
        if raw.get() == "null" {
            continue;
        }
        let state: State = serde_json::from_str(raw.get()).map_err(|_| model_state::INVALID)?;
        if baseline
            .as_deref()
            .is_some_and(|digest| digest != state.model_sha256)
        {
            return Err(MIXED_BASELINES);
        }
        baseline = Some(state.model_sha256.to_owned());
    }
    Ok(baseline)
}

#[cfg(not(target_arch = "wasm32"))]
pub(crate) fn rebind(
    bytes: &[u8],
    model: &[u8],
    topology: &[u8],
    old_sha: &str,
    new_sha: &str,
) -> Result<Rebound> {
    let history: History = serde_json::from_slice(bytes).map_err(|_| model_state::INVALID)?;
    if !model_state::hex(new_sha, 64) {
        return Err(model_state::INVALID);
    }
    let bind = |raw: &RawValue| -> Result<Option<Record>> {
        if raw.get() == "null" {
            return Ok(None);
        }
        let state: State = serde_json::from_str(raw.get()).map_err(|_| model_state::INVALID)?;
        if state.model_sha256 != old_sha {
            return Err(MISSING_BASELINE);
        }
        let payload = serde_json::to_vec(&serde_json::json!({
            "steps": state.steps, "modelSha256": new_sha
        }))
        .map_err(|_| model_state::INVALID)?;
        let steps = bind_steps(&payload, model, topology)?;
        let steps = serde_json::from_slice(&steps).map_err(|_| model_state::INVALID)?;
        let mut next: Record = serde_json::from_str(raw.get()).map_err(|_| model_state::INVALID)?;
        next.insert(
            "binding".into(),
            to_raw_value(&new_sha[..32]).map_err(|_| model_state::INVALID)?,
        );
        next.insert(
            "modelSha256".into(),
            to_raw_value(new_sha).map_err(|_| model_state::INVALID)?,
        );
        next.insert("nativeSteps".into(), steps);
        let bytes = serde_json::to_vec(&next).map_err(|_| model_state::INVALID)?;
        if !model_state::validate(&bytes, false) {
            return Err(model_state::INVALID);
        }
        Ok(Some(next))
    };
    let modeling = history.modeling.map(bind).transpose()?.flatten();
    let bindings = history
        .bindings
        .map(|bindings| {
            bindings
                .into_iter()
                .map(|(key, state)| bind(state).map(|next| (key, next)))
                .collect::<Result<_>>()
        })
        .transpose()?;
    Ok(Rebound { modeling, bindings })
}
