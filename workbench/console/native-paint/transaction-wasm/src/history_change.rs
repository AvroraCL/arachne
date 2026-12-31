//! Describe changes between saved revisions without decoding stroke blocks or pixel assets.
use crate::document_dimensions::{default_frame, GRID};
use crate::json_utf16::units;
use indexmap::{IndexMap, IndexSet};
use serde::{Deserialize, Serialize};
use serde_json::{value::RawValue, Number};

type Object<'a> = IndexMap<String, &'a RawValue>;
type Result<T> = std::result::Result<T, serde_json::Error>;

#[derive(Serialize)]
pub(super) struct Change {
    pub label: String,
    pub detail: Box<RawValue>,
}

fn raw<T: Serialize>(value: &T) -> Box<RawValue> {
    serde_json::value::to_raw_value(value).expect("valid history value")
}

fn object(value: Option<&RawValue>) -> Result<Object<'_>> {
    match value.map(RawValue::get) {
        None | Some("null") => Ok(Object::new()),
        Some(value) => serde_json::from_str(value),
    }
}

fn fields<'a>(value: Option<&&'a RawValue>) -> Result<Object<'a>> {
    object(value.copied())
}

fn array<'a>(value: Option<&&'a RawValue>) -> Result<Vec<&'a RawValue>> {
    match value.map(|value| value.get()) {
        None | Some("null") => Ok(Vec::new()),
        Some(value) => serde_json::from_str(value),
    }
}

fn token<'a>(record: &Object<'a>, field: &str) -> &'a str {
    record.get(field).map_or("null", |value| value.get())
}

// Both arrays are already valid raw JSON. When an editor has appended a
// mark after a byte-identical prefix, the prior entries cannot affect either
// equality or the change in the total number of strokes.
fn appended<'a>(before: &str, after: &'a str) -> Option<&'a str> {
    if !before.starts_with('[') || before.len() >= after.len() {
        return None;
    }
    after.strip_prefix(before.strip_suffix(']')?)?.strip_prefix(',')?.strip_suffix(']')
}

// A previous revision read from disk can contain legacy spellings that
// JSON.stringify would normalize. Compare their values without decoding
// unchanged stroke blocks or losing unpaired UTF-16 code units.
fn same_json(a: &str, b: &str) -> bool {
    if a == b { return true; }
    let mut pending = vec![(a, b)];
    while let Some((a, b)) = pending.pop() {
        if a == b { continue; }
        match (a.as_bytes().first(), b.as_bytes().first()) {
            (Some(b'{'), Some(b'{')) => {
                let (Ok(a), Ok(b)) = (serde_json::from_str::<Object<'_>>(a), serde_json::from_str::<Object<'_>>(b)) else {
                    return false;
                };
                if a.len() != b.len() { return false; }
                for (key, value) in a {
                    let Some(other) = b.get(&key) else { return false };
                    pending.push((value.get(), other.get()));
                }
            }
            (Some(b'['), Some(b'[')) => {
                if appended(a, b).is_some() || appended(b, a).is_some() {
                    return false;
                }
                let (Ok(a), Ok(b)) = (serde_json::from_str::<Vec<&RawValue>>(a), serde_json::from_str::<Vec<&RawValue>>(b)) else {
                    return false;
                };
                if a.len() != b.len() { return false; }
                pending.extend(a.into_iter().zip(b).map(|(a, b)| (a.get(), b.get())));
            }
            (Some(b'"'), Some(b'"')) => {
                if (!a.contains('\\') && !b.contains('\\'))
                    || !units(a).zip(units(b)).is_some_and(|(a, b)| a == b)
                {
                    return false;
                }
            }
            (Some(b'-' | b'0'..=b'9'), Some(b'-' | b'0'..=b'9')) => {
                if !serde_json::from_str::<f64>(a).ok().zip(serde_json::from_str::<f64>(b).ok())
                    .is_some_and(|(a, b)| a == b)
                {
                    return false;
                }
            }
            _ => return false,
        }
    }
    true
}

fn changed(a: &Object<'_>, b: &Object<'_>, field: &str) -> bool {
    !same_json(token(a, field), token(b, field))
}

