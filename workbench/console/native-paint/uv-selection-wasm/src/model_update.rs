//! Plan the retained modeling and projection history of a GLB replacement.

use super::model_state;
use serde::{Deserialize, Serialize};
use serde_json::value::RawValue;
use std::collections::BTreeSet;

const SOURCE_MISMATCH: &str = "建模步骤绑定的源模型与当前工程不一致";
const SAME: &str = "所选模型与当前工程相同";
const INVALID_HISTORY: &str = "历史投影模型清单无效";

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Prepare<'a> {
    old_sha: String,
    #[serde(borrow)]
    modeling: Option<&'a RawValue>,
    materials: Vec<(String, bool, bool)>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Modeling {
    binding: String,
    model_sha256: String,
    steps: Vec<Step>,
}

#[derive(Deserialize)]
struct Step {
    #[serde(rename = "type")]
    kind: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Preparation {
    replay_count: usize,
    marked_materials: Vec<String>,
    transmission_materials: Vec<String>,
}

pub(super) fn prepare(bytes: &[u8]) -> Result<Preparation, &'static str> {
    let request: Prepare = serde_json::from_slice(bytes).map_err(|_| model_state::INVALID)?;
    let mut replay_count = 0;
    if let Some(raw) = request.modeling {
        if !model_state::validate(raw.get().as_bytes(), false) {
            return Err(model_state::INVALID);
        }
        let state: Modeling = serde_json::from_str(raw.get()).map_err(|_| model_state::INVALID)?;
        if state.model_sha256 != request.old_sha
            || request.old_sha.get(..32) != Some(state.binding.as_str())
        {
            return Err(SOURCE_MISMATCH);
        }
        replay_count = state
            .steps
            .iter()
            .rposition(|step| step.kind.as_deref() == Some("vertexPositions"))
            .map_or(0, |index| index + 1);
    }
    let (mut marked_materials, mut transmission_materials) = (Vec::new(), Vec::new());
    for (name, marked, transmission) in request.materials {
        if marked {
            marked_materials.push(name.clone());
        }
        if transmission {
            transmission_materials.push(name);
        }
    }
    Ok(Preparation {
        replay_count,
        marked_materials,
        transmission_materials,
    })
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Finish {
    old_sha: String,
    model_sha256: String,
    input_sha: String,
    previous_input_sha: Option<String>,
    surfaces: Vec<(String, Option<String>)>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Replacement {
    binding: String,
    model_sha256: String,
    history: BTreeSet<String>,
}

pub(super) fn finish(bytes: &[u8]) -> Result<Replacement, &'static str> {
    let request: Finish = serde_json::from_slice(bytes).map_err(|_| INVALID_HISTORY)?;
    if request.model_sha256 == request.old_sha
        || request.input_sha == request.old_sha
        || request.previous_input_sha.as_deref() == Some(request.input_sha.as_str())
    {
        return Err(SAME);
    }
    if !model_state::hex(&request.model_sha256, 64) {
        return Err(INVALID_HISTORY);
    }
    let mut history = BTreeSet::new();
    for (key, source) in request.surfaces {
        let sha = source.unwrap_or_else(|| {
            if key == "original" {
                request.old_sha.clone()
            } else {
                key
            }
        });
        if !model_state::hex(&sha, 64) {
            return Err(INVALID_HISTORY);
        }
        if sha != request.model_sha256 {
            history.insert(sha);
        }
    }
    Ok(Replacement {
        binding: request.model_sha256[..32].to_owned(),
        model_sha256: request.model_sha256,
        history,
    })
}
