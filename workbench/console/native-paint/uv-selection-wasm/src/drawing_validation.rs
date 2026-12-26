//! Check drawing snapshots without sending stroke data through WebAssembly.
use super::document::{valid_document_dimensions, valid_document_frame};
use super::document_command::{valid_name, LIMIT};
use super::document_dimensions::GRID;
use super::drawing_blend_mode::drawing_blend_mode;
use super::drawing_stroke::asset_id;
use super::layer_batch::{identifier, validate_drawing_tree, LAYER_LIMIT};
use super::material_graph::{valid_brush_image, valid_paint_channel, working_space_label};
use super::pen_path::PenPath;
use serde::Deserialize;
use serde_json::{json, Map, Value};
use std::collections::HashSet;

pub(super) mod strokes;
mod geometry;
pub(super) use geometry::gradient_has_extent;

const INVALID: &str = "图像文档无效";
const INVALID_LAYER: &str = "图像图层无效";
pub(super) const LAYER_FIELDS: &[&str] = &[
    "name",
    "visible",
    "locked",
    "alphaLocked",
    "positionLocked",
    "colorTag",
    "writeChannel",
    "opacity",
    "blend",
    "blendSpace",
    "maskEnabled",
    "maskBase",
    "maskGradient",
    "maskRaster",
    "maskDensity",
    "maskFeather",
    "maskLinked",
    "maskTransform",
    "asset",
    "x",
    "y",
    "scale",
    "rotation",
    "stretch",
    "gradient",
    "gradientTransform",
    "adjustment",
    "clipped",
    "shape",
    "warp",
    "blendIf",
    "styles",
    "edgeDecontaminate",
];
const STORED_LAYER_FIELDS: &[&str] = &[
    "renderLink",
    "id",
    "kind",
    "parentId",
    "strokes",
    "maskStrokes",
    "maskWarpSteps",
    "text",
    "textOrigin",
    "textBaseline",
    "embedded",
    "raster",
    "cloneSources",
    "selectionSources",
    "brushSources",
];

#[derive(Deserialize)]
struct Input {
    documents: Map<String, Value>,
    assets: Map<String, Value>,
    bindings: Vec<Value>,
    #[serde(default)]
    fonts: Map<String, Value>,
}

fn exact(value: &Value, keys: &[&str]) -> bool {
    value
        .as_object()
        .is_some_and(|map| map.keys().all(|key| keys.contains(&key.as_str())))
}

fn unit(value: &Value) -> bool {
    value.as_f64().is_some_and(|n| (0.0..=1.0).contains(&n))
}

fn range(value: &Value, min: f64, max: f64) -> bool {
    value.as_f64().is_some_and(|n| (min..=max).contains(&n))
}

pub(super) fn vector<const N: usize>(value: &Value) -> Option<[f64; N]> {
    let values = <&[Value; N]>::try_from(value.as_array()?.as_slice()).ok()?;
    let mut result = [0.0; N];
    for (dest, value) in result.iter_mut().zip(values) {
        *dest = value.as_f64()?;
    }
    Some(result)
}

fn affine(value: &Value) -> bool {
    vector::<6>(value).is_some_and(|[a, b, c, d, x, y]| {
        [a, b, c, d, x, y].into_iter().all(|n| n.abs() <= GRID) && (a * d - b * c).abs() > 1e-12
    })
}

fn dimensions(value: &Value) -> bool {
    valid_document_dimensions(
        value["width"].as_f64().unwrap_or(0.0),
        value["height"].as_f64().unwrap_or(0.0),
    )
}

fn has_asset(map: &Map<String, Value>, id: &Value) -> bool {
    id.as_str().is_some_and(|id| map.contains_key(id))
}

fn raster_asset(map: &Map<String, Value>, id: &Value) -> bool {
    id.as_str().and_then(|id| map.get(id)).is_some_and(|asset| {
        asset["width"].as_f64() == Some(GRID) && asset["height"].as_f64() == Some(GRID)
    })
}

fn assets_pass(list: &Value, check: impl Fn(&Value) -> bool) -> bool {
    list.as_array().is_some_and(|items| items.iter().all(check))
}