fn differs(a: &Object<'_>, b: &Object<'_>, field: &str) -> bool {
    match (a.get(field), b.get(field)) {
        (Some(a), Some(b)) => !same_json(a.get(), b.get()),
        (None, None) => false,
        _ => true,
    }
}

fn same_fields(a: &Object<'_>, b: &Object<'_>) -> bool {
    a.len() == b.len() && a.iter().all(|(key, value)| {
        b.get(key).is_some_and(|other| same_json(value.get(), other.get()))
    })
}

fn truthy(value: &str) -> bool {
    match value.as_bytes().first() {
        Some(b'-' | b'0'..=b'9') => {
            serde_json::from_str::<Number>(value)
                .ok()
                .and_then(|n| n.as_f64())
                != Some(0.0)
        }
        _ => !matches!(value, "null" | "false" | "\"\""),
    }
}

fn string(value: &str) -> Option<String> {
    serde_json::from_str(value).ok()
}

// Join raw JSON string contents so a legacy unpaired UTF-16 code unit in an
// image or layer name survives the history round trip unchanged.
fn detail(values: impl IntoIterator<Item = impl AsRef<str>>, separator: &str) -> Box<RawValue> {
    let parts = values
        .into_iter()
        .map(|value| {
            let text = value.as_ref();
            text.strip_prefix('"')
                .and_then(|text| text.strip_suffix('"'))
                .unwrap_or_default()
                .to_owned()
        })
        .collect::<Vec<_>>();
    RawValue::from_string(format!("\"{}\"", parts.join(separator))).expect("JSON string fragments")
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Stroke<'a> {
    #[serde(borrow)]
    stroke_block: Option<&'a RawValue>,
    count: Option<usize>,
}

fn stroke_count(strokes: &[&RawValue]) -> usize {
    strokes
        .iter()
        .map(
            |stroke| match serde_json::from_str::<Stroke>(stroke.get()) {
                Ok(stroke) if stroke.stroke_block.is_some() => stroke.count.unwrap_or(1),
                _ => 1,
            },
        )
        .sum()
}

fn counts(layers: &[Object<'_>], field: &str) -> Result<usize> {
    layers.iter().try_fold(0, |total, layer| {
        Ok(total + stroke_count(&array(layer.get(field))?))
    })
}

fn stroke_label(stroke: Option<&&RawValue>) -> Result<&'static str> {
    let stroke = fields(stroke)?;
    let flag = |key| truthy(token(&stroke, key));
    Ok(if stroke.contains_key("strokeBlock") {
        "绘制记录"
    } else if flag("flood") {
        "油漆桶"
    } else if flag("clone") {
        "仿制图章"
    } else if flag("transformUV") {
        "自由变换"
    } else if flag("clearUV") {
        if flag("cut") {
            "剪切选区"
        } else {
            "清除选区"
        }
    } else if flag("rect") {
        "填充颜色"
    } else if flag("erase") {
        "橡皮擦"
    } else {
        "画笔"
    })
}

fn adjustment(value: &Object<'_>) -> Option<(&'static str, bool)> {
    let kind = string(token(value, "type"))?;
    let spec = crate::adjustment_schema::SCHEMA["adjustments"].get(kind)?;
    Some((spec["label"].as_str()?, spec["filter"] == true))
}

fn added_stroke<'a>(a: &Object<'_>, b: &Object<'a>, key: &str) -> Option<&'a RawValue> {
    let suffix = appended(token(a, key), token(b, key))?;
    // Batched edits, compaction and legacy reordering use the full comparison.
    let stroke = serde_json::from_str::<&RawValue>(suffix).ok()?;
    (stroke_count(&[stroke]) > 0).then_some(stroke)
}

