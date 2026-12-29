//! Render an appearance copy with the drawing renderer, including masks,
//! embedded boards and vector paths. Opacity, blend and clipping belong to
//! the exported stack, so remove them from each isolated leaf before drawing.
mod placed;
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

fn render(
    input: &DocumentInput,
    path: &Path,
    region: Option<[usize; 4]>,
    wide: bool,
    target: &str,
) -> Result<()> {
    let mut file = BufWriter::new(File::create_new(path)?);
    if !precision::write_png_region(input, wide, Some(target), region, &mut file)? {
        if wide {
            return Err("当前图层无法按 16 位精度导出，请先检查图层效果".into());
        }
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
                    target,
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

pub(super) fn prepare(
    dir: &Path,
    reader: impl Read,
    format: &str,
    target: &str,
    keep: bool,
) -> Result<(Stack, usize)> {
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
    let mut count = 0;
    let mut budget = MAX_PIXELS;
    let mut regions = Vec::with_capacity(sources.len());
    for layer in sources {
        let group = layer["kind"] == "group";
        // A channel write depends on existing RGB and alpha. Rendering it
        // into an isolated transparent tile discards the rest of the pixel.
        if let Some(channel) = layer["writeChannel"].as_str() {
            return Err(format!(
                "“{}”单独写入 {} 通道，无法按普通图层交付。请导出合成 PNG，并保留原工程继续编辑",
                layer["name"].as_str().unwrap_or("图层"),
                channel.to_ascii_uppercase()
            )
            .into());
        }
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
        let placed = if keep {
            placed::plan(&input, [w, h], bounds, layer, format)?
        } else {
            None
        };
        if !group {
            let area = if let Some(full) = &placed {
                count += 1;
                full.size[0] * full.size[1]
            } else {
                region.map_or(w * h, |[_, _, width, height]| width * height)
            };
            budget = budget
                .checked_sub(area as u64)
                .ok_or("分层图像占用过大，请减少导出图层或缩小副本尺寸")?;
        }
        regions.push((region, placed));
    }
    if keep && count == 0 {
        return Err("没有可完整保留的原尺寸置入图层，请检查缩放、旋转、像素对齐和图层效果".into());
    }
    let wide = image["bitDepth"] == 16;
    render(&input, &dir.join("merged.png"), None, wide, target)?;
    let active = input.image_document_id.clone();
    let layers = input.embedded_documents.get_mut(&active).unwrap()["layers"].take();
    let Value::Array(layers) = layers else {
        unreachable!()
    };
    let mut tree = Tree::new();
    let single = layers.len() == 1;
    for (i, (mut raw, (region, placed))) in layers.into_iter().zip(regions).enumerate() {
        let id = raw["id"].as_str().ok_or("图层缺少标识")?.to_owned();
        let parent = raw["parentId"].as_str().unwrap_or_default().to_owned();
        let group = raw["kind"] == "group";
        let [x, y] = placed
            .as_ref()
            .map(|full| full.origin)
            .unwrap_or_else(|| region.map_or([0, 0], |r| [r[0] as i32, r[1] as i32]));
        let mut layer = Layer {
            keep_extent: placed.is_some(),
            editing: super::Editing::source(&raw),
            srgb_blend: raw["blendSpace"] == "srgb",
            mask: if format == "psd" {
                super::mask::separate(dir, i, &input, &mut raw, &mut budget)?
            } else {
                None
            },
            name: raw["name"].as_str().unwrap_or("图层").to_owned(),
            visible: raw["visible"] != false,
            clipped: raw["clipped"] == true,
            opacity: raw["opacity"].as_f64().unwrap_or(1.0),
            blend: raw["blend"].as_str().unwrap_or("normal").to_owned(),
            x,
            y,
            children: None,
            file: (!group).then(|| format!("{i:04}.png")),
        };
        // A single unmodified full-frame leaf has already been rendered at
        // the requested depth and profile. A separate PSD mask, crop or
        // placed extent still needs the original isolated pixels.
        if single
            && !group
            && parent.is_empty()
            && layer.visible
            && !layer.clipped
            && layer.opacity == 1.0
            && layer.blend == "normal"
            && layer.mask.is_none()
            && placed.is_none()
            && region.is_none_or(|rect| rect == [0, 0, w, h])
        {
            layer.file = Some("merged.png".into());
        } else if let Some(file) = &layer.file {
            let obj = raw.as_object_mut().ok_or("无效的图层")?;
            obj.remove("parentId");
            obj.remove("clipped");
            raw["opacity"] = Value::from(1.);
            raw["visible"] = Value::from(true);
            raw["blend"] = Value::from("normal");
            if let Some(full) = placed {
                placed::render(&mut input, raw, full.size, &dir.join(file), wide, target)?;
            } else {
                input.embedded_documents.get_mut(&active).unwrap()["layers"] =
                    Value::Array(vec![raw]);
                render(&input, &dir.join(file), region, wide, target)?;
            }
        }
        tree.entry(parent).or_default().push((id, layer));
    }
    let layers = nest(&mut tree, "", 0)?;
    if !tree.is_empty() {
        return Err("图层组引用缺失或循环".into());
    }
    Ok((
        Stack {
            bit_depth: if wide { 16 } else { 8 },
            width: w as u32,
            height: h as u32,
            layers,
        },
        count,
    ))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{document_png, glb_surface_cache::StageDir};
    use serde_json::json;

    #[test]
    fn only_reuse_merged_pixels_for_an_equivalent_isolated_leaf() -> Result<()> {
        let tmp = StageDir::create(&std::env::temp_dir(), "layer-reuse-")?;
        let source = tmp.0.join("source.png");
        let info = document_png::document_png_info(1, 1, png::ColorType::Rgba, 1, &[]);
        std::fs::write(
            &source,
            document_png::encode(info, false, |_| &[30, 90, 200, 117])?,
        )?;
        for (patch, reuse) in [
            (json!({}), true),
            (json!({"visible":false}), false),
            (json!({"opacity":0.5}), false),
            (json!({"blend":"screen"}), false),
            (json!({"scale":1./4096.}), false),
            (json!({"maskEnabled":true,"maskBase":0.4}), false),
        ] {
            let work = StageDir::create(&tmp.0, "case-")?;
            let mut layer = json!({
                "id":"ink","kind":"image","asset":"ink","maskEnabled":false,
                "x":0.5,"y":0.5,"scale":16./4096.,"rotation":0.,
                "stretch":[1.,1.],"visible":true,"opacity":1.,"blend":"normal"
            });
            layer
                .as_object_mut()
                .unwrap()
                .extend(patch.as_object().unwrap().clone());
            let request = json!({
                "imageDocumentId":"board","assets":{"ink":source},
                "paint":{"imageDocuments":{"board":{
                    "colorSpace":"srgb","width":16,"height":16,"layers":[layer]
                }}}
            })
            .to_string();
            let (stack, _) = prepare(&work.0, request.as_bytes(), "psd", "srgb", false)?;
            assert_eq!(
                stack.layers[0].file.as_deref() == Some("merged.png"),
                reuse,
                "{patch}"
            );
            assert_eq!(work.0.join("0000.png").exists(), !reuse, "{patch}");
        }
        Ok(())
    }
}
