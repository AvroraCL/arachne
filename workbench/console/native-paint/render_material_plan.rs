//! Resolve PBR channel URLs and fingerprints for both viewport consumers.

use crate::file_hash::digest_hex;
use indexmap::IndexMap;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::sync::LazyLock;

const INVALID: &str = "烘焙贴图报告无效";
const LEGACY: &[&str] = &["color", "metallic", "roughness"];
const PATH_TRACE: &[&str] = &[
    "color",
    "metallic",
    "roughness",
    "normal",
    "emission",
    "alpha",
];
static CATALOG: LazyLock<Value> = LazyLock::new(|| {
    serde_json::from_str(include_str!(
        "uv-selection-wasm/src/material_graph/catalog.json"
    ))
    .unwrap()
});

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Report {
    pub(crate) files: IndexMap<String, String>,
    pub(crate) active_channels: Option<Vec<String>>,
}

pub(crate) fn directory(name: &str) -> String {
    format!("sets/{}", digest_hex(Sha256::digest(name.as_bytes())))
}

type ChannelMap = IndexMap<String, String>;
type TextureSets = IndexMap<String, ChannelMap>;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct RenderPlan {
    pub(crate) channels: Vec<String>,
    pub(crate) files: IndexMap<String, String>,
    pub(crate) texture_sets: TextureSets,
    pub(crate) texture_set_hashes: TextureSets,
    pub(crate) textures: ChannelMap,
}

fn render_stack(
    report: &Report,
    folder: &str,
    files: &mut IndexMap<String, String>,
) -> Result<(ChannelMap, ChannelMap), &'static str> {
    let mut urls = IndexMap::new();
    let mut hashes = IndexMap::new();
    let prefix = if folder.is_empty() {
        String::new()
    } else {
        format!("{folder}/")
    };
    for &channel in PATH_TRACE {
        let enabled = match &report.active_channels {
            Some(active) => active.iter().any(|name| name == channel),
            None => LEGACY.contains(&channel),
        };
        if !enabled {
            continue;
        }
        let file = CATALOG["channels"][channel]["file"]
            .as_str()
            .ok_or(INVALID)?;
        let sha256 = report.files.get(file).ok_or(INVALID)?;
        let url = format!("/input/{prefix}{channel}.png");
        files.insert(url.clone(), format!("{prefix}{file}"));
        urls.insert(channel.to_owned(), url);
        hashes.insert(channel.to_owned(), sha256.clone());
    }
    Ok((urls, hashes))
}

pub(crate) fn render_material_plan(
    report: &Report,
    sets: &IndexMap<String, Report>,
) -> Result<RenderPlan, &'static str> {
    let mut files = IndexMap::new();
    let (urls, textures) = render_stack(report, "", &mut files)?;
    let channels = urls.into_keys().collect();
    let mut texture_sets = IndexMap::new();
    let mut texture_set_hashes = IndexMap::new();
    for (name, report) in sets {
        let (maps, hashes) = render_stack(report, &directory(name), &mut files)?;
        texture_sets.insert(name.clone(), maps);
        texture_set_hashes.insert(name.clone(), hashes);
    }
    Ok(RenderPlan {
        channels,
        files,
        texture_sets,
        texture_set_hashes,
        textures,
    })
}
