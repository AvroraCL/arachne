//! Complete drawing previews and snapshot PNGs from the native compositor.

use crate::selection_request::uv_mask;
use crate::asset_png::{stage_project_png, Asset};
use crate::color_pixels::ColorEncoding;
use crate::curve_histogram::Histogram;
use crate::document_dimensions::EDITING_SIDE;
use crate::document_raster::{
    clipboard_selection, render_brush_preview, render_document, render_document_strip,
    render_document_window, render_layout_probe,
    render_mask_preview, DocumentInput, LayoutProbe, OutputFrame,
};
use crate::framed_document::{rgba_bands, write_clipboard, write_frame_png, write_rgba_frame};
use crate::live_inputs::{LiveFiles, PreviewJob};
use crate::opacity_planes::{render_backdrop_planes, Plane};
use crate::preview_wire::write_live_reply;
use crate::selection_request::{
    render_composed_selection, render_edge_view, render_selection_preview, ComposedSelection,
    EdgeViewOptions, PreviewRequest,
};
use crate::uv_selection::SelectionShape;
use flate2::{write::GzEncoder, Compression};
use serde::Deserialize;
use std::fs::File;
use std::io::{BufRead, BufWriter, Read, Write};
use std::path::Path;

type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Request {
    #[serde(flatten)]
    document: DocumentInput,
    live_resolution: usize,
    #[serde(default)]
    image_png: bool,
    png_depth: Option<u8>,
    mask_layer_id: Option<String>,
    native_mask_stack: Option<crate::selection_request::NativeStack>,
    #[serde(default)]
    image_histogram: bool,
    #[serde(default)]
    image_level_inputs: bool,
    image_hue_sample: Option<[f64; 2]>,
    image_inspect_mask: Option<String>,
    clipboard_region: Option<ClipboardRegion>,
    image_opacity_planes: Option<Vec<Plane>>,
    image_selection_sample: Option<ComposedSelection>,
    image_edge_view: Option<EdgeViewOptions>,
    #[serde(default)]
    image_thumbnail: bool,
    image_native_region: Option<[usize; 4]>,
    #[serde(default)]
    image_exact_sample: bool,
    image_window: Option<ImageWindow>,
    #[serde(default)]
    image_window_only: bool,
    image_brush_tile: Option<BrushTile>,
    image_layout_probe: Option<LayoutProbe>,
}

#[derive(Deserialize)]
#[serde(untagged)]
enum ImageWindow {
    Square([usize; 3]),
    Strip([usize; 4]),
}