fn image_layer(
    a: Option<&Object<'_>>,
    b: Option<&Object<'_>>,
) -> Result<String> {
    let (Some(a), Some(b)) = (a, b) else {
        if let Some(a) = a {
            return Ok(if token(a, "kind") == "\"group\"" {
                "删除图层组"
            } else {
                "删除图像层"
            }
            .into());
        }
        let b = b.expect("one image layer exists");
        if truthy(token(b, "adjustment")) {
            let effect = fields(b.get("adjustment"))?;
            return Ok(match adjustment(&effect) {
                Some((label, true)) => format!("添加{label}"),
                Some((label, false)) => format!("新建{label}调整"),
                None => "新建图层调整".into(),
            });
        }
        return Ok(match token(b, "kind") {
            "\"pixel\"" => "新建像素层",
            "\"image\"" if truthy(token(b, "text")) => "新建文字层",
            "\"image\"" => "置入图片",
            "\"gradient\"" => "新建渐变层",
            "\"shape\"" => "绘制形状",
            "\"group\"" => "新建图层组",
            _ => "新建图像层",
        }
        .into());
    };
    if differs(a, b, "kind") && truthy(token(b, "raster")) {
        return Ok("栅格化图层".into());
    }
    if let Some(stroke) = added_stroke(a, b, "strokes") {
        return Ok(stroke_label(Some(&stroke))?.into());
    }
    if changed(a, b, "strokes") {
        let strokes = array(b.get("strokes"))?;
        if stroke_count(&strokes) > stroke_count(&array(a.get("strokes"))?) {
            return Ok(stroke_label(strokes.last())?.into());
        }
    }
    for (field, yes, no) in [
        ("name", "重命名图层", "重命名图层"),
        ("visible", "显示图层", "隐藏图层"),
        ("locked", "锁定图层", "解锁图层"),
        ("parentId", "移动图层组归属", "移动图层组归属"),
        ("alphaLocked", "锁定透明像素", "解锁透明像素"),
        ("clipped", "创建剪贴蒙版", "释放剪贴蒙版"),
    ] {
        if differs(a, b, field) {
            return Ok(if truthy(token(b, field)) { yes } else { no }.into());
        }
    }
    let has_mask = |layer: &Object<'_>| {
        truthy(token(layer, "maskEnabled"))
            || token(layer, "maskStrokes").starts_with('[')
            || truthy(token(layer, "maskGradient"))
    };
    if has_mask(a) != has_mask(b) {
        return Ok(if has_mask(b) {
            "添加图层蒙版"
        } else {
            "删除图层蒙版"
        }
        .into());
    }
    if differs(a, b, "maskEnabled") {
        return Ok(if truthy(token(b, "maskEnabled")) {
            "启用图层蒙版"
        } else {
            "停用图层蒙版"
        }
        .into());
    }
    if differs(a, b, "maskLinked") {
        return Ok(if token(b, "maskLinked") == "false" {
            "解除蒙版链接"
        } else {
            "链接蒙版"
        }
        .into());
    }
    let pose = ["x", "y", "rotation", "scale"]
        .into_iter()
        .any(|key| differs(a, b, key));
    if changed(a, b, "maskTransform") && !pose && !changed(a, b, "strokes") {
        return Ok("变换蒙版".into());
    }
    if differs(a, b, "maskDensity") || differs(a, b, "maskFeather") {
        return Ok("调整蒙版属性".into());
    }
    if changed(a, b, "maskGradient") {
        return Ok("编辑渐变蒙版".into());
    }
    if added_stroke(a, b, "maskStrokes").is_some() {
        return Ok("绘制蒙版".into());
    }
    let mask_changed = changed(a, b, "maskStrokes");
    if mask_changed
        && stroke_count(&array(b.get("maskStrokes"))?) > stroke_count(&array(a.get("maskStrokes"))?)
    {
        return Ok("绘制蒙版".into());
    }
    if mask_changed || differs(a, b, "maskBase") {
        return Ok("编辑图层蒙版".into());
    }
    if changed(a, b, "adjustment") {
        let effect = fields(b.get("adjustment"))?;
        return Ok(format!(
            "调整{}",
            adjustment(&effect).map_or("图层", |(label, _)| label)
        ));
    }
    for (key, label) in [
        ("shape", "编辑形状"),
        (
            "warp",
            if truthy(token(b, "warp")) {
                "图层变形"
            } else {
                "重置图层变形"
            },
        ),
        ("gradient", "编辑渐变"),
        ("text", "编辑文字"),
    ] {
        if changed(a, b, key) {
            return Ok(label.into());
        }
    }
    Ok(if differs(a, b, "blend") {
        "更改混合模式"
    } else if differs(a, b, "opacity") {
        "调整不透明度"
    } else if pose || changed(a, b, "stretch") {
        "自由变换"
    } else {
        "修改图像层"
    }
    .into())
}

