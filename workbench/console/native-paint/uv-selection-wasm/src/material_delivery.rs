//! Resolve baked material files consistently for rendering and delivery.
use super::{
    material_graph::paint_channel_catalog,
    render_material_plan::{directory, render_material_plan, Report}, texture_presets,
};
use indexmap::IndexMap;
use serde::Deserialize;
use serde_json::{json, Map, Value};
use unicode_general_category::{get_general_category, GeneralCategory};
use unicode_normalization::UnicodeNormalization;

const INVALID: &str = "烘焙贴图报告无效";
#[derive(Deserialize)]
struct Bake {
    files: IndexMap<String, String>,
    resolution: [u32; 2],
}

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

fn archive_directory(index: usize, name: &str) -> String {
    use GeneralCategory::*;
    let mut replaced = false;
    let label: String = name
        .nfc()
        .filter_map(|ch| {
            if matches!(ch, ' ' | '_' | '-')
                || matches!(
                    get_general_category(ch),
                    UppercaseLetter
                        | LowercaseLetter
                        | TitlecaseLetter
                        | ModifierLetter
                        | OtherLetter
                        | DecimalNumber
                        | LetterNumber
                        | OtherNumber
                )
            {
                replaced = false;
                return Some(ch);
            }
            if std::mem::replace(&mut replaced, true) {
                None
            } else {
                Some('-')
            }
        })
        .take(48)
        .collect();
    let label = label.trim();
    let label = if label.is_empty() { "material" } else { label };
    format!("texture-sets/{:02}-{label}", index + 1)
}

fn archive_stack(
    report: &Bake,
    preview_id: &str,
    target: &str,
    source: &str,
    packed: bool,
    files: &mut Map<String, Value>,
) -> Result<Value, &'static str> {
    let prefix = if target.is_empty() {
        String::new()
    } else {
        format!("{target}/")
    };
    let source = if source.is_empty() {
        String::new()
    } else {
        format!("{source}/")
    };
    let hashes: Map<_, _> = report
        .files
        .iter()
        .map(|(file, digest)| {
            let member = format!("{prefix}textures/{file}");
            files.insert(member.clone(), json!(format!("{source}{file}")));
            (member, json!(digest))
        })
        .collect();
    files.insert(
        format!("{prefix}projection-report.json"),
        json!(format!("{source}report.json")),
    );
    let mut stack = json!({
        "directory":target,"prefix":prefix,
        "bake":{"previewId":preview_id,"resolution":report.resolution,"files":hashes}
    });
    if packed {
        let inputs = paint_channel_catalog()
            .iter()
            .map(|(channel, spec)| {
                let name = spec["file"].as_str().ok_or(INVALID)?;
                report
                    .files
                    .get(name)
                    .filter(|digest| !digest.is_empty())
                    .ok_or("此输出预设需要八通道贴图，请重新生成 4K 预览")?;
                Ok((channel.to_owned(), json!(format!("{source}{name}"))))
            })
            .collect::<Result<Map<_, _>, &'static str>>()?;
        stack["sources"] = Value::Object(inputs);
    }
    Ok(stack)
}

fn archive(
    preview_id: String,
    preset: Value,
    report: Bake,
    sets: IndexMap<String, Bake>,
) -> Result<Value, &'static str> {
    let preset = texture_presets::select(Some(&preset))?;
    let definition = &texture_presets::catalog()[preset];
    let packed = definition.get("files").is_some();
    let mut files = Map::new();
    let primary = archive_stack(&report, &preview_id, "", "", packed, &mut files)?;
    let mut secondary = Map::new();
    for (index, (name, report)) in sets.into_iter().enumerate() {
        let stack = archive_stack(
            &report,
            &preview_id,
            &archive_directory(index, &name),
            &directory(&name),
            packed,
            &mut files,
        )?;
        secondary.insert(name, stack);
    }
    Ok(
        json!({"preset":preset,"label":definition["label"],"files":files,"primary":primary,"sets":secondary}),
    )
}

fn present_channels(
    report: &Report,
) -> impl Iterator<Item = (&'static str, &'static str, &str, bool)> {
    paint_channel_catalog()
        .iter()
        .filter_map(move |(channel, spec)| {
            let file = spec["file"].as_str()?;
            let hash = report.files.get(file)?;
            Some((channel.as_str(), file, hash.as_str(), spec["srgb"] == true))
        })
}

fn maps(report: &Report) -> Value {
    let maps: Map<_, _> = present_channels(report)
        .map(|(channel, file, hash, _)| (channel.to_owned(), json!({"file":file,"sha256":hash})))
        .collect();
    let active = match &report.active_channels {
        Some(active) => active
            .iter()
            .map(String::as_str)
            .filter(|&key| maps.contains_key(key))
            .collect(),
        None => maps.keys().map(String::as_str).collect::<Vec<_>>(),
    };
    json!({"maps":maps,"activeChannels":active})
}

fn legacy_channels(report: &Report) -> Value {
    Value::Object(present_channels(report).filter(|(channel, ..)| *channel != "color").map(|(channel, file, hash, srgb)| {
        let enabled = report.active_channels.as_ref().is_none_or(|active| active.iter().any(|name| name == channel));
        (channel.to_owned(), json!({"file":file,"sha256":hash,"enabled":enabled,"colorSpace":if srgb {"sRGB"} else {"Non-Color"}}))
    }).collect())
}

fn manifest(report: &Report, prefix: &str, active: Option<&[String]>) -> Value {
    let active = active.or(report.active_channels.as_deref());
    Value::Object(present_channels(report).map(|(channel, file, hash, srgb)| {
        let enabled = active.is_none_or(|active| active.iter().any(|name| name == channel));
        (channel.to_owned(), json!({
            "file":format!("{prefix}textures/{file}"),"sha256":hash,"colorSpace":if srgb {"sRGB"} else {"linear"},
            "active":enabled,"embedded":enabled && channel != "height"
        }))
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
            } => Ok(manifest(&report, &prefix, active.as_deref())),
            Request::Render { report, sets } => render_material_plan(&report, &sets).map(|plan| json!(plan)),
            Request::Archive {
                preview_id,
                preset,
                report,
                sets,
            } => archive(preview_id, preset, report, sets),
        })
        .unwrap_or_else(|error| json!({"error":error}))
}