fn sample_hue(pixels: &[[f32; 4]], side: usize, space: &str, point: [f64; 2]) -> Option<u16> {
    let [x, y] = point.map(|axis| ((axis * side as f64) as usize).min(side - 1));
    let index = (side - 1 - y) * side + x;
    let mut sample = [[0; 4]];
    ColorEncoding::working(space).write(&pixels[index..=index], &mut sample, |out, pixel| *out = pixel);
    let [r, g, b, alpha] = sample[0].map(f64::from);
    let max = r.max(g).max(b);
    let chroma = max - r.min(g).min(b);
    if alpha == 0.0 || chroma < 4.0 {
        return None;
    }
    let sector = if max == r { (g - b) / chroma }
        else if max == g { (b - r) / chroma + 2.0 }
        else { (r - g) / chroma + 4.0 };
    Some(((sector * 60.0 + 360.0).round() as u16) % 360)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct BrushTile {
    layer_id: String,
    window: [usize; 3],
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ClipboardRegion {
    rect: [f64; 4],
    board_crop: Option<[usize; 4]>,
    #[serde(default)]
    native: bool,
    #[serde(default)]
    wide: bool,
    #[serde(flatten)]
    shape: SelectionShape,
}

pub fn write_document_preview(input: impl Read, output: impl Write) -> Result<()> {
    render(serde_json::from_reader(input)?, output)
}

pub fn prepare_document_asset(input: impl Read, folder: &Path) -> Result<Asset> {
    let request: Request = serde_json::from_reader(input)?;
    if !request.image_png {
        return Err("图像快照格式无效".into());
    }
    let file = folder.join("document.png");
    if let Some(id) = request.mask_layer_id.as_deref() {
        let mut drawing = request.document;
        drawing.merge_documents();
        let image = drawing.embedded_documents.get(&drawing.image_document_id).ok_or("找不到图像文档")?;
        if request.png_depth != Some(16) || image["bitDepth"] != 16 {
            return Err("选区快照需要 16 位蒙版".into());
        }
        // Commit only visible coverage. Reuse PSD/PNG's native grayscale
        // sampler, including row streaming, offsets and the outside default.
        let mut out = BufWriter::new(File::create(&file)?);
        if let Some(stack) = request.native_mask_stack {
            stack.write_png(&drawing, &mut out)?;
        } else if id != "uvSelectionMask" || !uv_mask::write(image, &mut out)? {
            crate::layered::write_mask_export(&drawing, id, &mut out)?;
        }
        out.flush()?;
    } else if request.png_depth == Some(16) {
        // Bake coverage in the working space, before display conversion.
        let mut drawing = request.document;
        drawing.merge_documents();
        let mut out = BufWriter::new(File::create(&file)?);
        if !crate::document_raster::precision::write_png(&drawing, true, None, &mut out)? {
            return Err("无法按原始精度保存蒙版结果".into());
        }
        out.flush()?;
    } else {
        render(request, BufWriter::new(File::create(&file)?))?;
    }
    stage_project_png(&file, folder)
}

pub fn prepare_document_selection(input: impl Read, folder: &Path, output: impl Write) -> Result<()> {
    let mut request: Request = serde_json::from_reader(input)?;
    let selection = request.image_selection_sample.ok_or("选区修改参数无效")?;
    if request.live_resolution != EDITING_SIDE {
        return Err("图像预览尺寸无效".into());
    }
    request.document.merge_documents();
    render_composed_selection(&request.document, selection, request.live_resolution)?
        .stage(folder, output)
}

#[derive(Deserialize)]
#[serde(tag = "command", content = "input")]
enum PreviewInput {
    #[serde(rename = "image-selection-preview")]
    Selection(PreviewRequest),
    #[serde(rename = "image-preview")]
    Drawing(Request),
    #[serde(rename = "image-preview-paths", alias = "image-preview-mask-paths")]
    Paths(Request),
    #[serde(rename = "image-move-tiles")]
    MoveTiles(MoveTiles),
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct MoveTiles {
    image_move_tiles: [[Request; 2]; 2],
}

pub fn run_document_previews(mut input: impl BufRead, mut output: impl Write) -> Result<()> {
    let mut line = String::new();
    let mut files = LiveFiles::default();
    while input.read_line(&mut line)? != 0 {
        let job = PreviewJob::from_line(&line)?;
        line.clear();
        let limit = job.config["tileCacheBytes"].as_u64().unwrap_or(0);
        let used = crate::document_raster::set_preview_cache_limit(limit);
        if job.config["command"] == "image-cache" {
            write_live_reply(&mut output, job.id, used.to_string().as_bytes(), false, false)?;
            continue;
        }
        if job.check_inputs {
            if let Some(input) = job.config.get("input") {
                if let Err(error) = files.verify(input) {
                    write_live_reply(&mut output, job.id, error.as_bytes(), true, false)?;
                    continue;
                }
            }
        }
        let mut bytes = Vec::new();
        let mut window = false;
        let result = match serde_json::from_value(job.config) {
            Ok(PreviewInput::Selection(config)) => render_selection_preview(config, &mut bytes),
            Ok(PreviewInput::Drawing(config)) => {
                window = config.image_window.is_some();
                render(config, &mut bytes)
            }
            Ok(PreviewInput::Paths(config)) if job.check_inputs => {
                window = config.image_window.is_some();
                crate::document_raster::preview_links(&config.document)
                    .and_then(|_links| render(config, &mut bytes))
            }
            Ok(PreviewInput::Paths(_)) => Err("实时预览引用需要校验".into()),
            Ok(PreviewInput::MoveTiles(config)) => render_move_tiles(config, &mut bytes),
            Err(error) => Err(error.into()),
        };
        match result {
            Ok(()) => write_live_reply(&mut output, job.id, &bytes, false, window)?,
            Err(error) => write_live_reply(&mut output, job.id, error.to_string().as_bytes(), true, false)?,
        }
    }
    Ok(())
}

fn render_move_tiles(config: MoveTiles, output: &mut Vec<u8>) -> Result<()> {
    // Each moving layer's background and content share one worker slot.
    let pairs = std::thread::scope(|scope| -> Result<_> {
        let jobs = config.image_move_tiles.map(|pair| scope.spawn(move || {
            pair.map(|mut request| -> std::result::Result<Vec<u8>, String> {
                let Some(ImageWindow::Square(window)) = request.image_window else {
                    return Err("移动图层缺少局部预览范围".into());
                };
                let mut tile = Vec::new();
                request.document.merge_documents();
                render_document_window(&request.document, window, None, &mut tile)
                    .map_err(|error| error.to_string())?;
                Ok(tile)
            })
        }));
        let [first, second] = jobs.map(|job| job.join().map_err(|_| "无法生成移动图层预览"));
        Ok([first?, second?])
    })?;
    let tiles = pairs.into_iter().flatten().collect::<std::result::Result<Vec<_>, _>>()?;
    if tiles.iter().any(Vec::is_empty) {
        return Ok(());
    }
    let mut stream = GzEncoder::new(output, Compression::new(3));
    for tile in tiles {
        // The move packet already carries tile dimensions in the request.
        stream.write_all(&tile[1..])?;
    }
    stream.finish()?;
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
    if request.image_hue_sample.is_some_and(|point| {
        resolution != 512 || request.document.image_view_size.is_some()
            || !point.into_iter().all(|axis| (0.0..=1.0).contains(&axis))
    }) {
        return Err("图像取色坐标无效".into());
    }
    let frame = request
        .document
        .image_view_size
        .map_or(OutputFrame::Grid(resolution), |size| OutputFrame::Preview {
            size,
            resolution: (!request.image_thumbnail).then_some(resolution),
        });
    let drawing = &mut request.document;
    drawing.merge_documents();
    if let Some(region) = request.image_native_region {
        if request.image_exact_sample && request.image_inspect_mask.is_none()
            && region[2] <= 101 && region[3] <= 101
        {
            let mut tile = Vec::new();
            crate::document_raster::render_native_region(drawing, region, None, &mut tile)?;
            if tile.is_empty() {
                return crate::document_raster::precision::sample(drawing, region, output);
            }
            return Ok(output.write_all(&tile)?);
        }
        return crate::document_raster::render_native_region(
            drawing, region, request.image_inspect_mask.as_deref(), output,
        );
    }
    match request.image_window {
        Some(ImageWindow::Square(window)) => {
            if render_document_window(drawing, window, request.image_inspect_mask.as_deref(), &mut output)?
                || request.image_window_only
            {
                return Ok(output.flush()?);
            }
        }
        Some(ImageWindow::Strip(region)) => {
            render_document_strip(drawing, region, &mut output)?;
            return Ok(output.flush()?);
        }
        None => {}
    }
    if let Some(probe) = request.image_layout_probe {
        serde_json::to_writer(&mut output, &render_layout_probe(drawing, resolution, probe)?)?;
    } else if let Some(tile) = request.image_brush_tile {
        output.write_all(&render_brush_preview(drawing, &tile.layer_id, tile.window)?)?;
    } else if let Some(selection) = request.image_selection_sample {
        render_composed_selection(drawing, selection, resolution)?.write_reply(&mut output)?;
    } else if let Some(view) = request.image_edge_view {
        output.write_all(&render_edge_view(drawing, resolution, view)?)?;
    } else if let Some(planes) = request.image_opacity_planes {
        output.write_all(&render_backdrop_planes(drawing, planes)?)?;
    } else if let Some(region) = request.clipboard_region {
        let side = if region.native { EDITING_SIDE * 2 } else { EDITING_SIDE };
        if let Some(crop) = region.board_crop {
            return crate::document_raster::precision::write_board_clipboard(
                drawing, crop, region.rect, region.shape, region.wide, output,
            );
        }
        let mask = clipboard_selection(side, region.rect, &region.shape, &drawing.assets)?;
        let [left, right, bottom, top] = mask.window();
        if left == right || bottom == top {
            return Err("选区内没有可复制的像素".into());
        }
        let crop = [left, side - top, right - left, top - bottom];
        if region.native || region.wide {
            return crate::document_raster::precision::write_clipboard(
                drawing, side, crop, &mask, region.wide, output,
            );
        }
        render_document(
            &drawing.image_document_id,
            &drawing.embedded_documents,
            &drawing.assets,
            OutputFrame::GridRegion(crop),
            |pixels, side, frame, space| {
                write_clipboard(pixels, side, frame, space, &mask, [0, 0, crop[2], crop[3]], &mut output)?;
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
                if let Some(point) = request.image_hue_sample {
                    serde_json::to_writer(&mut output, &sample_hue(pixels, side, working, point))?;
                } else if request.image_histogram {
                    let mut histogram = Histogram::new(request.image_level_inputs);
                    rgba_bands(pixels, side, frame, working, |band| {
                        histogram.extend(band);
                        Ok(())
                    })?;
                    histogram.write(&mut output)?;
                } else if request.image_png {
                    write_frame_png(pixels, side, frame, working, working, &mut output)
                        .map_err(|_| "无法编码图像快照")?;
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
