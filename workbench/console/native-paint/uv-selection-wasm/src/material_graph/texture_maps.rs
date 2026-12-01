use super::{schema::SCHEMA, Request};
use std::sync::LazyLock;

pub(super) mod dialog;
use indexmap::IndexMap;
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};
use unicode_normalization::UnicodeNormalization;

const CHANNEL_SUFFIXES: &[(&str, &[&str])] = &[
    (
        "color",
        &[
            "base color",
            "basecolor",
            "albedo",
            "diffuse",
            "color",
            "颜色",
            "基础色",
        ],
    ),
    ("metallic", &["metallic", "metalness", "metal", "金属度"]),
    ("roughness", &["roughness", "rough", "粗糙度"]),
    (
        "normal",
        &[
            "normal directx",
            "normaldirectx",
            "normal dx",
            "normaldx",
            "nrm dx",
            "normal opengl",
            "normalopengl",
            "normal gl",
            "normalgl",
            "nrm gl",
            "normal",
            "nrm",
            "法线",
        ],
    ),
    ("height", &["height", "displacement", "disp", "高度"]),
    ("emission", &["emissive", "emission", "发光", "自发光"]),
    ("alpha", &["opacity", "alpha", "透明度", "不透明度"]),
    (
        "ao",
        &[
            "ambient occlusion",
            "ambientocclusion",
            "occlusion",
            "ao",
            "环境遮蔽",
        ],
    ),
];
const PACKED_SUFFIXES: &[(&str, &[&str])] = &[
    ("unreal", &["orm"]),
    (
        "unity",
        &["hdrp mask map", "hdrp maskmap", "mask map", "maskmap"],
    ),
];

#[derive(Deserialize)]
pub(super) struct Asset {
    name: String,
    #[serde(flatten)]
    dimensions: Map<String, Value>,
}

#[derive(Deserialize)]
pub(super) struct Alias {
    id: String,
    name: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Group<'a> {
    key: String,
    name: String,
    maps: IndexMap<&'static str, Option<&'a str>>,
    names: IndexMap<&'static str, &'a str>,
    candidates: IndexMap<&'static str, Vec<Candidate<'a>>>,
    packed: IndexMap<&'static str, Option<&'a str>>,
    packed_candidates: IndexMap<&'static str, Vec<Candidate<'a>>>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Candidate<'a> {
    id: &'a str,
    name: &'a str,
    #[serde(skip_serializing_if = "Option::is_none")]
    width: Option<&'a Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    height: Option<&'a Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    normal_format: Option<&'static str>,
}

pub(super) fn group(assets: &IndexMap<String, Asset>, aliases: &[Alias]) -> Value {
    let sources = assets
        .iter()
        .map(|(id, asset)| (id.as_str(), asset.name.as_str(), Some(asset)))
        .chain(aliases.iter().map(|alias| {
            (
                alias.id.as_str(),
                alias.name.as_str(),
                assets.get(&alias.id),
            )
        }));
    let mut groups = IndexMap::new();
    for (id, name, asset) in sources {
        let stem = stem(name);
        let lower = stem.to_lowercase();
        let (packed, channel, suffix) =
            if let Some((channel, suffix)) = named_suffix(&lower, PACKED_SUFFIXES) {
                (true, channel, suffix)
            } else if let Some((channel, suffix)) = named_suffix(&lower, CHANNEL_SUFFIXES) {
                (false, channel, suffix)
            } else {
                continue;
            };
        let prefix = strip_size(stem[..stem.len() - suffix.len()].trim_end_matches(' '));
        let name_override = if prefix.is_empty() {
            "未命名贴图组"
        } else {
            prefix
        };
        let key = name_override.to_lowercase();
        let group = groups.entry(key.clone()).or_insert_with(|| Group {
            key,
            name: name_override.to_owned(),
            maps: IndexMap::new(),
            names: IndexMap::new(),
            candidates: IndexMap::new(),
            packed: IndexMap::new(),
            packed_candidates: IndexMap::new(),
        });
        let normal_format = if channel == "normal"
            && (suffix.ends_with("directx") || suffix.ends_with("dx"))
        {
            Some("directx")
        } else if channel == "normal" && (suffix.ends_with("opengl") || suffix.ends_with("gl")) {
            Some("opengl")
        } else {
            None
        };
        let candidates = if packed {
            &mut group.packed_candidates
        } else {
            &mut group.candidates
        };
        let list = candidates.entry(channel).or_default();
        if let Some(previous) = list.iter_mut().find(|candidate| candidate.id == id) {
            // An import alias changes the display name without duplicating the same asset.
            previous.name = name;
            previous.normal_format = normal_format.or(previous.normal_format);
        } else {
            list.push(Candidate {
                id,
                name,
                width: asset.and_then(|asset| asset.dimensions.get("width")),
                height: asset.and_then(|asset| asset.dimensions.get("height")),
                normal_format,
            });
        }
    }
    let mut groups: Vec<_> = groups.into_values().collect();
    for group in &mut groups {
        for (&channel, list) in &group.candidates {
            let sole = (list.len() == 1).then(|| &list[0]);
            group.maps.insert(channel, sole.map(|asset| asset.id));
            if let Some(sole) = sole {
                group.names.insert(channel, sole.name);
            }
        }
        for (&layout, list) in &group.packed_candidates {
            group
                .packed
                .insert(layout, (list.len() == 1).then(|| list[0].id));
        }
    }
    json!(groups)
}

