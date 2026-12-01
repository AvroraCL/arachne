//! Schema and validation for the drawing editor's editable layer appearance.

use super::document_command::is_editor_space;
use serde_json::{json, Map, Value};

const STYLE_INVALID: &str = "图层样式参数无效";
const PROPERTY_INVALID: &str = "不支持的属性";
const TEXT_INVALID: &str = "文字参数无效，支持 16–512 像素、最多 12 行和 480 个字符";
const SOURCE_HAN: &[(i64, &str)] = &[
    (250, "特细"),
    (300, "细"),
    (350, "标准"),
    (400, "常规"),
    (500, "中等"),
    (700, "粗体"),
    (900, "特粗"),
];
const PLEX_MONO: &[(i64, &str)] = &[(400, "常规"), (700, "粗体")];
const OUTLINE_POSITIONS: &[(&str, &str)] =
    &[("inside", "内侧"), ("center", "居中"), ("outside", "外侧")];
const STYLE_KINDS: &[&str] = &["image", "pixel", "shape", "group"];

enum Field {
    Color(&'static str),
    Integer { initial: i64, min: i64, max: i64 },
}

impl Field {
    const fn number(initial: i64, min: i64, max: i64) -> Self {
        Self::Integer { initial, min, max }
    }

    fn schema(&self, label: &str) -> Value {
        match self {
            Self::Color(value) => json!({"label": label, "value": value}),
            Self::Integer { initial, min, max } => {
                json!({"label": label, "value": initial, "min": min, "max": max})
            }
        }
    }

    fn valid(&self, value: &Value) -> bool {
        match self {
            Self::Color(_) => rgb(value),
            Self::Integer { min, max, .. } => integer(value, *min, *max),
        }
    }
}

struct Effect {
    key: &'static str,
    label: &'static str,
    fields: &'static [(&'static str, &'static str, Field)],
}

const EFFECTS: &[Effect] = &[
    Effect {
        key: "outline",
        label: "描边",
        fields: &[
            ("color", "描边颜色", Field::Color("#15171a")),
            ("width", "宽度", Field::number(6, 1, 96)),
        ],
    },
    Effect {
        key: "shadow",
        label: "投影",
        fields: &[
            ("color", "投影颜色", Field::Color("#000000")),
            ("opacity", "投影不透明度", Field::number(65, 0, 100)),
            ("x", "偏移 X", Field::number(10, -256, 256)),
            ("y", "偏移 Y", Field::number(12, -256, 256)),
            ("blur", "模糊", Field::number(8, 0, 96)),
        ],
    },
    Effect {
        key: "overlay",
        label: "颜色叠加",
        fields: &[("color", "叠加颜色", Field::Color("#f4d477"))],
    },
    Effect {
        key: "gradient",
        label: "渐变叠加",
        fields: &[
            ("start", "起点颜色", Field::Color("#ffffff")),
            ("end", "终点颜色", Field::Color("#ec672c")),
            ("angle", "渐变角度", Field::number(90, -180, 180)),
        ],
    },
];

fn schema() -> Value {
    let effects: Map<_, _> = EFFECTS
        .iter()
        .map(|effect| {
            let fields: Map<_, _> = effect
                .fields
                .iter()
                .map(|(key, label, field)| ((*key).into(), field.schema(label)))
                .collect();
            (
                effect.key.into(),
                json!({"label": effect.label, "fields": fields}),
            )
        })
        .collect();
    json!({"effects": effects, "kinds": STYLE_KINDS, "outlinePositions": OUTLINE_POSITIONS,
          "weights": { "sourceHan": SOURCE_HAN, "plexMono": PLEX_MONO },
          "defaults": { "content": "", "fontSize": 128, "weight": 700, "align": "left",
                        "color": "#e6e3d7", "font": "sourceHan", "tracking": 0, "leading": 0 }})
}

pub(super) fn rgb(value: &Value) -> bool {
    value
        .as_str()
        .and_then(|text| text.strip_prefix('#'))
        .is_some_and(|hex| hex.len() == 6 && hex.bytes().all(|byte| byte.is_ascii_hexdigit()))
}

pub(super) fn integer(value: &Value, min: i64, max: i64) -> bool {
    value
        .as_f64()
        .is_some_and(|n| n.fract() == 0.0 && (min as f64..=max as f64).contains(&n))
}

fn exact<'a>(value: &'a Value, keys: &[&str]) -> Result<&'a Map<String, Value>, &'static str> {
    value
        .as_object()
        .filter(|map| map.keys().all(|key| keys.contains(&key.as_str())))
        .ok_or(PROPERTY_INVALID)
}

