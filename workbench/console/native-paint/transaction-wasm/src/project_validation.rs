//! Validate the common project header and historical 2D records at publication.
//! Keep paint data and unknown project fields in their original JSON form.

use crate::json_utf16::units;
use indexmap::IndexMap;
use serde::Deserialize;
use serde_json::{value::RawValue, Number};
use std::collections::{HashMap, HashSet};

type Fields<'a> = IndexMap<String, &'a RawValue>;
type Result<T> = std::result::Result<T, String>;

fn field<'a>(object: &Fields<'a>, key: &str) -> Option<&'a RawValue> {
    object.get(key).copied()
}

fn parse<'a, T: Deserialize<'a>>(raw: Option<&'a RawValue>) -> Option<T> {
    serde_json::from_str(raw?.get()).ok()
}

fn tag(raw: Option<&RawValue>) -> Option<String> {
    parse(raw)
}

fn text(raw: Option<&RawValue>, limit: usize) -> Option<Vec<u16>> {
    units(raw?.get()).filter(|units| units.len() <= limit)
}

fn space(ch: char) -> bool {
    ch == '\u{feff}' || (ch != '\u{85}' && ch.is_whitespace())
}

fn label(raw: Option<&RawValue>, limit: usize) -> bool {
    text(raw, limit).is_some_and(|units| {
        String::from_utf16_lossy(&units)
            .chars()
            .any(|ch| !space(ch))
    })
}

fn is_null(raw: Option<&RawValue>) -> bool {
    raw.is_some_and(|value| value.get() == "null")
}

fn truthy(raw: Option<&RawValue>) -> bool {
    raw.is_some_and(|value| {
        let value = value.get();
        !matches!(value, "null" | "false" | "\"\"")
            && serde_json::from_str::<Number>(value)
                .ok()
                .and_then(|n| n.as_f64())
                != Some(0.0)
    })
}

fn require(ok: bool, reason: &str) -> Result<()> {
    if ok {
        Ok(())
    } else {
        Err(reason.into())
    }
}

fn identifier(value: &str) -> bool {
    (1..=100).contains(&value.len())
        && value
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'_' | b'-'))
}

fn design_key(value: &str) -> bool {
    identifier(value) && !matches!(value, "__proto__" | "constructor" | "prototype")
}

fn number(raw: Option<&RawValue>) -> Option<f64> {
    parse::<f64>(raw).filter(|number| number.abs() <= 1e6)
}

fn choice(raw: Option<&RawValue>, values: &[&str]) -> bool {
    tag(raw).is_some_and(|name| values.contains(&name.as_str()))
}

fn rgba(raw: Option<&RawValue>) -> bool {
    tag(raw).is_some_and(|value| {
        value.eq_ignore_ascii_case("none")
            || value.eq_ignore_ascii_case("transparent")
            || value.strip_prefix('#').is_some_and(|hex| {
                matches!(hex.len(), 3 | 4 | 6 | 8) && hex.bytes().all(|ch| ch.is_ascii_hexdigit())
            })
    })
}

fn cross([ax, ay]: [f64; 2], [bx, by]: [f64; 2], [cx, cy]: [f64; 2]) -> f64 {
    (bx - ax) * (cy - ay) - (by - ay) * (cx - ax)
}

fn on_segment(a: [f64; 2], b: [f64; 2], p: [f64; 2]) -> bool {
    cross(a, b, p).abs() < 1e-12
        && (0..2).all(|i| (a[i].min(b[i])..=a[i].max(b[i])).contains(&p[i]))
}

fn simple_polygon(points: &[[f64; 2]]) -> bool {
    let count = points.len();
    for (i, &a) in points.iter().enumerate() {
        let b = points[(i + 1) % count];
        if a == b {
            return false;
        }
        for (j, &c) in points.iter().enumerate().skip(i + 2) {
            if i == 0 && j + 1 == count {
                continue;
            }
            let d = points[(j + 1) % count];
            if (cross(a, b, c) * cross(a, b, d) < 0.0 && cross(c, d, a) * cross(c, d, b) < 0.0)
                || on_segment(a, b, c)
                || on_segment(a, b, d)
                || on_segment(c, d, a)
                || on_segment(c, d, b)
            {
                return false;
            }
        }
    }
    true
}