fn validate_resources(
    head: &Value,
    assets: &Map<String, Value>,
    pixel: bool,
) -> Result<(), &'static str> {
    if let Some(mask) = head.get("maskRaster") {
        let valid_rect = vector::<4>(&mask["rect"]).is_some_and(|[x0, y0, x1, y1]| {
            x0 < x1 && y0 < y1 && [x0, y0, x1, y1].iter().all(|n| n.abs() <= 32.0)
        });
        if !exact(mask, &["asset", "rect", "inverted", "channel"])
            || !valid_rect
            || mask.get("inverted").is_some_and(|v| !v.is_boolean())
            || mask
                .get("channel")
                .is_some_and(|v| !matches!(v.as_str(), Some("gray" | "alpha")))
            || !asset_id(&mask["asset"])
                .and_then(|id| assets.get(id))
                .is_some_and(dimensions)
        {
            return Err("蒙版底图素材或范围无效");
        }
    }
    if head.get("brushSources").is_some_and(|list| {
        !assets_pass(list, |id| {
            asset_id(id)
                .and_then(|id| assets.get(id))
                .is_some_and(valid_brush_image)
        })
    }) {
        return Err("图层笔刷图片无效");
    }
    if head.get("selectionSources").is_some_and(|list| {
        !assets_pass(list, |id| {
            asset_id(id).is_some() && raster_asset(assets, id)
        })
    }) {
        return Err("图层选区覆盖图无效");
    }
    if head
        .get("raster")
        .is_some_and(|id| !pixel || !raster_asset(assets, id))
    {
        return Err("栅格图层底稿尺寸无效");
    }
    if head.get("cloneSources").is_some_and(|list| {
        !pixel
            || !assets_pass(list, |id| {
                asset_id(id).is_some() && raster_asset(assets, id)
            })
    }) {
        return Err("仿制取样源无效");
    }
    Ok(())
}

fn placement_valid(layer: &Value) -> bool {
    range(&layer["x"], -8.0, 8.0)
        && range(&layer["y"], -8.0, 8.0)
        && range(&layer["scale"], 1.0 / GRID, 4.0)
        && range(&layer["rotation"], -360.0, 360.0)
        && vector::<2>(&layer["stretch"])
            .is_some_and(|stretch| stretch.iter().all(|n| (0.05..=8.0).contains(&n.abs())))
}

