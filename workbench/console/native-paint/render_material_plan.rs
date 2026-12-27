//! Resolve PBR channel URLs and fingerprints for both viewport consumers.

use crate::file_hash::{digest_hex, valid_sha256};
use indexmap::IndexMap;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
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
    "ao",
];
#[derive(Deserialize)]
struct Catalog {
    channels: IndexMap<String, Channel>,
}

#[derive(Deserialize)]
struct Channel {
    file: String,
    #[serde(default)]
    srgb: bool,
}

static CATALOG: LazyLock<Catalog> = LazyLock::new(|| {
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

pub(crate) fn present_channels(
    report: &Report,
) -> impl Iterator<Item = (&'static str, &'static str, &str, bool)> {
    CATALOG.channels.iter().filter_map(move |(name, channel)| {
        let digest = report.files.get(&channel.file)?;
        Some((
            name.as_str(),
            channel.file.as_str(),
            digest.as_str(),
            channel.srgb,
        ))
    })
}

pub(crate) fn active_channels(report: &Report) -> Vec<&str> {
    match &report.active_channels {
        Some(active) => active
            .iter()
            .map(String::as_str)
            .filter(|name| {
                CATALOG
                    .channels
                    .get(*name)
                    .is_some_and(|channel| report.files.contains_key(&channel.file))
            })
            .collect(),
        None => present_channels(report).map(|(name, ..)| name).collect(),
    }
}

pub(crate) fn channel_specs() -> impl Iterator<Item = (&'static str, &'static str)> {
    CATALOG.channels.iter().map(|(name, channel)| (name.as_str(), channel.file.as_str()))
}

pub(crate) fn channel_manifest(report: &Report, prefix: &str, active: Option<&[String]>) -> Value {
    let active = active.or(report.active_channels.as_deref());
    Value::Object(present_channels(report).map(|(channel, file, hash, srgb)| {
        let enabled = active.is_none_or(|active| active.iter().any(|name| name == channel));
        (channel.to_owned(), json!({
            "file":format!("{prefix}textures/{file}"),"sha256":hash,"colorSpace":if srgb {"sRGB"} else {"linear"},
            "active":enabled,"embedded":enabled && channel != "height"
        }))
    }).collect())
}

pub(crate) fn directory(name: &str) -> String {
    format!("sets/{}", digest_hex(Sha256::digest(name.as_bytes())))
}

type ChannelMap = IndexMap<String, String>;
type TextureSets = IndexMap<String, ChannelMap>;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct RenderPlan {
    pub(crate) maps: ChannelMap,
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
        let spec = CATALOG.channels.get(channel).ok_or(INVALID)?;
        let sha256 = report.files.get(&spec.file).filter(|hash| valid_sha256(hash)).ok_or(INVALID)?;
        // The input server accepts flat paths. Byte-identical maps may share
        // a route only when the renderer interprets their samples alike.
        let space = if spec.srgb { "srgb" } else { "linear" };
        let url = format!("/input/texture-{space}-{sha256}.png");
        files.entry(url.clone()).or_insert_with(|| format!("{prefix}{}", spec.file));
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
    let (maps, textures) = render_stack(report, "", &mut files)?;
    let mut texture_sets = IndexMap::new();
    let mut texture_set_hashes = IndexMap::new();
    for (name, report) in sets {
        let (maps, hashes) = render_stack(report, &directory(name), &mut files)?;
        texture_sets.insert(name.clone(), maps);
        texture_set_hashes.insert(name.clone(), hashes);
    }
    Ok(RenderPlan {
        maps,
        files,
        texture_sets,
        texture_set_hashes,
        textures,
    })
}
