//! Resolve defaults and unassigned channels for the material map chooser.

use super::{CHANNELS, LAYOUTS};
use indexmap::IndexMap;
use serde::Deserialize;
use serde_json::{json, Value};
use std::collections::HashSet;

const SKIP: &str = "@skip";
const CHOOSE_LAYOUT: &str = "@layout";

#[derive(Deserialize)]
pub(in super::super) struct CandidateId {
    id: String,
}

type Candidates = IndexMap<String, Vec<CandidateId>>;
type Values = IndexMap<String, String>;

#[derive(Deserialize)]
#[serde(
    tag = "phase",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub(in super::super) enum Selection {
    Defaults {
        assets: HashSet<String>,
        candidates: Candidates,
        packed_candidates: Candidates,
        manual_maps: Values,
        manual_packs: Values,
        packed_override: Option<String>,
    },
    Status {
        assets: HashSet<String>,
        candidates: Candidates,
        values: Values,
        packed_format: String,
        packed_asset: String,
    },
}

fn default_map<'a>(
    assets: &HashSet<String>,
    candidates: &'a [CandidateId],
    previous: Option<&'a str>,
    required: bool,
) -> Option<&'a str> {
    let chosen = previous.filter(|value| (!required && *value == SKIP) || assets.contains(*value));
    chosen.or_else(|| {
        let [only] = candidates else { return None };
        Some(only.id.as_str())
    })
}

fn defaults(
    assets: &HashSet<String>,
    candidates: &Candidates,
    packed_candidates: &Candidates,
    manual_maps: &Values,
    manual_packs: &Values,
    packed_override: Option<&str>,
) -> Value {
    let formats = packed_candidates.keys().collect::<Vec<_>>();
    let format = packed_override.unwrap_or_else(|| match formats.as_slice() {
        [] => "",
        [sole] => sole,
        _ => CHOOSE_LAYOUT,
    });
    let rows = CHANNELS
        .keys()
        .map(|channel| {
            let choices = candidates.get(channel).map_or(&[][..], Vec::as_slice);
            (
                channel,
                default_map(
                    assets,
                    choices,
                    manual_maps.get(channel).map(String::as_str),
                    false,
                )
                .unwrap_or(""),
            )
        })
        .collect::<IndexMap<_, _>>();
    let packs = packed_candidates.get(format).map_or(&[][..], Vec::as_slice);
    let packed_asset = default_map(
        assets,
        packs,
        manual_packs.get(format).map(String::as_str),
        true,
    )
    .unwrap_or("");
    json!({"layoutAmbiguous":formats.len()>1,"format":format,"packedAsset":packed_asset,"maps":rows})
}

fn status(
    assets: &HashSet<String>,
    candidates: &Candidates,
    values: &Values,
    format: &str,
    packed_asset: &str,
) -> Value {
    let layout = LAYOUTS.get(format);
    let packed_asset = assets.get(packed_asset).filter(|_| layout.is_some());
    let mut unresolved = usize::from(format == CHOOSE_LAYOUT);
    let mut assigned = 0;
    let mut rows = IndexMap::new();
    let mut maps = IndexMap::new();
    for channel in CHANNELS.keys() {
        let value = values.get(channel).map_or("", String::as_str);
        let selected = assets.get(value);
        let hidden = layout.is_some_and(|layout| layout.channels.contains_key(channel));
        let waiting = !hidden
            && value.is_empty()
            && candidates.get(channel).is_some_and(|list| list.len() > 1);
        unresolved += usize::from(waiting);
        assigned += usize::from(!hidden && selected.is_some());
        rows.insert(channel, json!({"hidden":hidden,"waiting":waiting}));
        maps.insert(channel, selected);
    }
    let missing_pack = layout.is_some() && packed_asset.is_none();
    unresolved += usize::from(missing_pack);
    assigned += usize::from(packed_asset.is_some());
    let packed = packed_asset.map(|asset| json!({"format":format,"asset":asset}));
    json!({
        "rows":rows, "maps":maps, "packed":packed, "missingPack":missing_pack,
        "unresolved":unresolved, "assigned":assigned
    })
}

pub(in super::super) fn plan(request: &Selection) -> Value {
    match request {
        Selection::Defaults {
            assets,
            candidates,
            packed_candidates,
            manual_maps,
            manual_packs,
            packed_override,
        } => defaults(
            assets,
            candidates,
            packed_candidates,
            manual_maps,
            manual_packs,
            packed_override.as_deref(),
        ),
        Selection::Status {
            assets,
            candidates,
            values,
            packed_format,
            packed_asset,
        } => status(assets, candidates, values, packed_format, packed_asset),
    }
}