fn validate_layer<'a>(
    layer: &'a Value,
    input: &Input,
    ids: &mut HashSet<&'a str>,
) -> Result<(), &'static str> {
    let map = layer.as_object().ok_or(INVALID_LAYER)?;
    let id = layer["id"]
        .as_str()
        .filter(|id| identifier(id))
        .ok_or(INVALID_LAYER)?;
    let kind = layer["kind"].as_str().unwrap_or("");
    let group = kind == "group";
    let pixel = kind == "pixel";
    let image = kind == "image";
    if let Some(link) = layer.get("renderLink") {
        if !image
            || ["text", "embedded", "writeChannel"]
                .iter()
                .any(|key| map.contains_key(*key))
            || !link.as_object().is_some_and(|obj| obj.keys().all(|k| matches!(k.as_str(), "jobId" | "revision" | "pass" | "pick")))
            || link.get("pass").is_some_and(|p| !matches!(p.as_str(), Some("normal" | "depth" | "shadow" | "object" | "material")))
            || link.get("pick").is_some_and(|pick| {
                link.get("pass").is_some()
                    || !pick.as_object().is_some_and(|o| o.len() == 2)
                    || !matches!(pick["kind"].as_str(), Some("object" | "material"))
                    || !pick["name"].as_str().is_some_and(|name| (1..=1024).contains(&name.len()))
            })
            || link["revision"].as_u64().is_none()
            || !link["jobId"].as_str().is_some_and(|id| {
                (1..=100).contains(&id.len())
                    && id
                        .bytes()
                        .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'_' | b'-'))
            })
        {
            return Err("渲染底图关联无效");
        }
    }
    let blend = layer["blend"].as_str().ok_or(INVALID_LAYER)?;
    if !ids.insert(id)
        || !matches!(
            kind,
            "pixel" | "image" | "gradient" | "adjustment" | "shape" | "group"
        )
        || !map.keys().all(|key| {
            LAYER_FIELDS.contains(&key.as_str()) || STORED_LAYER_FIELDS.contains(&key.as_str())
        })
        || valid_name(&layer["name"]).is_none()
        || layer.get("positionLocked").is_some_and(|n| !n.is_boolean())
        || layer.get("colorTag").is_some_and(|tag| !matches!(tag.as_str(),Some("none"|"red"|"orange"|"yellow"|"green"|"blue"|"purple"|"gray")))
        || !unit(&layer["opacity"])
        || !unit(&layer["maskBase"])
        || !["visible", "locked", "maskEnabled"]
            .iter()
            .all(|key| layer[key].is_boolean())
        || layer.get("blendSpace").is_some_and(|space| {
            !matches!(space.as_str(), Some("srgb" | "linear")) || kind == "adjustment"
        })
        || drawing_blend_mode(blend).is_err()
        || blend == "passThrough" && !group
    {
        return Err(INVALID_LAYER);
    }
    validate_resources(layer, &input.assets, pixel)?;
    if let Some(channel) = layer.get("writeChannel") {
        if !(pixel || image) || !matches!(channel.as_str(), Some("r" | "g" | "b" | "a")) {
            return Err("单通道只能用于像素或图像图层，请指定 R、G、B 或 A");
        }
        if !layer["styles"].is_null() || layer["clipped"] == true
            || matches!(blend, "color" | "hue" | "saturation" | "luminosity") {
            return Err("通道图层不支持图层样式、剪贴蒙版或色相类混合");
        }
    }
    if layer
        .get("clipped")
        .is_some_and(|value| !value.is_boolean())
    {
        return Err("剪贴蒙版需要下方的底层");
    }
    if layer
        .get("alphaLocked")
        .is_some_and(|value| !pixel || !value.is_boolean())
    {
        return Err("只有像素图层可以锁定透明度");
    }
    if group
        && ["asset", "x", "y", "scale", "rotation", "stretch"]
            .iter()
            .any(|key| map.contains_key(*key))
    {
        return Err("图层组只能保存组属性与蒙版");
    }
    if layer
        .get("gradientTransform")
        .is_some_and(|value| kind != "gradient" || !affine(value))
    {
        return Err("渐变变换无效");
    }
    if layer.get("maskDensity").is_some_and(|value| !unit(value))
        || layer
            .get("maskFeather")
            .is_some_and(|value| !range(value, 0.0, 256.0))
    {
        return Err("蒙版密度或羽化无效");
    }
    if layer
        .get("maskLinked")
        .is_some_and(|value| !value.is_boolean())
        || layer
            .get("maskTransform")
            .is_some_and(|value| !affine(value))
    {
        return Err("蒙版链接或变换无效");
    }
    if ["textOrigin", "textBaseline"].iter().any(|&field| {
        layer.get(field).is_some_and(|value| {
            !layer["text"].is_object()
                || !vector::<2>(value)
                    .is_some_and(|point| point.iter().all(|n| (0.0..=8192.0).contains(n)))
        })
    }) || (layer.get("textBaseline").is_some() && layer.get("textOrigin").is_none()) {
        return Err("文字锚点无效");
    }
    if let Some(source) = layer.get("embedded") {
        if !image
            || map.contains_key("asset")
            || map.contains_key("text")
            || !exact(source, &["documentId", "width", "height"])
            || !dimensions(source)
            || !source["documentId"]
                .as_str()
                .is_some_and(|id| identifier(id) && input.documents.contains_key(id))
        {
            return Err("内嵌对象源稿无效");
        }
    } else if image && !has_asset(&input.assets, &layer["asset"]) {
        return Err("图像素材无效");
    }
    if (image || kind == "shape") && !placement_valid(layer) {
        return Err("图像层变换无效");
    }
    super::drawing_style::validate_layer(layer, kind, &input.fonts)?;
    geometry::validate_layer(layer, kind)?;
    Ok(())
}

fn validate_paths(paths: &Value) -> Result<(), &'static str> {
    const INVALID_PATH: &str = "路径参数无效或编号重复";
    let mut ids = HashSet::new();
    for path in paths.as_array().ok_or("已保存的路径无效")? {
        let id = path["id"]
            .as_str()
            .filter(|id| identifier(id))
            .ok_or(INVALID_PATH)?;
        if !ids.insert(id)
            || valid_name(&path["name"]).is_none()
            || !exact(path, &["id", "name", "geometry"])
            || !PenPath::deserialize(&path["geometry"]).is_ok_and(|path| path.valid())
        {
            return Err(INVALID_PATH);
        }
    }
    Ok(())
}

