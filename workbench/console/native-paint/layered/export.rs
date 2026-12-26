//! Render an appearance copy with the drawing renderer, including masks,
//! embedded boards and vector paths. Opacity, blend and clipping belong to
//! the exported stack, so remove them from each isolated leaf before drawing.
use super::{Layer, Result, Stack, MAX_DEPTH, MAX_LAYERS, MAX_PIXELS};
use crate::document_raster::{
    drawing_canvas, precision, render_document, DocumentInput, OutputFrame,
};
use crate::framed_document::write_frame_png;
use serde_json::Value;
use std::{
    collections::HashMap,
    fs::File,
    io::{BufWriter, Read, Write},
    path::Path,
};

fn render(input: &DocumentInput, path: &Path, region: Option<[usize; 4]>) -> Result<()> {
    let mut file = BufWriter::new(File::create_new(path)?);
    if !precision::write_png_region(input, false, Some("srgb"), region, &mut file)? {
        render_document(
            &input.image_document_id,
            &input.embedded_documents,
            &input.assets,
            OutputFrame::Canvas,
            |pixels, side, frame, working| {
                // Keep the original placement grid. DrawingScratch is sparse;
                // only the occupied rows need to be visited by the PNG writer.
                let cropped = region.map(|[x, y, w, h]| crate::bicubic_resize::PreviewFrame {
                    origin: [frame.origin[0] + x, frame.origin[1] + y],
                    shape: [w, h],
                    target: [w, h],
                    region: [0., 0., w as f32, h as f32],
                    resize: false,
                });
                write_frame_png(
                    pixels,
                    side,
                    cropped.as_ref().unwrap_or(frame),
                    working,
                    "srgb",
                    &mut file,
                )
                .map_err(|_| "无法转换分层副本的颜色".into())
            },
        )?;
    }
    file.flush()?;
    Ok(())
}

type Tree = HashMap<String, Vec<(String, Layer)>>;
fn nest(by_parent: &mut Tree, parent: &str, depth: usize) -> Result<Vec<Layer>> {
    if depth > MAX_DEPTH {
        return Err("图层组嵌套过深".into());
    }
    by_parent
        .remove(parent)
        .unwrap_or_default()
        .into_iter()
        .map(|(id, mut layer)| {
            if layer.file.is_none() {
                layer.children = Some(nest(by_parent, &id, depth + 1)?);
            }
            Ok(layer)
        })
        .collect()
}

pub(super) fn prepare(dir: &Path, reader: impl Read, format: &str) -> Result<Stack> {
    let mut input: DocumentInput = serde_json::from_reader(reader)?;
    input.merge_documents();
    let image = input
        .embedded_documents
        .get(&input.image_document_id)
        .ok_or("找不到画板")?;
    let ([w, h], bounds) = drawing_canvas(image)?;
    if image["colorSpace"] == "linear" {
        return Err("请将数据贴图导出为 PNG 或 OpenEXR".into());
    }
    let sources = image["layers"].as_array().ok_or("缺少图层")?;
    if sources.is_empty() || sources.len() > MAX_LAYERS {
        return Err("分层副本的图层数量无效".into());
    }
    let mut budget = MAX_PIXELS;
    let mut regions = Vec::with_capacity(sources.len());
    for layer in sources {
        let group = layer["kind"] == "group";
        if layer["kind"] == "adjustment"
            || !layer["blendIf"].is_null()
            || (group
                && ((format != "psd" && layer["maskEnabled"] == true)
                    || !layer["styles"].is_null()))
        {
            return Err(format!(
                "请先合并“{}”的调整、混合条件或组蒙版，或改用 PNG 导出",
                layer["name"].as_str().unwrap_or("图层")
            )
            .into());
        }
        if format == "ora" && layer["clipped"] == true {
            return Err("OpenRaster 无法保留剪贴关系，请先合并相关图层或使用 PSD".into());
        }
        let region = precision::leaf::region([w, h], bounds, layer)?;
        regions.push(region);
        // PSD masks are independent of the color rectangle. They can still
        // cover the entire canvas even on a tiny or empty layer.
        let masked = format == "psd" && super::mask::has_mask(layer);
        if !group || masked {
            let area = if masked {
                w * h
            } else {
                region.map_or(w * h, |[_, _, width, height]| width * height)
            };
            budget = budget
                .checked_sub(area as u64)
                .ok_or("分层图像占用过大，请减少导出图层或缩小副本尺寸")?;
        }
    }
    render(&input, &dir.join("merged.png"), None)?;
    let active = input.image_document_id.clone();
    let layers = input.embedded_documents.get_mut(&active).unwrap()["layers"].take();
    let Value::Array(layers) = layers else {
        unreachable!()
    };
    let mut tree = Tree::new();
    for (i, (mut raw, region)) in layers.into_iter().zip(regions).enumerate() {
        let id = raw["id"].as_str().ok_or("图层缺少标识")?.to_owned();
        let parent = raw["parentId"].as_str().unwrap_or_default().to_owned();
        let group = raw["kind"] == "group";
        let layer = Layer {
            srgb_blend: raw["blendSpace"] == "srgb",
            mask: if format == "psd" {
                super::mask::separate(dir, i, &input, &mut raw)?
            } else {
                None
            },
            name: raw["name"].as_str().unwrap_or("图层").to_owned(),
            visible: raw["visible"] != false,
            clipped: raw["clipped"] == true,
            opacity: raw["opacity"].as_f64().unwrap_or(1.0),
            blend: raw["blend"].as_str().unwrap_or("normal").to_owned(),
            x: region.map_or(0, |r| r[0] as i32),
            y: region.map_or(0, |r| r[1] as i32),
            children: None,
            file: (!group).then(|| format!("{i:04}.png")),
        };
        if let Some(file) = &layer.file {
            let obj = raw.as_object_mut().ok_or("无效的图层")?;
            obj.remove("parentId");
            obj.remove("clipped");
            raw["opacity"] = Value::from(1.);
            raw["visible"] = Value::from(true);
            raw["blend"] = Value::from("normal");
            input.embedded_documents.get_mut(&active).unwrap()["layers"] = Value::Array(vec![raw]);
            render(&input, &dir.join(file), region)?;
        }
        tree.entry(parent).or_default().push((id, layer));
    }
    let layers = nest(&mut tree, "", 0)?;
    if !tree.is_empty() {
        return Err("图层组引用缺失或循环".into());
    }
    Ok(Stack {
        width: w as u32,
        height: h as u32,
        layers,
    })
}
