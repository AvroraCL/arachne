//! Check that a cached viewport was generated from the registered source and UVs.

use crate::registration_files::is_digest;
use serde::Deserialize;

const INVALID: &str = "三维模型与登记的原 UV 不一致";

#[derive(Deserialize)]
pub(crate) struct Viewport<'a> {
    source_sha256: &'a str,
    uv_before: &'a str,
    uv_after: &'a str,
    uv_unchanged: bool,
    #[cfg(not(target_arch = "wasm32"))]
    #[serde(borrow)]
    pub(crate) render_visibility: Option<&'a serde_json::value::RawValue>,
}

pub(crate) fn check<'a>(bytes: &'a [u8], expected: &str) -> Result<Viewport<'a>, &'static str> {
    let viewport: Viewport = serde_json::from_slice(bytes).map_err(|_| INVALID)?;
    if viewport.source_sha256 != expected
        || !viewport.uv_unchanged
        || viewport.uv_before != viewport.uv_after
        || !is_digest(viewport.uv_before)
    {
        return Err(INVALID);
    }
    Ok(viewport)
}
