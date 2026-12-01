//! Plan portable texture members and optional packed maps from frozen bakes.

use crate::{
    render_material_plan::{channel_specs, directory, Report},
    texture_presets,
};
use indexmap::IndexMap;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::BTreeMap;
use unicode_general_category::{get_general_category, GeneralCategory};
use unicode_normalization::UnicodeNormalization;

#[derive(Deserialize)]
pub struct Bake {
    #[serde(flatten)]
    report: Report,
    pub resolution: [u32; 2],
}

#[cfg(not(target_arch = "wasm32"))]
impl Bake {
    pub fn manifest(&self, prefix: &str, active: Option<&[String]>) -> Value {
        crate::render_material_plan::channel_manifest(&self.report, prefix, active)
    }
}

#[derive(Serialize)]
pub struct ArchivePlan {
    pub preset: String,
    pub label: String,
    pub files: IndexMap<String, String>,
    pub primary: StackPlan,
    pub sets: IndexMap<String, StackPlan>,
}

#[derive(Serialize)]
pub struct StackPlan {
    pub directory: String,
    pub prefix: String,
    pub bake: StackBake,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub sources: Option<IndexMap<String, String>>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StackBake {
    pub preview_id: String,
    pub resolution: [u32; 2],
    pub files: BTreeMap<String, String>,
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
    files: &mut IndexMap<String, String>,
) -> Result<StackPlan, &'static str> {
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
    let hashes = report
        .report
        .files
        .iter()
        .map(|(file, digest)| {
            let member = format!("{prefix}textures/{file}");
            files.insert(member.clone(), format!("{source}{file}"));
            (member, digest.clone())
        })
        .collect();
    files.insert(
        format!("{prefix}projection-report.json"),
        format!("{source}report.json"),
    );
    let sources = packed
        .then(|| {
            channel_specs()
                .map(|(channel, file)| {
                    report
                        .report
                        .files
                        .get(file)
                        .filter(|digest| !digest.is_empty())
                        .ok_or("此输出预设需要八通道贴图，请重新生成 4K 预览")?;
                    Ok((channel.to_owned(), format!("{source}{file}")))
                })
                .collect::<Result<IndexMap<_, _>, &'static str>>()
        })
        .transpose()?;
    Ok(StackPlan {
        directory: target.into(),
        prefix,
        bake: StackBake {
            preview_id: preview_id.into(),
            resolution: report.resolution,
            files: hashes,
        },
        sources,
    })
}

pub fn archive_plan(
    preview_id: &str,
    preset: Option<&Value>,
    report: &Bake,
    sets: &IndexMap<String, Bake>,
) -> Result<ArchivePlan, &'static str> {
    let preset = texture_presets::select(preset)?;
    let definition = &texture_presets::catalog()[preset];
    let label = definition["label"]
        .as_str()
        .ok_or(texture_presets::INVALID)?;
    let packed = definition.get("files").is_some();
    let mut files = IndexMap::new();
    let primary = archive_stack(report, preview_id, "", "", packed, &mut files)?;
    let mut secondary = IndexMap::new();
    for (index, (name, report)) in sets.iter().enumerate() {
        let stack = archive_stack(
            report,
            preview_id,
            &archive_directory(index, name),
            &directory(name),
            packed,
            &mut files,
        )?;
        secondary.insert(name.clone(), stack);
    }
    Ok(ArchivePlan {
        preset: preset.into(),
        label: label.into(),
        files,
        primary,
        sets: secondary,
    })
}