fn validate_selections(selections: &Value, assets: &Map<String, Value>) -> Result<(), &'static str> {
    use super::selection_command::{clipped_shape, SAVED_SELECTION_FIELDS};
    let mut names = HashSet::new();
    for selection in selections.as_array().ok_or("已保存的选区无效")? {
        let name = valid_name(&selection["name"]).ok_or("选区名称无效或重复")?;
        if !exact(selection, SAVED_SELECTION_FIELDS) || !names.insert(name) {
            return Err("选区名称无效或重复");
        }
        if clipped_shape(selection, "rect", true).is_none() {
            return Err("选区填充参数无效");
        }
        if let Some(id) = selection.get("coverage") {
            if !raster_asset(assets, id) {
                return Err("选区覆盖图不存在");
            }
            if selection["outline"] != true {
                return Err("已存选区轮廓无效");
            }
        } else if selection.get("outline").is_some() {
            return Err("已存选区轮廓无效");
        }
    }
    Ok(())
}

fn validate(input: Input) -> Result<(), String> {
    if input.documents.len() > LIMIT {
        return Err("工程最多包含 16 个图像文档".into());
    }
    for (id, doc) in &input.documents {
        if !identifier(id)
            || !exact(
                doc,
                &[
                    "name",
                    "width",
                    "height",
                    "frame",
                    "colorSpace",
                    "compositionColorSpace",
                    "bitDepth",
                    "layers",
                    "selections",
                    "paths",
                    "layerComps",
                ],
            )
            || valid_name(&doc["name"]).is_none()
            || doc.get("bitDepth").is_some_and(|v|!matches!(v.as_u64(),Some(8|16)))
            || !dimensions(doc)
            || doc.get("frame").is_some_and(|frame| {
                !vector::<4>(frame).is_some_and(|frame| valid_document_frame(&frame))
            })
            || !doc["colorSpace"]
                .as_str()
                .is_some_and(|space| working_space_label(space).is_some())
            || doc.get("compositionColorSpace").is_some_and(|source| {
                doc["colorSpace"] == "linear" || source == &doc["colorSpace"] ||
                    !source.as_str().is_some_and(|space| space != "linear" && working_space_label(space).is_some())
            })
        {
            return Err(INVALID.into());
        }
        if let Some(views) = doc.get("layerComps") {
            super::drawing_comps::validate(views.as_array().ok_or(INVALID)?)?;
        }
        if let Some(paths) = doc.get("paths") {
            validate_paths(paths)?;
        }
        if let Some(selections) = doc.get("selections") {
            validate_selections(selections, &input.assets)?;
        }
        let layers = doc["layers"]
            .as_array()
            .filter(|layers| layers.len() <= LAYER_LIMIT)
            .ok_or(INVALID)?;
        let mut ids = HashSet::new();
        for layer in layers {
            validate_layer(layer, &input, &mut ids)?;
            if layer["kind"] == "adjustment" {
                super::drawing_adjustment::validate(&layer["adjustment"])?;
            } else if layer.get("adjustment").is_some() {
                return Err("请选择调整图层".into());
            }
        }
        validate_drawing_tree(layers.iter())?;
    }
    for binding in input.bindings {
        let maps = binding["documentMaps"]
            .as_object()
            .filter(|map| map.keys().all(|key| valid_paint_channel(key)))
            .ok_or("图像文档引用无效")?;
        if !maps.is_empty()
            && (binding["kind"] != "fill"
                || maps.values().any(|id| {
                    !id.as_str()
                        .is_some_and(|id| identifier(id) && input.documents.contains_key(id))
                }))
        {
            return Err("图像文档只能绑定到填充层的通道".into());
        }
    }
    Ok(())
}

pub(super) fn process(bytes: &[u8]) -> Value {
    match serde_json::from_slice(bytes)
        .map_err(|_| String::from(INVALID))
        .and_then(validate)
    {
        Ok(()) => Value::Null,
        Err(error) => json!({"error": error}),
    }
}
