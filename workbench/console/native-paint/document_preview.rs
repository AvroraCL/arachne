//! Complete drawing previews and snapshot PNGs from the native compositor.

use crate::document_dimensions::EDITING_SIDE;
use crate::document_raster::{
    clipboard_selection, render_document, render_mask_preview, DocumentInput, OutputFrame,
};
use crate::framed_document::{encode_clipboard, encode_frame_png, write_rgba_frame};
use crate::opacity_planes::{render_backdrop_planes, Plane};
use crate::preview_wire::write_live_reply;
use crate::selection_request::{
    render_composed_selection, render_edge_view, render_selection_preview, ComposedSelection,
    EdgeViewOptions, PreviewRequest,
};
use crate::uv_selection::SelectionShape;
use serde::Deserialize;
use std::io::{BufRead, Read, Write};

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
    image_selection_sample: Option<ComposedSelection>,
    image_edge_view: Option<EdgeViewOptions>,
}

#[derive(Deserialize)]
struct ClipboardRegion {
    rect: [f64; 4],
    #[serde(flatten)]
    shape: SelectionShape,
}

pub fn write_document_preview(input: impl Read, output: impl Write) -> Result<()> {
    render(serde_json::from_reader(input)?, output)
}

#[derive(Deserialize)]
struct PreviewJob {
    id: u64,
    config: serde_json::Value,
}

#[derive(Deserialize)]
#[serde(tag = "command", content = "input")]
enum PreviewInput {
    #[serde(rename = "image-selection-preview")]
    Selection(PreviewRequest),
    #[serde(rename = "image-preview")]
    Drawing(Request),
}

pub fn run_document_previews(mut input: impl BufRead, mut output: impl Write) -> Result<()> {
    let mut line = String::new();
    while input.read_line(&mut line)? != 0 {
        let job: PreviewJob = serde_json::from_str(&line)?;
        line.clear();
        let mut bytes = Vec::new();
        let result = match serde_json::from_value(job.config) {
            Ok(PreviewInput::Selection(config)) => render_selection_preview(config, &mut bytes),
            Ok(PreviewInput::Drawing(config)) => render(config, &mut bytes),
            Err(error) => Err(error.into()),
        };
        match result {
            Ok(()) => write_live_reply(&mut output, job.id, &bytes, false)?,
            Err(error) => write_live_reply(&mut output, job.id, error.to_string().as_bytes(), true)?,
        }
    }
    Ok(())
}

fn render(mut request: Request, mut output: impl Write) -> Result<()> {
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
    if let Some(selection) = request.image_selection_sample {
        output.write_all(&render_composed_selection(drawing, selection, resolution)?)?;
    } else if let Some(view) = request.image_edge_view {
        output.write_all(&render_edge_view(drawing, resolution, view)?)?;
    } else if let Some(planes) = request.image_opacity_planes {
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn warm_worker_frames_a_failed_request_then_renders_the_next_selection() {
        let jobs = concat!(
            "{\"id\":4,\"config\":{\"command\":\"image-preview\",\"input\":{}}}\n",
            "{\"id\":5,\"config\":{\"command\":\"image-selection-preview\",\"input\":",
            "{\"view\":\"mask\",\"frame\":[2010,2010,16,24],\"width\":16,\"height\":24,\"assets\":{}}}}\n",
        );
        let mut replies = Vec::new();
        run_document_previews(jobs.as_bytes(), &mut replies).unwrap();
        let mut input = replies.as_slice();
        let mut frame = |id| {
            let mut header = [0; 12];
            input.read_exact(&mut header).unwrap();
            assert_eq!(u64::from_le_bytes(header[..8].try_into().unwrap()), id);
            let status = u32::from_le_bytes(header[8..].try_into().unwrap());
            let (body, rest) = input.split_at((status & 0x3fff_ffff) as usize);
            input = rest;
            (status >> 30, body)
        };
        let (error, message) = frame(4);
        assert_eq!(error, 1);
        assert!(std::str::from_utf8(message).unwrap().contains("missing field"));
        let (status, png) = frame(5);
        assert_eq!(status, 0);
        assert_eq!(&png[..8], b"\x89PNG\r\n\x1a\n");
        assert!(input.is_empty());
    }
}
