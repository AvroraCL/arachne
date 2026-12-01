//! Shared material texture presets for the job planner, UI and PNG writer.
use serde_json::Value;
use std::sync::LazyLock;

static CATALOG: LazyLock<Value> =
    LazyLock::new(|| serde_json::from_str(include_str!("texture_presets.json")).unwrap());

pub const INVALID: &str = "贴图输出预设无效";

pub fn catalog() -> &'static Value {
    &CATALOG
}

pub fn select(value: Option<&Value>) -> Result<&str, &'static str> {
    value
        .map_or(Some("separate"), Value::as_str)
        .filter(|id| catalog().get(*id).is_some())
        .ok_or(INVALID)
}
