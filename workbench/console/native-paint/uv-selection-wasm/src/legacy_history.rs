//! Bind saved Blender-era commands to the installed GLB without changing their order.

use super::{model_binding::bind_steps, model_state};
use indexmap::IndexMap;
use serde::{Deserialize, Serialize};
use serde_json::value::{to_raw_value, RawValue};

type Record = IndexMap<String, Box<RawValue>>;
type Result<T> = std::result::Result<T, &'static str>;
const MISSING_BASELINE: &str = "无法确认旧建模记录的网格编号；原工程未修改";
const MIXED_BASELINES: &str = "旧工程包含多个模型版本，无法安全迁移建模记录";

#[derive(Deserialize)]
struct History<'a> {
    #[serde(borrow)]
    modeling: Option<&'a RawValue>,
    #[serde(borrow)]
    bindings: Option<IndexMap<String, &'a RawValue>>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Rebind<'a> {
    #[serde(borrow)]
    history: History<'a>,
    old_sha: String,
    new_sha: String,
}

#[derive(Serialize)]
pub(super) struct Rebound {
    modeling: Option<Record>,
    bindings: Option<IndexMap<String, Option<Record>>>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct State<'a> {
    model_sha256: &'a str,
    #[serde(borrow)]
    steps: &'a RawValue,
}

pub(super) fn baseline(bytes: &[u8]) -> Result<Option<String>> {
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

pub(super) fn rebind(bytes: &[u8], model: &[u8], topology: &[u8]) -> Result<Rebound> {
    let request: Rebind = serde_json::from_slice(bytes).map_err(|_| model_state::INVALID)?;
    if !model_state::hex(&request.new_sha, 64) {
        return Err(model_state::INVALID);
    }
    let bind = |raw: &RawValue| -> Result<Option<Record>> {
        if raw.get() == "null" {
            return Ok(None);
        }
        let state: State = serde_json::from_str(raw.get()).map_err(|_| model_state::INVALID)?;
        if state.model_sha256 != request.old_sha {
            return Err(MISSING_BASELINE);
        }
        let payload = serde_json::to_vec(&serde_json::json!({
            "steps": state.steps, "modelSha256": request.new_sha
        }))
        .map_err(|_| model_state::INVALID)?;
        let steps = bind_steps(&payload, model, topology)?;
        let steps = serde_json::from_slice(&steps).map_err(|_| model_state::INVALID)?;
        let mut next: Record = serde_json::from_str(raw.get()).map_err(|_| model_state::INVALID)?;
        next.insert(
            "binding".into(),
            to_raw_value(&request.new_sha[..32]).map_err(|_| model_state::INVALID)?,
        );
        next.insert(
            "modelSha256".into(),
            to_raw_value(&request.new_sha).map_err(|_| model_state::INVALID)?,
        );
        next.insert("nativeSteps".into(), steps);
        let bytes = serde_json::to_vec(&next).map_err(|_| model_state::INVALID)?;
        if !model_state::validate(&bytes, false) {
            return Err(model_state::INVALID);
        }
        Ok(Some(next))
    };
    let modeling = request.history.modeling.map(bind).transpose()?.flatten();
    let bindings = request
        .history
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