fn layer_records<'a>(value: Option<&&'a RawValue>) -> Result<Vec<Object<'a>>> {
    match value.map(|raw| raw.get()) {
        None | Some("null") => Ok(Vec::new()),
        Some(raw) => Ok(serde_json::from_str::<Vec<Option<Object<'a>>>>(raw)?
            .into_iter().map(Option::unwrap_or_default).collect()),
    }
}

fn indexed_image_layers<'a>(value: Option<&&'a RawValue>) -> Result<IndexMap<Vec<u16>, Object<'a>>> {
    Ok(layer_records(value)?
        .into_iter()
        .map(|layer| {
            let id = token(&layer, "id");
            (units(id).unwrap_or_else(|| id.encode_utf16().collect()), layer)
        })
        .collect())
}

fn image_documents(a: &Object<'_>, b: &Object<'_>) -> Result<Vec<Change>> {
    let mut result = Vec::new();
    for id in b.keys().chain(a.keys()).collect::<IndexSet<_>>() {
        if token(a, id) == token(b, id) {
            continue;
        }
        let previous = fields(a.get(id))?;
        let image = fields(b.get(id))?;
        let name = token(&image, "name");
        let mut push = |label: &str, value: Box<RawValue>| {
            result.push(Change {
                label: label.into(),
                detail: value,
            })
        };
        if previous.is_empty() || image.is_empty() {
            let (label, name) = if previous.is_empty() {
                ("新建图像", name)
            } else {
                ("删除图像", token(&previous, "name"))
            };
            push(label, detail([name], ""));
            continue;
        }
        let frame = |doc: &Object<'_>| {
            serde_json::from_str::<[f64; 4]>(token(doc, "frame")).unwrap_or_else(|_| {
                let value = |key| serde_json::from_str(token(doc, key)).unwrap_or(GRID);
                default_frame(value("width"), value("height"))
            })
        };
        let frame_changed = frame(&previous) != frame(&image);
        if frame_changed
            || differs(&previous, &image, "width")
            || differs(&previous, &image, "height")
        {
            let dims = raw(&format!(
                "{} × {}",
                token(&image, "width"),
                token(&image, "height")
            ));
            push(
                if frame_changed {
                    "修改画布边界"
                } else {
                    "缩放图像"
                },
                detail([name, dims.get()], " · "),
            );
        }
        if differs(&previous, &image, "name") {
            push("重命名图像", detail([name], ""));
        }
        if differs(&previous, &image, "colorSpace") {
            push("切换图像颜色空间", detail([name], ""));
        }
        if changed(&previous, &image, "layerComps") {
            push("图层复合", detail([name], ""));
        }
        if changed(&previous, &image, "selections") {
            let old = layer_records(previous.get("selections"))?;
            let next = layer_records(image.get("selections"))?;
            let find = |from: &[Object<'_>], to: &[Object<'_>]| {
                from.iter()
                    .map(|entry| token(entry, "name"))
                    .find(|name| !to.iter().any(|entry| same_json(token(entry, "name"), name)))
                    .map(str::to_owned)
            };
            let saved = find(&next, &old);
            let label = if saved.is_some() {
                "保存选区"
            } else {
                "删除选区"
            };
            let selection = saved.or_else(|| find(&old, &next));
            push(
                label,
                detail(
                    std::iter::once(name)
                        .chain(selection.as_deref())
                        .filter(|value| truthy(value)),
                    " · ",
                ),
            );
        }
        if token(&previous, "layers") != token(&image, "layers") {
            // Parse each layer once. Semantic equality is still checked per
            // field so differences in legacy JSON spelling do not add edits.
            let a = indexed_image_layers(previous.get("layers"))?;
            let b = indexed_image_layers(image.get("layers"))?;
            let mut changed = false;
            for id in b.keys().chain(a.keys()).collect::<IndexSet<_>>() {
                let left = a.get(id);
                let right = b.get(id);
                if left.zip(right).is_some_and(|(a, b)| same_fields(a, b)) {
                    continue;
                }
                let layer = right.or(left).expect("one image layer exists");
                let label = image_layer(left, right)?;
                push(&label, detail([name, token(layer, "name")], " · "));
                changed = true;
            }
            if !changed && !a.keys().eq(b.keys()) {
                push("调整图像图层顺序", detail([name], ""));
            }
        }
    }
    Ok(result)
}

