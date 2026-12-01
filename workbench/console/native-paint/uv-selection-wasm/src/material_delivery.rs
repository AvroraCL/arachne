//! Resolve baked material files consistently for rendering and delivery.
use super::{
    render_material_plan::{active_channels, channel_manifest, directory, present_channels, render_material_plan, Report},
    texture_archive_plan::{archive_plan, Bake},
};
use indexmap::IndexMap;
use serde::Deserialize;
use serde_json::{json, Map, Value};

const INVALID: &str = "烘焙贴图报告无效";
#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "camelCase")]
enum Request {
    Directory {
        name: String,
    },
    Maps {
        report: Report,
    },
    LegacyChannels {
        report: Report,
    },
    Manifest {
        report: Report,
        prefix: String,
        active: Option<Vec<String>>,
    },
    Render {
        report: Report,
        sets: IndexMap<String, Report>,
    },
    Archive {
        #[serde(rename = "previewId")]
        preview_id: String,
        #[serde(default = "default_preset")]
        preset: Value,
        report: Bake,
        sets: IndexMap<String, Bake>,
    },
}

fn default_preset() -> Value {
    json!("separate")
}

fn maps(report: &Report) -> Value {
    let maps: Map<_, _> = present_channels(report)
        .map(|(channel, file, hash, _)| (channel.to_owned(), json!({"file":file,"sha256":hash})))
        .collect();
    json!({"maps":maps,"activeChannels":active_channels(report)})
}

fn legacy_channels(report: &Report) -> Value {
    Value::Object(present_channels(report).filter(|(channel, ..)| *channel != "color").map(|(channel, file, hash, srgb)| {
        let enabled = report.active_channels.as_ref().is_none_or(|active| active.iter().any(|name| name == channel));
        (channel.to_owned(), json!({"file":file,"sha256":hash,"enabled":enabled,"colorSpace":if srgb {"sRGB"} else {"Non-Color"}}))
    }).collect())
}

pub(super) fn process(bytes: &[u8]) -> Value {
    serde_json::from_slice(bytes)
        .map_err(|_| INVALID)
        .and_then(|request| match request {
            Request::Directory { name } => Ok(json!(directory(&name))),
            Request::Maps { report } => Ok(maps(&report)),
            Request::LegacyChannels { report } => Ok(legacy_channels(&report)),
            Request::Manifest {
                report,
                prefix,
                active,
            } => Ok(channel_manifest(&report, &prefix, active.as_deref())),
            Request::Render { report, sets } => render_material_plan(&report, &sets).map(|plan| json!(plan)),
            Request::Archive {
                preview_id,
                preset,
                report,
                sets,
            } => archive_plan(&preview_id, Some(&preset), &report, &sets).map(|plan| json!(plan)),
        })
        .unwrap_or_else(|error| json!({"error":error}))
}
