//! Validate and persist only the render flags that differ from the source scene.

use indexmap::IndexMap;
#[cfg(target_arch = "wasm32")]
use serde::Deserialize;
use serde_json::Value;

const INVALID: &str = "物体渲染显隐无效";
pub(crate) type Flags = IndexMap<String, Value>;
type Entries = Vec<(String, Value)>;

fn valid_name(name: &str) -> bool {
    !name.is_empty()
        && name.encode_utf16().count() <= 256
        && !name.chars().any(|c| c <= '\u{1f}' || c == '\u{7f}')
        && !matches!(name, "__proto__" | "prototype" | "constructor")
}

pub(super) fn checked(flags: Flags) -> Result<Flags, &'static str> {
    if flags.len() > 4096
        || flags
            .iter()
            .any(|(name, value)| !valid_name(name) || !value.is_boolean())
    {
        return Err(INVALID);
    }
    let mut entries: Entries = flags.into_iter().collect();
    // Match the key order used by existing JavaScript project snapshots.
    entries.sort_by(|(left, _), (right, _)| left.encode_utf16().cmp(right.encode_utf16()));
    Ok(entries.into_iter().collect())
}

#[cfg(target_arch = "wasm32")]
pub(super) fn update(source: Flags, mut previous: Flags, patch: Flags) -> Result<Flags, String> {
    let patch = checked(patch)?;
    if patch.is_empty() {
        return Err("请选择需要调整渲染显隐的物体".into());
    }
    for (name, value) in patch {
        let default = source
            .get(&name)
            .ok_or_else(|| format!("工程源场景中找不到渲染物体：{name}"))?;
        if default == &value {
            previous.shift_remove(&name);
        } else {
            previous.insert(name, value);
        }
    }
    Ok(checked(previous)?)
}

#[cfg(target_arch = "wasm32")]
#[derive(Deserialize)]
#[serde(tag = "operation", rename_all = "camelCase")]
enum Request {
    Check {
        entries: Entries,
    },
    Update {
        source: Entries,
        previous: Entries,
        patch: Entries,
    },
}

#[cfg(target_arch = "wasm32")]
pub(super) fn process(payload: &[u8]) -> Result<Flags, String> {
    match serde_json::from_slice::<Request>(payload).map_err(|_| INVALID)? {
        Request::Check { entries } => Ok(checked(entries.into_iter().collect())?),
        Request::Update {
            source,
            previous,
            patch,
        } => update(
            source.into_iter().collect(),
            previous.into_iter().collect(),
            patch.into_iter().collect(),
        ),
    }
}