fn stem(name: &str) -> String {
    let name: String = name.nfkc().collect();
    let base = name
        .rsplit_once('.')
        .filter(|(_, extension)| !extension.is_empty())
        .map_or(name.as_str(), |(base, _)| base);
    let cleaned = base
        .split(|c| {
            matches!(c, '\t'..='\r' | '\u{20}' | '\u{a0}' | '\u{1680}'
        | '\u{2000}'..='\u{200a}' | '\u{2028}' | '\u{2029}' | '\u{202f}' | '\u{205f}'
        | '\u{3000}' | '\u{feff}' | '.' | '_' | '-')
        })
        .filter(|part| !part.is_empty())
        .collect::<Vec<_>>()
        .join(" ");
    strip_size(&cleaned).to_owned()
}

fn named_suffix(
    name: &str,
    groups: &'static [(&str, &[&str])],
) -> Option<(&'static str, &'static str)> {
    groups.iter().find_map(|&(channel, terms)| {
        terms
            .iter()
            .copied()
            .find(|term| {
                name == *term
                    || name
                        .strip_suffix(term)
                        .is_some_and(|stem| stem.ends_with(' '))
            })
            .map(|term| (channel, term))
    })
}

fn strip_size(mut name: &str) -> &str {
    while let Some((prefix, suffix)) = name.rsplit_once(' ') {
        let suffix = suffix.to_ascii_lowercase();
        let digits = |token: &str, min, max| {
            (min..=max).contains(&token.len()) && token.bytes().all(|c| c.is_ascii_digit())
        };
        let dimension = suffix
            .split_once('x')
            .is_some_and(|(width, height)| digits(width, 3, 5) && digits(height, 3, 5));
        if !dimension
            && !matches!(
                suffix.as_str(),
                "512" | "1024" | "2048" | "4096" | "8192" | "16384" | "8bit" | "16bit" | "32bit"
            )
            && !suffix
                .strip_suffix('k')
                .is_some_and(|prefix| digits(prefix, 1, 2))
        {
            break;
        }
        name = prefix;
    }
    name
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct MapOptions {
    maps: Map<String, Value>,
    packed: Option<Value>,
    alpha_output: Value,
    normal_format: Value,
}

#[derive(Deserialize)]
struct Channel {
    name: String,
    #[serde(rename = "type")]
    kind: String,
    #[serde(default)]
    srgb: bool,
}

#[derive(Deserialize)]
struct Layout {
    channels: IndexMap<String, String>,
}

static CHANNELS: LazyLock<IndexMap<String, Channel>> = LazyLock::new(|| {
    serde_json::from_value(SCHEMA.ui["channels"].clone()).expect("material channel catalog")
});
static LAYOUTS: LazyLock<IndexMap<String, Layout>> = LazyLock::new(|| {
    serde_json::from_value(SCHEMA.ui["packedLayouts"].clone()).expect("packed map layout catalog")
});

pub(super) fn build(request: &Request, options: &MapOptions) -> Result<Value, String> {
    let entries: Vec<_> = CHANNELS
        .iter()
        .filter_map(|(channel, spec)| {
            options
                .maps
                .get(channel)
                .filter(|asset| truthy(asset))
                .map(|asset| (channel, spec, asset))
        })
        .collect();
    let packed = options
        .packed
        .as_ref()
        .filter(|packed| truthy(packed))
        .map(|packed| {
            let format = packed["format"]
                .as_str()
                .and_then(|format| LAYOUTS.get(format));
            let asset = packed["asset"]
                .as_str()
                .filter(|asset| request.image_asset(asset).is_some());
            format.zip(asset).ok_or("请选择有效的打包贴图")
        })
        .transpose()?;
    if entries.is_empty() && packed.is_none() {
        return Err("请至少选择一张贴图".into());
    }
    let alpha = options
        .alpha_output
        .as_str()
        .filter(|port| matches!(*port, "value" | "alpha"))
        .ok_or("不透明度来源无效")?;
    let normal_format = options
        .normal_format
        .as_str()
        .filter(|format| matches!(*format, "opengl" | "directx"))
        .ok_or("法线方向无效")?;
    let convert_normal =
        normal_format == "directx" && entries.iter().any(|(channel, _, _)| *channel == "normal");
    let rows: Vec<_> = entries
        .into_iter()
        .filter(|(channel, _, _)| {
            !packed.is_some_and(|(layout, _)| layout.channels.contains_key(*channel))
        })
        .collect();
    let pbr_x = if convert_normal {
        1040
    } else if packed.is_some() {
        800
    } else {
        304
    };
    let center = ((rows.len() as i32 - 1) * 96
        + if packed.is_some() { 128 } else { 0 }
        + if convert_normal { 80 } else { 0 })
    .max(0);

    let mut nodes = Vec::new();
    let mut add = |kind: &str, id: &str, x, y, overrides: Value| {
        let mut params = request.types()[kind].defaults.clone();
        if let Value::Object(overrides) = overrides {
            params.extend(overrides);
        }
        nodes.push(json!({"id":id, "type":kind, "x":x, "y":y, "params":params}));
    };
    let mut links = Vec::new();
    let mut link = |node: &str, port: &str, target: &str, input: &str| {
        links.push(json!({"from":{"node":node,"port":port}, "to":{"node":target,"port":input}}));
    };
    add("pbr", "pbr", pbr_x, center, Value::Null);
    add("output", "output", pbr_x + 306, center + 24, Value::Null);
    link("pbr", "surface", "output", "surface");
    let mut y = 0;
    for (channel, spec, asset) in rows {
        if !asset
            .as_str()
            .is_some_and(|id| request.image_asset(id).is_some())
        {
            return Err(format!("{}贴图已不存在", spec.name));
        }
        let id = format!("map-{channel}");
        let color_space = if spec.srgb { "auto" } else { "linear" };
        add(
            "image",
            &id,
            0,
            y,
            json!({"asset":asset, "colorSpace":color_space}),
        );
        if channel == "normal" && convert_normal {
            add("separateColor", "normal-separate", 250, y, Value::Null);
            add(
                "math",
                "normal-green-invert",
                500,
                y + 96,
                json!({"operation":"subtract", "a":1, "b":0}),
            );
            add("combineColor", "normal-combine", 750, y, Value::Null);
            link(&id, "color", "normal-separate", "color");
            link("normal-separate", "green", "normal-green-invert", "b");
            link("normal-separate", "red", "normal-combine", "red");
            link("normal-green-invert", "value", "normal-combine", "green");
            link("normal-separate", "blue", "normal-combine", "blue");
            link("normal-combine", "color", "pbr", channel);
            y += 112;
        } else {
            let port = if spec.kind == "color" {
                "color"
            } else if channel == "alpha" {
                alpha
            } else {
                "value"
            };
            link(&id, port, "pbr", channel);
        }
        y += 192;
    }
    if let Some((layout, asset)) = packed {
        add(
            "image",
            "map-packed",
            0,
            y,
            json!({"asset":asset, "colorSpace":"linear"}),
        );
        add("separateColor", "packed-separate", 250, y, Value::Null);
        link("map-packed", "color", "packed-separate", "color");
        for (channel, port) in &layout.channels {
            if port == "smoothness" {
                add(
                    "math",
                    "packed-smoothness-invert",
                    500,
                    y + 132,
                    json!({"operation":"subtract", "a":1, "b":0}),
                );
                link("map-packed", "alpha", "packed-smoothness-invert", "b");
                link("packed-smoothness-invert", "value", "pbr", channel);
            } else {
                link("packed-separate", port, "pbr", channel);
            }
        }
    }
    let graph = json!({"version":1, "material":"f_16xl", "nodes":nodes, "links":links});
    request.compile(&graph)?;
    Ok(graph)
}

fn truthy(value: &Value) -> bool {
    match value {
        Value::Null => false,
        Value::Bool(value) => *value,
        Value::Number(number) => number.as_f64() != Some(0.0),
        Value::String(text) => !text.is_empty(),
        _ => true,
    }
}