fn validate_effects(value: &Value, layer_style: bool) -> Result<(), &'static str> {
    let styles = value.as_object().ok_or(if layer_style {
        STYLE_INVALID
    } else {
        PROPERTY_INVALID
    })?;
    if !layer_style
        && styles
            .keys()
            .any(|key| !EFFECTS.iter().any(|effect| effect.key == key))
    {
        return Err(PROPERTY_INVALID);
    }
    for (key, value) in styles {
        let effect = EFFECTS
            .iter()
            .find(|effect| effect.key == key)
            .ok_or(STYLE_INVALID)?;
        let outline = layer_style && key == "outline";
        let settings = value.as_object().ok_or(STYLE_INVALID)?;
        if settings.keys().any(|field| {
            !(layer_style && field == "enabled"
                || outline && field == "position"
                || effect.fields.iter().any(|(key, _, _)| *key == field))
        }) || effect
            .fields
            .iter()
            .any(|(key, _, field)| !field.valid(&value[*key]))
            || layer_style && !value["enabled"].is_boolean()
            || outline
                && !OUTLINE_POSITIONS
                    .iter()
                    .any(|(choice, _)| value["position"] == *choice)
        {
            return Err(STYLE_INVALID);
        }
    }
    Ok(())
}

fn weight_allowed(font: Option<&Value>, weight: i64, fonts: Option<&Map<String, Value>>) -> bool {
    match font {
        None => matches!(weight, 400 | 700),
        Some(font) => match font.as_str() {
            Some("sourceHan") => SOURCE_HAN.iter().any(|(value, _)| *value == weight),
            Some("plexMono") => PLEX_MONO.iter().any(|(value, _)| *value == weight),
            Some(id) => fonts
                .and_then(|fonts| fonts.get(id))
                .and_then(|entry| entry["weights"].as_array())
                .is_some_and(|weights| {
                    weights
                        .iter()
                        .any(|pair| pair[0].as_f64() == Some(weight as f64))
                }),
            None => false,
        },
    }
}

fn checked_text<'a>(
    style: &'a Value,
    fonts: Option<&Map<String, Value>>,
) -> Result<std::borrow::Cow<'a, str>, &'static str> {
    let map = exact(
        style,
        &[
            "content", "color", "fontSize", "weight", "align", "font", "tracking", "leading",
            "box", "effects",
        ],
    )?;
    let original = style["content"].as_str().ok_or(TEXT_INVALID)?;
    let content = if original.contains('\r') {
        std::borrow::Cow::Owned(original.replace("\r\n", "\n").replace('\r', "\n"))
    } else {
        std::borrow::Cow::Borrowed(original)
    };
    if content.trim_matches(is_editor_space).is_empty()
        || content.encode_utf16().count() > 480
        || content.split('\n').count() > 12
        || content
            .bytes()
            .any(|byte| byte < 32 && byte != b'\n' || byte == 127)
        || !rgb(&style["color"])
        || !integer(&style["fontSize"], 16, 512)
        || !matches!(style["align"].as_str(), Some("left" | "center" | "right"))
    {
        return Err(TEXT_INVALID);
    }
    let weights = style["weight"].as_f64().is_some_and(|n| {
        n.fract() == 0.0
            && (1.0..=1000.0).contains(&n)
            && weight_allowed(map.get("font"), n as i64, fonts)
    });
    if !weights
        || map.get("tracking").is_some_and(|v| !integer(v, -64, 256))
        || map.get("leading").is_some_and(|v| !integer(v, 0, 1024))
    {
        return Err("字体、字距或行距无效");
    }
    if let Some(paragraph) = map.get("box") {
        exact(paragraph, &["width", "height"])?;
        if !integer(&paragraph["width"], 16, 4096) || !integer(&paragraph["height"], 16, 4096) {
            return Err("段落框宽高须在 16–4096 px 之间");
        }
    }
    if let Some(effects) = map.get("effects") {
        validate_effects(effects, false)?;
    }
    Ok(content)
}