pub(super) fn changed_glb(before: Option<&RawValue>, after: Option<&RawValue>) -> Result<bool> {
    let a = object(before)?;
    let b = object(after)?;
    if !same_json(token(&a, "format"), "\"glb\"") || !same_json(token(&b, "format"), "\"glb\"") {
        return Ok(false);
    }
    let digest = |source: &Object<'_>| -> Result<Option<String>> {
        let files = fields(source.get("files"))?;
        Ok(string(token(source, "reviewSource"))
            .and_then(|key| string(token(&files, &key)))
            .filter(|digest| !digest.is_empty()))
    };
    Ok(digest(&a)?.zip(digest(&b)?).is_some_and(|(a, b)| a != b))
}

fn graph_change(a: &Object<'_>, b: &Object<'_>) -> Result<&'static str> {
    let a = fields(a.get("materialGraph"))?;
    let b = fields(b.get("materialGraph"))?;
    if a.is_empty() || b.is_empty() {
        return Ok(if a.is_empty() {
            "启用节点材质"
        } else {
            "移除节点材质"
        });
    }
    let mut old = layer_records(a.get("nodes"))?;
    let mut next = layer_records(b.get("nodes"))?;
    if old.len() != next.len() {
        return Ok(if old.len() < next.len() {
            "添加材质节点"
        } else {
            "删除材质节点"
        });
    }
    if changed(&a, &b, "links") {
        return Ok("调整节点连线");
    }
    for node in old.iter_mut().chain(next.iter_mut()) {
        node.shift_remove("x");
        node.shift_remove("y");
    }
    let only_position = old.iter().zip(&next).all(|(a, b)| same_fields(a, b));
    Ok(if only_position {
        "移动材质节点"
    } else {
        "修改节点参数"
    })
}

pub(super) fn describe(
    before: &RawValue,
    after: &RawValue,
) -> Result<Change> {
    let before = object(Some(before))?;
    let after = object(Some(after))?;
    describe_fields(&before, &after)
}

