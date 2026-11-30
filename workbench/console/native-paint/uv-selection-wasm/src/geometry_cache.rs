//! Stable identities and report checks for current and historical model surfaces.

use crate::file_hash::digest_hex;
use indexmap::IndexMap;
use serde::Deserialize;
use serde_json::value::RawValue;
use sha2::{Digest, Sha256};

const INVALID: &str = "建模缓存的修订或 UV 指纹不一致";
const INVALID_FILE: &str = "建模缓存文件清单无效";
const INVALID_VIEWPORT: &str = "三维模型与登记的原 UV 不一致";
const LEGACY_SCENE_VERSION: [&str; 7] = [
    "2d0a374558d7b49b4e71d7eb4228d2f5b1864c164025ecc8d9cfe8ac3e78708e", // project_model.py
    "d0a3938a866a10ea581bfb9edb4b8b38ade1d3168bd556e3efb0fc85a83ae5c3", // geometry.py
    "798eda5b8c1a1ba55da42dcedfaa0103d0d29ff705e73d8b513a162942a70aa3", // prepare_guides.py
    "56931ceb7238feb7abc4229c5afce09bbf14f27936bccc782b7400991e2e4bd6", // guide_raster.py
    "8abdbe8a21aecce9bc0439f1cd86eecd222f309c2542c7dacb1cbedde61e0f8d", // projection_scope.py
    "c718c5df706368310bc0d7695620d8401c2900a41736cccf9f034dcd42258427", // uv_raster.py
    "8f2b8f3b848138f1b014cbc451b5fab63d5534eb31f8ef6c0460ff264391c7a1", // view_select.py
];
const LEGACY_VIEWPORT_FORMATS: [&str; 2] = [
    "4f288442d8fea3498ad964a551cd7fcf9721507591f86f8886cf17524968f1bf",
    "931f5b8bcdb391004d580142726c877ec72071853c3877938fe5f914f9a69ee7",
];

#[no_mangle]
pub extern "C" fn model_geometry_cache_kind(
    edited: bool,
    texture_set: bool,
    native: bool,
    preserved: bool,
    local_registration: bool,
) -> u32 {
    if edited || texture_set {
        2
    } else if !native || preserved {
        0
    } else if local_registration {
        1
    } else {
        2
    }
}

fn digest(record: impl serde::Serialize) -> Result<String, &'static str> {
    let json = serde_json::to_vec(&record).map_err(|_| INVALID)?;
    Ok(digest_hex(Sha256::digest(json)))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Key<'a> {
    #[serde(borrow)]
    material: &'a RawValue,
    #[serde(borrow)]
    files: &'a RawValue,
    fingerprint: Option<String>,
    legacy_scene: bool,
    worker: Option<String>,
}

pub(super) fn model_key(bytes: &[u8]) -> Result<String, &'static str> {
    let request: Key = serde_json::from_slice(bytes).map_err(|_| INVALID)?;
    let worker = [request
        .worker
        .as_deref()
        .unwrap_or("native-surface-unavailable")];
    let version: &[&str] = if request.legacy_scene {
        &LEGACY_SCENE_VERSION
    } else {
        &worker
    };
    digest((
        request.material,
        request.files,
        request.fingerprint,
        version,
    ))
}

pub(super) fn viewport_keys(bytes: &[u8]) -> Result<Vec<String>, &'static str> {
    let (source_sha, material, bound): (&RawValue, &RawValue, Option<String>) =
        serde_json::from_slice(bytes).map_err(|_| INVALID)?;
    let mut keys = LEGACY_VIEWPORT_FORMATS
        .into_iter()
        .map(|format| {
            digest((source_sha, format, material)).map(|mut key| {
                key.truncate(32);
                key
            })
        })
        .collect::<Result<Vec<_>, _>>()?;
    if let Some(index) = bound.and_then(|bound| keys.iter().position(|key| *key == bound)) {
        keys[..=index].rotate_right(1);
    }
    Ok(keys)
}

pub(super) fn topology_tag(bytes: &[u8]) -> Result<String, &'static str> {
    let (model, exporter): (&RawValue, &RawValue) =
        serde_json::from_slice(bytes).map_err(|_| INVALID_VIEWPORT)?;
    let key = digest((model, exporter))?;
    Ok(format!("topology-{}", &key[..20]))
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

pub(super) fn viewport_top_up(cameras: &[u8], layout: &[u8]) -> [f64; 3] {
    let (Ok(cameras), Ok(layout)) = (
        serde_json::from_slice::<Cameras>(cameras),
        serde_json::from_slice::<Layout>(layout),
    ) else {
        return [0.0, 0.0, -1.0];
    };
    let [x, y, z] = cameras.views.top.up;
    let flip = if layout.designs.top.flip_v { -1.0 } else { 1.0 };
    [x * flip, z * flip, -y * flip]
}

#[derive(Deserialize)]
struct Viewport<'a> {
    source_sha256: &'a str,
    uv_before: &'a str,
    uv_after: &'a str,
    uv_unchanged: bool,
}

pub(super) fn check_viewport(bytes: &[u8], expected: &[u8]) -> Result<(), &'static str> {
    let expected: &str = serde_json::from_slice(expected).map_err(|_| INVALID_VIEWPORT)?;
    let viewport: Viewport = serde_json::from_slice(bytes).map_err(|_| INVALID_VIEWPORT)?;
    if viewport.source_sha256 != expected
        || !viewport.uv_unchanged
        || viewport.uv_before != viewport.uv_after
        || !super::model_state::hex(viewport.uv_before, 64)
    {
        return Err(INVALID_VIEWPORT);
    }
    Ok(())
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Expected {
    fingerprint: Option<String>,
    source_sha256: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Report<'a> {
    #[serde(borrow)]
    model_fingerprint: &'a RawValue,
    source_sha256: String,
    uv_unchanged: bool,
    #[serde(borrow)]
    files: &'a RawValue,
}

pub(super) fn check_report(bytes: &[u8], expected: &[u8]) -> Result<(), &'static str> {
    let expected: Expected = serde_json::from_slice(expected).map_err(|_| INVALID)?;
    let report: Report = serde_json::from_slice(bytes).map_err(|_| INVALID)?;
    let fingerprint: Option<String> =
        serde_json::from_str(report.model_fingerprint.get()).map_err(|_| INVALID)?;
    if fingerprint != expected.fingerprint
        || report.source_sha256 != expected.source_sha256
        || !report.uv_unchanged
    {
        return Err(INVALID);
    }
    let files: IndexMap<String, String> =
        serde_json::from_str(report.files.get()).map_err(|_| INVALID_FILE)?;
    for (file, hash) in files {
        if file.contains([':', '\0'])
            || !file
                .split(['/', '\\'])
                .all(|part| !matches!(part, "" | "." | ".."))
            || !super::model_state::hex(&hash, 64)
        {
            return Err(INVALID_FILE);
        }
    }
    Ok(())
}
