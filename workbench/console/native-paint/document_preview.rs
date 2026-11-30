//! Complete drawing previews and snapshot PNGs from the native compositor.

use crate::document_dimensions::EDITING_SIDE;
use crate::document_raster::{
    clipboard_selection, render_document, render_mask_preview, DocumentInput, OutputFrame,
};
use crate::framed_document::{encode_clipboard, encode_frame_png, write_rgba_frame};
use crate::opacity_planes::{render_backdrop_planes, Plane};
use crate::uv_selection::SelectionShape;
use serde::Deserialize;
use std::io::{Read, Write};

type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Request {
    #[serde(flatten)]
    document: DocumentInput,
    live_resolution: usize,
    #[serde(default)]
    image_png: bool,
    image_inspect_mask: Option<String>,
    clipboard_region: Option<ClipboardRegion>,
    image_opacity_planes: Option<Vec<Plane>>,
}

#[derive(Deserialize)]
struct ClipboardRegion {
    rect: [f64; 4],
    #[serde(flatten)]
    shape: SelectionShape,
}

pub fn write_document_preview(input: impl Read, mut output: impl Write) -> Result<()> {
    let mut request: Request = serde_json::from_reader(input)?;
    let resolution = request.live_resolution;
    if !(1..=EDITING_SIDE).contains(&resolution)
        || request.document.image_view_size.is_some_and(|size| {
            size.into_iter()
                .any(|side| !(1..=EDITING_SIDE).contains(&side))
        })
    {
        return Err("图像预览尺寸无效".into());
    }
    let frame = request
        .document
        .image_view_size
        .map_or(OutputFrame::Grid(resolution), |size| OutputFrame::Preview {
            size,
            resolution: Some(resolution),
        });
    let drawing = &mut request.document;
    drawing.merge_documents();
    if let Some(planes) = request.image_opacity_planes {
        output.write_all(&render_backdrop_planes(drawing, planes)?)?;
    } else if let Some(region) = request.clipboard_region {
        let mask = clipboard_selection(region.rect, &region.shape, &drawing.assets)?;
        let [left, right, bottom, top] = mask.window();
        if left == right || bottom == top {
            return Err("选区内没有可复制的像素".into());
        }
        let crop = [left, EDITING_SIDE - top, right - left, top - bottom];
        render_document(
            &drawing.image_document_id,
            &drawing.embedded_documents,
            &drawing.assets,
            OutputFrame::GridRegion(crop),
            |pixels, side, frame, space| {
                output.write_all(&encode_clipboard(pixels, side, frame, space, &mask)?)?;
                Ok(())
            },
        )?;
    } else if let Some(inspect) = request.image_inspect_mask {
        let document = drawing
            .embedded_documents
            .get(&drawing.image_document_id)
            .ok_or("图像文档不存在")?;
        let pixels = render_mask_preview(document, &drawing.assets, frame, &inspect)?;
        output.write_all(pixels.as_flattened())?;
    } else {
        render_document(
            &drawing.image_document_id,
            &drawing.embedded_documents,
            &drawing.assets,
            frame,
            |pixels, side, frame, working| {
                if request.image_png {
                    let png = encode_frame_png(pixels, side, frame, working, working)
                        .map_err(|_| "无法编码图像快照")?;
                    output.write_all(&png)?;
                } else {
                    write_rgba_frame(pixels, side, frame, working, &mut output)?;
                }
                Ok(())
            },
        )?;
    }
    Ok(output.flush()?)
}