fn regions(raw: &RawValue, is_group: bool) -> Result<()> {
    let invalid = "关键区域须属于具体图层，最多32个";
    let regions: Vec<Fields<'_>> = parse(Some(raw)).ok_or(invalid)?;
    require(!is_group && regions.len() <= 32, invalid)?;
    let mut ids = HashSet::new();
    let unit = |n: &f64| (0.0..=1.0).contains(n);
    for region in regions {
        let value = |key| field(&region, key);
        require(
            tag(value("id")).is_some_and(|id| identifier(&id) && ids.insert(id))
                && label(value("name"), 100),
            "关键区域ID或名称无效",
        )?;
        if region.contains_key("points") {
            let invalid = "关键区域多边形无效";
            let points: Vec<[f64; 2]> = parse(value("points")).ok_or(invalid)?;
            require(
                !region.contains_key("box")
                    && (3..=100).contains(&points.len())
                    && points.iter().flatten().all(unit),
                invalid,
            )?;
            let doubled_area = points
                .iter()
                .copied()
                .zip(points.iter().copied().cycle().skip(1))
                .fold(0.0, |sum, ([x, y], [u, v])| sum + x * v - u * y);
            require(doubled_area.abs() / 2.0 >= 1e-8, "关键区域多边形面积无效")?;
            require(simple_polygon(&points), "关键区域多边形不能自交或重复顶点")?;
        } else {
            require(
                parse::<[f64; 4]>(value("box"))
                    .is_some_and(|b| b.iter().all(unit) && b[0] < b[2] && b[1] < b[3]),
                "关键区域范围须为图层内有效的归一化矩形",
            )?;
        }
    }
    Ok(())
}

fn polygon(raw: Option<&RawValue>, limit: usize) -> bool {
    parse::<Vec<[f64; 2]>>(raw).is_some_and(|points| {
        (3..=limit).contains(&points.len()) && points.iter().flatten().all(|n| n.abs() <= 1e6)
    })
}

