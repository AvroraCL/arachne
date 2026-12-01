//! Check that a cached viewport was generated from the registered source and UVs.

use crate::registration_files::is_digest;
use serde::Deserialize;
use std::fs;
use std::path::Path;

const INVALID: &str = "三维模型与登记的原 UV 不一致";

#[derive(Deserialize)]
pub(crate) struct Viewport<'a> {
    source_sha256: &'a str,
    pub(crate) uv_before: &'a str,
    uv_after: &'a str,
    uv_unchanged: bool,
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

#[derive(Deserialize)]
struct Top<T> {
    top: T,
}

#[derive(Deserialize)]
struct Cameras {
    views: Top<Camera>,
}

#[derive(Deserialize)]
struct Camera {
    up: [f64; 3],
}

#[derive(Deserialize)]
struct Layout {
    designs: Top<Design>,
}

#[derive(Deserialize)]
struct Design {
    #[serde(default)]
    flip_v: bool,
}

pub(crate) fn top_up(bundle: Option<&Path>) -> [f64; 3] {
    let Some(bundle) = bundle else {
        return [0.0, 0.0, -1.0];
    };
    let cameras: Option<Cameras> = fs::read(bundle.join("cameras.json"))
        .ok()
        .and_then(|bytes| serde_json::from_slice(&bytes).ok());
    let layout: Option<Layout> = fs::read(bundle.join("resolved_config.json"))
        .ok()
        .and_then(|bytes| serde_json::from_slice(&bytes).ok());
    let (Some(cameras), Some(layout)) = (cameras, layout) else {
        return [0.0, 0.0, -1.0];
    };
    let [x, y, z] = cameras.views.top.up;
    let flip = if layout.designs.top.flip_v { -1.0 } else { 1.0 };
    [x * flip, z * flip, -y * flip]
}