pub(super) fn describe_fields(before: &Object<'_>, after: &Object<'_>) -> Result<Change> {
    let a = fields(before.get("paint"))?;
    let b = fields(after.get("paint"))?;
    let mut labels = Vec::new();
    if changed_glb(before.get("source").copied(), after.get("source").copied())? {
        labels.push("更新工程模型".into());
    }
    if changed(before, after, "modeling") {
        labels.push("模型编辑".into());
    }
    if changed(&a, &b, "renderPreset") {
        labels.push(
            if truthy(token(&b, "renderPreset")) {
                "保存工程渲染预设"
            } else {
                "移除工程渲染预设"
            }
            .into(),
        );
    }
    let from = fields(a.get("textureSets"))?;
    let to = fields(b.get("textureSets"))?;
    for name in from.keys().chain(to.keys()).collect::<IndexSet<_>>() {
        if changed(&from, &to, name) {
            labels.push(format!("编辑纹理集 · {name}"));
        }
    }
    for (key, label) in [
        ("sourceMaterials", "调整模型材质"),
        ("renderVisibility", "调整物体渲染显隐"),
        ("renderOptics", "调整相机景深"),
        ("renderLighting", "调整灯光与环境"),
        ("renderCamera", "调整渲染相机"),
        ("animation", "编辑动画"),
        ("renderRegion", "调整相机渲染区域"),
    ] {
        if changed(&a, &b, key) {
            labels.push(label.into());
        }
    }
    if changed(&a, &b, "assets") && fields(b.get("assets"))?.len() > fields(a.get("assets"))?.len()
    {
        labels.push("导入素材".into());
    }
    if changed(&a, &b, "materialGraph") {
        labels.push(graph_change(&a, &b)?.into());
    }
    for (key, label) in [
        ("materials", "材质库编辑"),
        ("brushes", "笔刷库编辑"),
        ("drawingPalette", "工程配色"),
    ] {
        if changed(&a, &b, key) {
            labels.push(label.into());
        }
    }
    let images = fields(b.get("imageDocuments"))?;
    let changes = if token(&a, "imageDocuments") != token(&b, "imageDocuments") {
        image_documents(&fields(a.get("imageDocuments"))?, &images)?
    } else {
        Vec::new()
    };
    labels.extend(
        changes
            .iter()
            .map(|change| change.label.clone())
            .collect::<IndexSet<_>>(),
    );
    let left = layer_records(a.get("layers"))?;
    let right = layer_records(b.get("layers"))?;
    let strokes = counts(&right, "strokes")?;
    let mask_strokes = counts(&right, "maskStrokes")?;
    if left.len() != right.len() {
        labels.push(
            if left.len() < right.len() {
                "新建图层"
            } else {
                "删除图层"
            }
            .into(),
        );
    }
    if changed(&a, &b, "layers") {
        if counts(&left, "strokes")? != strokes {
            labels.push("绘制记录".into());
        }
        if counts(&left, "maskStrokes")? != mask_strokes {
            labels.push("蒙版绘制".into());
        }
    }
    if changed(&a, &b, "base") {
        labels.push("底层材质".into());
    }
    if labels.is_empty() && changed(&a, &b, "layers") {
        labels.push("图层属性或顺序".into());
    }
    labels.truncate(3);
    let detail = if changes.is_empty() {
        let model = fields(after.get("modeling"))?;
        let steps = array(model.get("steps"))?.len();
        let mut parts = Vec::new();
        for (count, label) in [
            (strokes + mask_strokes, "条绘制记录"),
            (steps, "项模型编辑"),
            (images.len(), "个图像文档"),
        ] {
            if count != 0 {
                parts.push(format!("{count} {label}"));
            }
        }
        raw(&parts.join(" · "))
    } else {
        detail(
            changes
                .iter()
                .map(|change| change.detail.get())
                .collect::<IndexSet<_>>()
                .into_iter()
                .take(2),
            "、",
        )
    };
    Ok(Change {
        label: if labels.is_empty() {
            "工程编辑".into()
        } else {
            labels.join(" · ")
        },
        detail,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn appended_marks_keep_exact_labels_and_legacy_fallbacks() {
        let first: Object<'_> = serde_json::from_str(
            r#"{"strokes":[{"strokeBlock":"opaque","count":12}],"maskStrokes":[{}]}"#,
        ).unwrap();
        for (keys, expected) in [
            (r#"{"strokes":[{"strokeBlock":"opaque","count":12},{"erase":true}]}"#, "橡皮擦"),
            (r#"{"strokes":[{"strokeBlock":"opaque","count":12},{"rect":true},{}]}"#, "画笔"),
            (r#"{"strokes":[{"count":12,"strokeBlock":"opaque"},{"flood":true}]}"#, "油漆桶"),
            (r#"{"strokes":[{"strokeBlock":"new","count":14}]}"#, "绘制记录"),
            (r#"{"maskStrokes":[{},{"erase":true}]}"#, "绘制蒙版"),
        ] {
            let mut second = first.clone();
            second.extend(serde_json::from_str::<Object<'_>>(keys).unwrap());
            assert_eq!(image_layer(Some(&first), Some(&second)).unwrap(), expected);
        }
        assert!(same_json(r#"[{"n":1}]"#, r#"[{"n":1.0}]"#));
        assert!(!same_json("[1]", "[1,2]"));
        assert!(!same_json("[1,2]", "[1]"));
    }
}