// Earlier records are validated on save and copy, without reinterpreting their
// layer transforms or changing what is stored in a current paint project.
fn validate_layers(layers: &[Fields<'_>], assets: &Fields<'_>, fonts: &Fields<'_>) -> Result<()> {
    let mut parents = HashMap::new();
    let mut ids = HashSet::new();
    for layer in layers {
        let value = |key| field(layer, key);
        let kind = tag(value("type")).unwrap_or_default();
        let id = tag(value("id"))
            .filter(|id| identifier(id))
            .ok_or("图层ID或类型无效")?;
        require(
            ids.insert(id.clone())
                && matches!(
                    kind.as_str(),
                    "image" | "text" | "rect" | "polygon" | "path" | "group"
                ),
            "图层ID或类型无效",
        )?;
        let name = text(value("name"), 200).ok_or("图层名称无效")?;
        let mut measures = [0.0; 9];
        for (out, key) in measures.iter_mut().zip([
            "x",
            "y",
            "width",
            "height",
            "rotation",
            "scaleX",
            "scaleY",
            "opacity",
            "strokeWidth",
        ]) {
            *out = number(value(key))
                .ok_or_else(|| format!("图层 {} 的 {key} 无效", String::from_utf16_lossy(&name)))?;
        }
        let [_, _, width, height, _, scale_x, scale_y, opacity, stroke_width] = measures;
        require(
            width > 0.0
                && height > 0.0
                && scale_x != 0.0
                && scale_y != 0.0
                && (0.0..=1.0).contains(&opacity)
                && (0.0..=1024.0).contains(&stroke_width),
            "图层尺寸/透明度无效",
        )?;
        let parent = tag(value("parentId"));
        require(
            parse::<bool>(value("visible")).is_some()
                && parse::<bool>(value("locked")).is_some()
                && (parent.is_some() || is_null(value("parentId"))),
            "图层状态无效",
        )?;
        parents.insert(
            id,
            (kind == "group", parent.filter(|parent| !parent.is_empty())),
        );
        require(
            rgba(value("fill")) && rgba(value("stroke")),
            "只支持明确的十六进制颜色或none",
        )?;
        if kind == "image" {
            require(
                tag(value("assetId")).is_some_and(|asset| assets.contains_key(&asset)),
                "图片素材不存在",
            )?;
        }
        if kind == "text" {
            require(
                tag(value("fontId")).is_some_and(|font| fonts.contains_key(&font))
                    && text(value("text"), 2000).is_some()
                    && number(value("fontSize")).is_some_and(|size| size > 0.0),
                "文字或字体无效",
            )?;
        }
        for key in ["shapeWidth", "shapeHeight"] {
            require(
                !layer.contains_key(key) || number(value(key)).is_some_and(|n| n > 0.0),
                "形状原始尺寸无效",
            )?;
        }
        if let Some(raw) = value("surfaceRegions") {
            regions(raw, kind == "group")?;
        }
        if kind == "path" {
            require(
                tag(value("d")).is_some_and(|path| {
                    path.encode_utf16().count() <= 30000
                        && path.chars().all(|ch| {
                            "MmLlHhVvCcSsQqTtAaZz.,+eE-".contains(ch)
                                || ch.is_ascii_digit()
                                || space(ch)
                        })
                }),
                "路径无效",
            )?;
        }
        if kind == "polygon" {
            require(polygon(value("points"), 2000), "多边形无效")?;
        }
        if truthy(value("mask")) {
            let mask: Fields<'_> = parse(value("mask")).ok_or("蒙版类型无效")?;
            let mask_type = tag(field(&mask, "type")).unwrap_or_default();
            require(
                choice(field(&mask, "kind"), &["clip", "cutout", "invert"])
                    && matches!(mask_type.as_str(), "rect" | "polygon"),
                "蒙版类型无效",
            )?;
            if mask_type == "rect" {
                require(
                    ["x", "y", "width", "height"].into_iter().all(|key| {
                        number(field(&mask, key))
                            .is_some_and(|n| matches!(key, "x" | "y") || n > 0.0)
                    }),
                    "蒙版矩形无效",
                )?;
            } else {
                require(
                    polygon(field(&mask, "points"), usize::MAX),
                    "蒙版多边形无效",
                )?;
            }
        }
    }
    for (id, (_, parent)) in &parents {
        let mut seen = HashSet::from([id.as_str()]);
        let mut parent = parent.as_deref();
        while let Some(key) = parent {
            let Some((true, next)) = parents.get(key) else {
                return Err("图层分组存在循环或父组无效".into());
            };
            require(seen.insert(key), "图层分组存在循环或父组无效")?;
            parent = next.as_deref();
        }
    }
    Ok(())
}

fn design(raw: Option<&RawValue>, assets: &Fields<'_>) -> Result<()> {
    if !truthy(raw) {
        return Ok(());
    }
    let intent: Fields<'_> = parse(raw).ok_or("设计空间描述无效")?;
    let value = |key| field(&intent, key);
    let room: Fields<'_> = parse(value("space")).ok_or("设计空间描述无效")?;
    let room = |key| field(&room, key);
    require(
        number(value("version")) == Some(1.0)
            && choice(room("id"), &["top"])
            && label(room("name"), 100)
            && text(room("purpose"), 2000).is_some(),
        "设计空间描述无效",
    )?;
    require(
        text(value("brief"), 6000).is_some() && choice(value("policy"), &["draft", "enforce"]),
        "设计意图摘要或执行策略无效",
    )?;
    let image = |id: &str| {
        parse::<Fields<'_>>(field(assets, id))
            .is_some_and(|asset| choice(field(&asset, "role"), &["image"]))
    };
    require(
        is_null(value("masterAssetId")) || tag(value("masterAssetId")).is_some_and(|id| image(&id)),
        "视觉母版必须引用项目中的图片素材",
    )?;
    let invalid = "设计意图结构无效";
    let roles: Fields<'_> = parse(value("roles")).ok_or(invalid)?;
    let metadata: Fields<'_> = parse(value("assets")).ok_or(invalid)?;
    let rules: Vec<&RawValue> = parse(value("rules")).ok_or(invalid)?;
    let reviews: Fields<'_> = parse(value("reviews")).ok_or(invalid)?;
    require(rules.len() <= 100, invalid)?;
    for (id, role) in roles {
        require(
            design_key(&id)
                && choice(
                    Some(role),
                    &[
                        "artwork",
                        "character",
                        "typography",
                        "geometry",
                        "background",
                        "decoration",
                        "other",
                    ],
                ),
            "图层语义角色无效",
        )?;
    }
    let mut lineage = HashMap::new();
    for (id, data) in metadata {
        require(image(&id), "素材说明引用无效")?;
        let data: Fields<'_> = parse(Some(data)).ok_or("素材说明引用无效")?;
        let data = |key| field(&data, key);
        require(
            choice(
                data("kind"),
                &[
                    "master",
                    "character",
                    "graphic",
                    "background",
                    "reference",
                    "artwork",
                    "other",
                ],
            ) && text(data("notes"), 4000).is_some()
                && text(data("generator"), 200).is_some()
                && (is_null(data("model")) || text(data("model"), 200).is_some())
                && text(data("prompt"), 12000).is_some(),
            "素材来源说明无效",
        )?;
        let source = tag(data("derivedFrom"));
        require(
            is_null(data("derivedFrom"))
                || source
                    .as_ref()
                    .is_some_and(|source| source != &id && image(source)),
            "素材母版来源无效",
        )?;
        lineage.insert(id, source);
    }
    for (id, from) in &lineage {
        let mut seen = HashSet::from([id.as_str()]);
        let mut from = from.as_deref();
        while let Some(source) = from {
            require(seen.insert(source), "素材来源存在循环")?;
            from = lineage.get(source).and_then(|next| next.as_deref());
        }
    }
    let mut ids = HashSet::new();
    for raw in rules {
        let invalid = "意图条目 ID、名称或类型无效";
        let rule: Fields<'_> = parse(Some(raw)).ok_or(invalid)?;
        let rule = |key| field(&rule, key);
        let kind = tag(rule("kind")).unwrap_or_default();
        require(
            tag(rule("id")).is_some_and(|id| design_key(&id) && ids.insert(id))
                && label(rule("name"), 300)
                && matches!(
                    kind.as_str(),
                    "visual" | "present" | "above" | "mask" | "text"
                ),
            invalid,
        )?;
        let source: Fields<'_> = parse(rule("source")).ok_or("意图优先级或判断来源无效")?;
        require(
            choice(rule("priority"), &["must", "prefer"])
                && choice(
                    field(&source, "kind"),
                    &["user_request", "master_reference", "ai_inference"],
                )
                && label(field(&source, "note"), 2000),
            "意图优先级或判断来源无效",
        )?;
        let targets: Vec<String> = parse(rule("targets")).ok_or("意图目标图层无效")?;
        require(
            targets.len() <= 50
                && targets.iter().all(|target| design_key(target))
                && targets.iter().collect::<HashSet<_>>().len() == targets.len(),
            "意图目标图层无效",
        )?;
        match kind.as_str() {
            "above" => require(
                targets.len() == 2,
                "图层前后关系需要两个不同目标，前者应在上",
            )?,
            "mask" | "text" => require(targets.len() == 1, "蒙版和文字条目需要一个目标")?,
            "present" => require(!targets.is_empty(), "内容保留需要目标图层")?,
            _ => {}
        }
        if kind == "mask" {
            require(
                choice(rule("maskKind"), &["invert", "cutout", "clip"]),
                "蒙版意图类型无效",
            )?;
        }
        if kind == "text" {
            require(label(rule("expected"), 2000), "需要保留的完整文字")?;
        }
    }
    for (id, raw) in reviews {
        let invalid = "观察记录无效";
        let review: Fields<'_> = parse(Some(raw)).ok_or(invalid)?;
        let review = |key| field(&review, key);
        require(
            design_key(&id)
                && choice(review("status"), &["pass", "fail"])
                && label(review("note"), 4000)
                && choice(review("reviewer"), &["ai", "operator", "user_feedback"])
                && tag(review("subjectHash"))
                    .is_some_and(|hash| crate::transaction::valid_digest(&hash))
                && text(review("createdAt"), 100).is_some()
                && parse::<Fields<'_>>(review("evidence")).is_some(),
            invalid,
        )?;
    }
    Ok(())
}

pub fn validate_project<'a>(field_at: impl Fn(&str) -> Option<&'a RawValue>) -> Result<()> {
    let invalid = "项目版本或图层数量无效";
    require(number(field_at("schemaVersion")) == Some(1.0), invalid)?;
    let layers: Vec<&RawValue> = parse(field_at("layers")).ok_or(invalid)?;
    require(layers.len() <= 500, invalid)?;
    let canvas: Fields<'_> = parse(field_at("canvas")).ok_or("画布尺寸无效")?;
    require(
        ["width", "height"].into_iter().all(|key| {
            number(field(&canvas, key))
                .is_some_and(|n| n.fract() == 0.0 && (256.0..=8192.0).contains(&n))
        }),
        "画布尺寸无效",
    )?;
    if layers.is_empty() && !truthy(field_at("design")) {
        return Ok(());
    }
    let layers = layers
        .into_iter()
        .map(|raw| parse(Some(raw)).ok_or("图层ID或类型无效"))
        .collect::<std::result::Result<Vec<_>, _>>()?;
    let assets: Fields<'_> = parse(field_at("assets")).unwrap_or_default();
    let fonts: Fields<'_> = parse(field_at("fonts")).unwrap_or_default();
    validate_layers(&layers, &assets, &fonts)?;
    design(field_at("design"), &assets)
}