fn tone_ramp(value: &Value) -> bool {
    value.as_array().is_some_and(|stops| {
        stops.len() == 4
            && stops.iter().all(|value| integer(value, 0, 255))
            && stops
                .windows(2)
                .all(|pair| pair[0].as_f64() <= pair[1].as_f64())
    })
}

pub(super) fn validate_layer(
    layer: &Value,
    kind: &str,
    fonts: &Map<String, Value>,
) -> Result<(), &'static str> {
    if let Some(edge) = layer.get("edgeDecontaminate") {
        if !matches!(kind, "image" | "pixel" | "shape")
            || exact(edge, &["color", "amount"]).is_err()
            || !rgb(&edge["color"])
            || !edge["amount"]
                .as_f64()
                .is_some_and(|n| (0.0..=1.0).contains(&n))
        {
            return Err("边缘去杂色参数无效");
        }
    }
    if let Some(styles) = layer.get("styles") {
        if !STYLE_KINDS.contains(&kind) || !styles.is_object() {
            return Err("此图层不支持图层样式");
        }
        validate_effects(styles, true)?;
    }
    if let Some(blend_if) = layer.get("blendIf") {
        if matches!(kind, "group" | "adjustment") {
            return Err("明暗混合需要图像内容图层");
        }
        if exact(blend_if, &["source", "backdrop"]).is_err()
            || !tone_ramp(&blend_if["source"])
            || !tone_ramp(&blend_if["backdrop"])
        {
            return Err("明暗混合端点必须在 0–255 之间，并从左到右递增");
        }
    }
    if let Some(style) = layer.get("text") {
        if kind != "image"
            || checked_text(style, Some(fonts))?.as_ref() != style["content"].as_str().unwrap_or("")
        {
            return Err("图像文字参数无效");
        }
    }
    Ok(())
}

fn name(content: &str) -> String {
    let first = content
        .trim_matches(is_editor_space)
        .split('\n')
        .next()
        .unwrap_or("")
        .trim_matches(is_editor_space);
    let mut name = String::from("文字 · ");
    let mut remaining = 80usize;
    for ch in first.chars() {
        let Some(rest) = remaining.checked_sub(ch.len_utf16()) else {
            break;
        };
        remaining = rest;
        name.push(ch);
    }
    name
}

pub(super) fn process(bytes: &[u8]) -> Value {
    let Ok(mut request) = serde_json::from_slice::<Value>(bytes) else {
        return json!({"error": PROPERTY_INVALID});
    };
    match request["operation"].as_str() {
        Some("schema") => schema(),
        Some("name") => json!(name(request["content"].as_str().unwrap_or(""))),
        Some("text") => {
            let mut style = request["style"].take();
            match checked_text(&style, request["fonts"].as_object()) {
                Ok(std::borrow::Cow::Owned(content)) => {
                    style["content"] = Value::String(content);
                    style
                }
                Ok(std::borrow::Cow::Borrowed(_)) => style,
                Err(error) => json!({"error": error}),
            }
        }
        _ => json!({"error": PROPERTY_INVALID}),
    }
}
