//! Rasterize authored drawing layers on their original editing grid.

mod alpha;
pub(crate) use alpha::single_image_alpha;
mod detail;
pub(crate) use detail::render_native_region;
mod embedded;
pub(crate) mod precision;
mod pixels;
pub(crate) use pixels::{preview_links, set_preview_cache_limit};
mod placed_preview;
mod pattern;
mod retouch;
mod strokes;

use std::cell::Cell;
use crate::adjustments::PreparedAdjustment;
use crate::bicubic_resize::PreviewFrame;
use crate::composite::{draw_channel, draw_source, drawing_blend_mode, TileBlend, ToneGates, NORMAL};
use crate::document_dimensions::{
    default_frame, exact_window, sample_resolution, texture_sample, valid_move_strip, EDITING_SIDE,
};
use crate::document_png::document_raster_plane;
use crate::document_stack::{paint_native, Action, Layer, Pick};
use crate::drawing_scratch::{DrawingScratch, Pixel};
use crate::feather_mask::{
    AuthoredGradient, AuthoredMask,
    AuthoredMaskSource, AuthoredMaskWarp, DrawingMask, DEFAULT_MASK_SPACE,
};
use crate::filters::{alpha_bounds_over, apply_spatial_filter, plan_spatial_filter, SpatialOptions};
use crate::framed_document::{pack_frame, pack_mask_frame, pack_mask_grid, write_native_frame_region};
use crate::image_gradient::{gradient_bounds, gradient_pixels, Clip, Gradient};
use crate::layer_styles::{apply_styles, StyleBlend};
use crate::mask::DOCUMENT_TILE_PIXELS;
use crate::mask_replay::{MaskHistory, MaskPixels};
use crate::preview_wire::{encode_brush_tile, BrushWindow, ABOVE, BELOW, FEATHER, MASK};
use crate::sampling::{
    affine_footprint, arachne_plan_image_placement_v1, sample_affine_region, draw_warped_layer, WarpedLayer,
};
use crate::shapes::{Shape, ShapeStyle};
use crate::transfer::WorkingTransfer;
use crate::uv_selection::{uv_pixel_bounds, Selection, SelectionShape};
use crate::warp_setup::AuthoredWarp;
use indexmap::IndexMap;
use serde::Deserialize;
use serde_json::Value;
use std::collections::HashMap;
use std::path::PathBuf;
use std::rc::Rc;
use strokes::{StrokeSources, UvStroke};

type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;

fn pixel_strokes(layer: &Value) -> &[Value] {
    layer["strokes"].as_array().map_or(&[], Vec::as_slice)
}

fn spatial_adjustment(adjustment: &Value) -> Option<bool> {
    match adjustment["type"].as_str() {
        Some("gaussianBlur") => Some(false),
        Some("unsharpMask") => Some(true),
        _ => None,
    }
}

// Include the source-side selection halo and bilinear neighbors in the
// same scratch budget used by precision export.
const MAX_TILE_SIDE: usize = 2560;

struct PaddedWindow {
    bounds: [usize; 3],
    // Maximum padded destination size in physical pixels.
    max_side: usize,
}

#[derive(Clone, Copy, PartialEq)]
enum WindowPurpose {
    Edit,
    Preview,
    Export,
}

fn padded_window_at<'a>(
    [left, top, side]: [usize; 3],
    authored: impl Iterator<Item = (usize, &'a Value)>,
    layers: &[Layer<'_>],
    density: usize,
    purpose: WindowPurpose,
) -> Option<PaddedWindow> {
    let mut max_side = usize::MAX;
    let mut filter_padding = 0;
    let mut padding = 0;
    let mut moved = Vec::new();
    for (index, entry) in authored {
        filter_padding += crate::filter_footprint::filter_margin(&entry["adjustment"], density)?;
        let mut feather = entry["maskGradient"]["feather"].as_f64().unwrap_or(0.0);
        if entry["gradientTransform"].is_null() {
            feather = feather.max(entry["gradient"]["feather"].as_f64().unwrap_or(0.0));
        }
        if let Some(strokes) = entry["maskStrokes"].as_array() {
            let strokes = pixels::decode_mask(strokes).ok()?;
            feather = feather.max(mask_selection_feather(&strokes));
        }
        let pixels::WindowPadding { reach, destination, max_side: limit } =
            pixels::window_padding(entry, pixel_strokes(entry), feather, density,
                density > 1 || purpose == WindowPurpose::Export)?;
        max_side = max_side.min(limit);
        if let Some(bounds) = destination.filter(|_| reach != 0) {
            moved.push((reach, bounds));
        } else {
            padding += reach;
        }
        if let Some(styles) = layers.get(index).and_then(|layer| layer.styles.as_ref()) {
            padding += styles.window_padding()?;
        }
        if let Some(feather) = entry["maskFeather"].as_f64() {
            padding += crate::filter_footprint::mask_margin(feather, density);
        }
    }
    padding += filter_padding;
    let all = padding + moved.iter().map(|(reach, _)| reach).sum::<usize>();
    padding = if side + 2 * all <= 2048 {
        all
    } else {
        let [left, top, right, bottom] = [
            left.saturating_sub(padding), top.saturating_sub(padding),
            left + side + padding, top + side + padding,
        ].map(|value| value as f64);
        padding + moved.iter().filter_map(|(reach, [x0, y0, x1, y1])| {
            (*x0 <= right && *x1 >= left && *y0 <= bottom && *y1 >= top).then_some(*reach)
        }).sum::<usize>()
    };
    let padded = side + 2 * padding;
    // Keep the output and all non-filter dependencies within the original
    // 2048px budget. Only preview jobs may borrow an extra filter halo,
    // capped at one 256px Gaussian per side, even for stacked adjustments.
    let limit = if purpose == WindowPurpose::Preview {
        crate::filter_footprint::preview_limit(filter_padding, density)
    } else {
        2048
    };
    // A highly minified pixel layer can split its own inverse projection.
    // Never replay every other layer and effect at that smaller tile size.
    if padded * density > max_side && max_side >= 128 {
        max_side = max_side.saturating_mul(4);
    }
    (padded <= limit && padded * density <= max_side).then(|| {
        let origin = |offset: usize| offset.saturating_sub(padding).min(EDITING_SIDE - padded);
        PaddedWindow { bounds: [origin(left), origin(top), padded], max_side }
    })
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Document<'a> {
    width: Option<usize>,
    height: Option<usize>,
    frame: Option<[f64; 4]>,
    color_space: &'a str,
}

pub(crate) struct Raster {
    pub size: [usize; 2],
    pub pixels: Vec<[u8; 4]>,
}

pub(crate) fn texture(
    id: &str,
    documents: &HashMap<String, Value>,
    assets: &IndexMap<String, PathBuf>,
    limit: usize,
) -> Result<Raster> {
    render_document(id, documents, assets, OutputFrame::Texture(limit), pack)
}

pub(crate) enum OutputFrame {
    Texture(usize),
    Canvas,
    Preview {
        size: [usize; 2],
        resolution: Option<usize>,
    },
    Grid(usize),
    GridRegion([usize; 4]),
    Point([usize; 2]),
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct DocumentInput {
    paint: DocumentList,
    pub(crate) assets: IndexMap<String, PathBuf>,
    #[serde(default)]
    pub(crate) embedded_documents: HashMap<String, Value>,
    pub(crate) image_document_id: String,
    pub(crate) image_view_size: Option<[usize; 2]>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct DocumentList {
    image_documents: HashMap<String, Value>,
}

impl DocumentInput {
    pub(crate) fn merge_documents(&mut self) {
        // Top-level snapshot layers may be filtered or have an unsaved edit.
        self.embedded_documents
            .extend(std::mem::take(&mut self.paint.image_documents));
    }
}

pub(crate) fn render_document<T>(
    id: &str,
    documents: &HashMap<String, Value>,
    assets: &IndexMap<String, PathBuf>,
    output: OutputFrame,
    finish: impl FnOnce(&[[f32; 4]], usize, &PreviewFrame, &str) -> Result<T>,
) -> Result<T> {
    embedded::Renderer::new(documents, assets).render(id, output, finish)
}

pub(crate) fn clipboard_selection(
    rect: [f64; 4],
    shape: &SelectionShape,
    assets: &IndexMap<String, PathBuf>,
) -> Result<Selection> {
    strokes::StrokeSources::new(assets).take_selection([EDITING_SIDE, EDITING_SIDE, 0, 0], rect, shape)
}

pub(crate) fn backdrop_mask_grid(
    layer: &Value,
    assets: &IndexMap<String, PathBuf>,
) -> Result<Option<Vec<u8>>> {
    if layer["maskEnabled"] != true {
        return Ok(None);
    }
    with_layer_mask(layer, assets, EDITING_SIDE, |mask| Ok(mask.map(|mask| pack_mask_grid(mask, EDITING_SIDE))))
}

pub(crate) fn with_layer_mask<T>(
    layer: &Value,
    assets: &IndexMap<String, PathBuf>,
    size: usize,
    use_mask: impl FnOnce(Option<&DrawingMask>) -> Result<T>,
) -> Result<T> {
    let canvas = Canvas {
        native_preview: false,
        image_cache: None,
        mask_cache: None,
        tile_cache: None,
        grid: [size, size, 0, 0],
        window: None,
        space: "srgb",
        transfer: WorkingTransfer::new("srgb"),
        assets,
        embedded: Default::default(),
    };
    canvas.with_mask(layer, use_mask)
}

pub(crate) fn drawing_canvas(document: &Value) -> Result<([usize; 2], [f64; 4])> {
    Document::deserialize(document)?.canvas()
}

fn pack(pixels: &[[f32; 4]], side: usize, frame: &PreviewFrame, space: &str) -> Result<Raster> {
    Ok(Raster {
        size: frame.target,
        pixels: pack_frame(pixels, side, frame, space),
    })
}

fn rasterize<'a>(
    renderer: &mut embedded::Renderer<'a>,
    document: &'a Value,
    limit: usize,
) -> Result<Raster> {
    render(renderer, document, OutputFrame::Texture(limit), pack)
}

struct Plan {
    grid: [usize; 4],
    frame: PreviewFrame,
    window: Option<[usize; 3]>,
}

impl Document<'_> {
    fn native_preview(&self) -> bool {
        self.canvas().is_ok_and(|([w, h], [x, y, fw, fh])| {
            w.max(h) > EDITING_SIDE && fw * 2. == w as f64 && fh * 2. == h as f64
                && (x * 2.).fract() == 0. && (y * 2.).fract() == 0.
        })
    }

    fn canvas(&self) -> Result<([usize; 2], [f64; 4])> {
        let dimensions = [self.width.unwrap_or(EDITING_SIDE), self.height.unwrap_or(EDITING_SIDE)];
        if dimensions
            .iter()
            .any(|&side| !(1..=8192).contains(&side))
        {
            return Err("图像文档尺寸无效".into());
        }
        let [width, height] = dimensions;
        let bounds = self.frame.unwrap_or_else(|| default_frame(width as f64, height as f64));
        Ok((dimensions, bounds))
    }

    fn plan(&self, output: OutputFrame, authored: &[Value], layers: &[Layer<'_>]) -> Result<Plan> {
        let (dimensions, bounds) = self.canvas()?;
        let (bounds, dimensions) = match output {
            OutputFrame::GridRegion([left, top, width, height]) => (
                [left, top, width, height].map(|value| value as f64),
                [width, height],
            ),
            _ => (bounds, dimensions),
        };
        let (size, resolution) = match output {
            OutputFrame::Texture(limit) => texture_sample(dimensions, bounds, limit),
            OutputFrame::Canvas | OutputFrame::GridRegion(_) | OutputFrame::Point(_) => {
                (dimensions, if dimensions.iter().any(|n| *n > EDITING_SIDE) { 8192 } else { EDITING_SIDE })
            }
            OutputFrame::Preview { size, resolution } => (
                size,
                resolution.unwrap_or_else(|| sample_resolution(bounds, size)),
            ),
            OutputFrame::Grid(side) => {
                let frame = PreviewFrame::for_document(
                    [side; 2],
                    [side; 2],
                    [0.0, 0.0, 4096.0, 4096.0],
                    side,
                    None,
                    None,
                )
                .ok_or("图像文档输出范围无效")?;
                return Ok(Plan {
                    grid: [side, side, 0, 0],
                    frame,
                    window: None,
                });
            }
        };
        let window_for = |bounds, resolution| {
            exact_window(bounds, resolution)
                .and_then(|window| {
                    let purpose = if matches!(output, OutputFrame::GridRegion(_)) {
                        WindowPurpose::Preview
                    } else {
                        WindowPurpose::Edit
                    };
                    padded_window_at(window, authored.iter().enumerate(), layers, 1, purpose)
                        .map(|plan| plan.bounds)
                })
        };
        let point_bounds = match output {
            OutputFrame::Point([x, y]) if x < dimensions[0] && y < dimensions[1] => {
                let [left, top, width, height] = bounds;
                (left.fract() == 0.0
                    && top.fract() == 0.0
                    && [width, height] == dimensions.map(|side| side as f64))
                .then_some([left + x as f64, top + y as f64, 1.0, 1.0])
            }
            OutputFrame::Point(_) => return Err("请选择图像范围内的取样点".into()),
            _ => None,
        };
        let (bounds, size, window) = if let Some((point, window)) = point_bounds
            .and_then(|point| window_for(point, EDITING_SIDE).map(|window| (point, window)))
        {
            (point, [1, 1], Some(window))
        } else {
            let window = if resolution > EDITING_SIDE || resolution != EDITING_SIDE && matches!(output,
                OutputFrame::Texture(_) | OutputFrame::Preview { resolution: Some(_), .. })
            {
                None
            } else {
                window_for(bounds, resolution)
            };
            (bounds, size, window)
        };
        let resolution = if window.is_some() {
            EDITING_SIDE
        } else {
            resolution
        };
        let [left, top, side] = window.unwrap_or([0, 0, resolution]);
        let grid = [side, resolution, left, resolution - top - side];
        let frame = PreviewFrame::for_document(
            [side; 2],
            dimensions,
            bounds,
            EDITING_SIDE,
            Some(size),
            window.map(|_| [left, top]),
        )
        .ok_or("图像文档输出范围无效")?;
        Ok(Plan {
            grid,
            frame,
            window,
        })
    }
}

pub(crate) fn render_mask_preview(
    document: &Value,
    assets: &IndexMap<String, PathBuf>,
    output: OutputFrame,
    inspect: &str,
) -> Result<Vec<[u8; 4]>> {
    let authored = embedded::layers(document)?;
    let document = Document::deserialize(document)?;
    let plan = document.plan(output, authored, &[])?;
    render_mask(&document, authored, assets, plan, inspect)
}

fn render_mask(
    document: &Document<'_>, authored: &[Value], assets: &IndexMap<String, PathBuf>,
    plan: Plan, inspect: &str,
) -> Result<Vec<[u8; 4]>> {
    let Plan { grid, frame, window } = plan;
    let Some(layer) = authored.iter().find(|layer| layer["id"] == inspect) else {
        return Ok(vec![[0; 4]; frame.target[0] * frame.target[1]]);
    };
    let canvas = Canvas {
        native_preview: document.native_preview(),
        image_cache: None,
        mask_cache: None,
        tile_cache: None,
        grid,
        window,
        space: document.color_space,
        transfer: WorkingTransfer::new(document.color_space),
        assets,
        embedded: Default::default(),
    };
    canvas.with_mask(layer, |mask| Ok(pack_mask_frame(mask, grid[0], &frame)))
}

pub(crate) fn render_document_window(
    input: &DocumentInput, [left, top, size]: [usize; 3], inspect: Option<&str>,
    mut output: impl std::io::Write,
) -> Result<bool> {
    if size == 0 || size > 2048 || left > EDITING_SIDE - size || top > EDITING_SIDE - size {
        return Err("局部预览范围无效".into());
    }
    let mut renderer = embedded::Renderer::new(&input.embedded_documents, &input.assets);
    let raw = renderer.prepare_document(&input.image_document_id)?;
    let authored = embedded::layers(raw)?;
    let document = Document::deserialize(raw)?;
    let layers = if inspect.is_some() { Vec::new() } else { prepare_layers(authored, document.color_space)? };
    let plan = document.plan(OutputFrame::GridRegion([left, top, size, size]), authored, &layers)?;
    if plan.window.is_none() {
        return Ok(false);
    }
    if let Some(id) = inspect {
        let pixels = render_mask(&document, authored, &input.assets, plan, id)?;
        output.write_all(b"W")?;
        output.write_all(pixels.as_flattened())?;
    } else {
        render_stack(&mut renderer, &document, authored, &layers, plan,
            |pixels, side, frame, working| {
                output.write_all(b"W")?;
                crate::framed_document::write_rgba_frame(pixels, side, frame, working, &mut output)?;
                Ok(())
            })?;
    }
    Ok(true)
}

pub(crate) fn render_document_strip(
    input: &DocumentInput, region @ [left, top, width, height]: [usize; 4],
    mut output: impl std::io::Write,
) -> Result<()> {
    if !valid_move_strip(region) {
        return Err("局部预览范围无效".into());
    }
    const TILE: usize = 1024;
    let mut renderer = embedded::Renderer::new(&input.embedded_documents, &input.assets);
    let raw = renderer.prepare_document(&input.image_document_id)?;
    let authored = embedded::layers(raw)?;
    let document = Document::deserialize(raw)?;
    let layers = prepare_layers(authored, document.color_space)?;
    let mut raster = vec![[0; 4]; width * height];
    // The dropper uses this same route for one pixel or an edge-clipped
    // average. Plan only the requested area plus the stack's filter halo;
    // TILE caps large move strips, it isn't a minimum sampling footprint.
    for row in (0..height).step_by(TILE) {
        for col in (0..width).step_by(TILE) {
            let x = left + col;
            let y = top + row;
            let size = [(width - col).min(TILE), (height - row).min(TILE)];
            let plan = document.plan(
                OutputFrame::GridRegion([x, y, size[0], size[1]]), authored, &layers,
            )?;
            if plan.window.is_none() {
                return Ok(());
            }
            render_stack(&mut renderer, &document, authored, &layers, plan,
                |pixels, side, frame, space| {
                    write_native_frame_region(pixels, side, frame, space, &mut raster[row * width + col..], width);
                    Ok(())
                })?;
        }
    }
    output.write_all(b"W")?;
    output.write_all(raster.as_flattened())?;
    Ok(())
}

pub(crate) fn render_brush_preview(
    input: &DocumentInput, layer_id: &str, [x, y, side]: [usize; 3],
) -> Result<Vec<u8>> {
    if !crate::brush_tile_wire::BRUSH_TILE_SIDES.contains(&(side as u64))
        || x > EDITING_SIDE - side || y > EDITING_SIDE - side {
        return Err("笔刷局部底图范围无效".into());
    }
    let mut renderer = embedded::Renderer::new(&input.embedded_documents, &input.assets);
    let raw = renderer.prepare_document(&input.image_document_id)?;
    let authored = embedded::layers(raw)?;
    let document = Document::deserialize(raw)?;
    let layers = prepare_layers(authored, document.color_space)?;
    let Some(index) = authored.iter().position(|layer| layer["id"] == layer_id) else {
        return Ok(Vec::new());
    };
    let layer = &layers[index];
    let active = &authored[index];
    if matches!(active["kind"].as_str(), Some("group" | "adjustment"))
        || layer.mode != NORMAL || layer.blend_if.is_some() || layer.styles.is_some()
        || !active["edgeDecontaminate"].is_null()
        || authored.iter().any(|layer| !layer["parentId"].is_null() || layer["clipped"] == true)
        || layers[index + 1..].iter().zip(&authored[index + 1..]).any(|(layer, raw)| {
            layer.mode != NORMAL || layer.blend_if.is_some() || raw["kind"] == "adjustment"
        })
    {
        return Ok(Vec::new());
    }
    // An active brush plane is still editable at zero opacity.
    let planes = authored.iter().enumerate().filter(|&(i, _)| i == index || layers[i].active());
    let Some(window @ [left, top, size]) = padded_window_at([x, y, side], planes, &layers, 1, WindowPurpose::Edit)
        .map(|plan| plan.bounds).filter(|window| window[2] <= 1024) else {
        return Ok(Vec::new());
    };
    let feather = if layer.mask_enabled { active["maskFeather"].as_f64().unwrap_or(0.0) } else { 0.0 };
    let flags = u8::from(index != 0) * BELOW
        | u8::from(index + 1 < authored.len()) * ABOVE
        | u8::from(layer.mask_enabled) * MASK
        | u8::from(feather != 0.0) * FEATHER;
    let brush = BrushWindow { size, x: x - left, y: y - top, side, feather, flags };
    let tile_cache = Cell::new(None);
    let canvas = Canvas {
        native_preview: document.native_preview(),
        image_cache: None,
        mask_cache: None,
        tile_cache: Some(&tile_cache),
        grid: [size, EDITING_SIDE, left, EDITING_SIDE - top - size],
        window: Some(window),
        space: document.color_space,
        transfer: WorkingTransfer::new(document.color_space),
        assets: renderer.assets,
        // Brush planes ignore opacity on the active layer. Groups and
        // clipping have already been excluded by the eligibility check.
        embedded: renderer.prepare(authored.iter().enumerate().filter_map(|(i, raw)| {
            (index == i || layers[i].active()).then_some(raw)
        }), document.color_space)?,
    };
    let mut unmasked = active.clone();
    unmasked["opacity"] = Value::from(1);
    unmasked["maskEnabled"] = Value::Bool(false);
    let unmasked = [unmasked];
    let active_layer = prepare_layers(&unmasked, document.color_space)?;
    let encode = |mask: Option<&DrawingMask>| {
        encode_brush_tile(&brush, mask, |plane, pixels| {
            let (authored, layers) = match plane {
                BELOW => (&authored[..index], &layers[..index]),
                ABOVE => (&authored[index + 1..], &layers[index + 1..]),
                _ => (unmasked.as_slice(), active_layer.as_slice()),
            };
            canvas.composite(authored, layers, pixels)
        })
    };
    if layer.mask_enabled {
        let mut raw_mask = active.clone();
        raw_mask["maskDensity"] = Value::from(1);
        raw_mask["maskFeather"] = Value::from(0);
        canvas.with_mask(&raw_mask, encode)
    } else {
        encode(None)
    }
}

fn prepare_layers<'a>(authored: &'a [Value], space: &str) -> Result<Vec<Layer<'a>>> {
    authored.iter().map(|entry| {
        let mut layer = Layer::deserialize(entry)?;
        let blend = entry["blend"].as_str().unwrap_or("normal");
        layer.mode = drawing_blend_mode(blend)?;
        if space == "srgb" && entry["blendSpace"] == "srgb" && blend != "passThrough" {
            layer.mode |= crate::composite::SRGB_BLEND;
        }
        layer.passthrough = blend == "passThrough";
        layer.styles = layer.styles.and_then(|styles| styles.enabled(&entry["styles"]));
        Ok(layer)
    }).collect()
}

#[derive(Deserialize)]
#[serde(untagged)]
pub(crate) enum LayoutProbe {
    Hit {
        point: [f64; 2],
        #[serde(default, rename = "allHits")]
        all_hits: bool,
        #[serde(default, rename = "nativePixel")]
        native_pixel: bool,
    },
    Bounds { #[serde(rename = "layerIds")] layer_ids: Vec<String> },
}

// A click on a one-pixel stripe must sample the requested output pixel,
// not the center of a cell in the coarse layout preview. Reuse the native
// tile planner, including layer masks and effect halos. A nonlocal stack or
// oversized halo keeps the original probe and its bounded scratch budget.
fn layout_hit_window(
    document: &Document<'_>, authored: &[Value], layers: &[Layer<'_>],
    point: [f64; 2], limit: usize,
) -> Option<([usize; 4], [usize; 3], usize)> {
    let (size, [x, y, w, h]) = document.canvas().ok()?;
    let density = if document.native_preview() {
        2
    } else if [w, h] == size.map(|v| v as f64) && x.fract() == 0. && y.fract() == 0. {
        1
    } else {
        return None;
    };
    let resolution = EDITING_SIDE * density;
    let [u, v] = point.map(|p| ((p * resolution as f64) as usize).min(resolution - 1));
    let tile = [u / density, v / density, 1];
    let drawn = crate::document_stack::drawn_layers(layers).map(|i| (i, &authored[i]));
    let window = padded_window_at(tile, drawn, layers, density, WindowPurpose::Preview)?;
    let [left, bottom, side] = window.bounds.map(|n| n * density);
    if side > limit {
        return None;
    }
    let row = resolution - bottom - side;
    let id = (bottom + side - 1 - v) * side + u - left;
    Some(([side, resolution, left, row], [left, bottom, side], id))
}

pub(crate) fn render_layout_probe(input: &DocumentInput, size: usize, probe: LayoutProbe) -> Result<Value> {
    if ![256, 512, 1024].contains(&size) {
        return Err("画布取样分辨率无效".into());
    }
    let mut renderer = embedded::Renderer::new(&input.embedded_documents, &input.assets);
    let raw = renderer.prepare_document(&input.image_document_id)?;
    let authored = embedded::layers(raw)?;
    let document = Document::deserialize(raw)?;
    let mut source = Canvas {
        native_preview: document.native_preview(),
        image_cache: None,
        mask_cache: None,
        tile_cache: None,
        grid: [size, size, 0, 0], window: None,
        space: document.color_space, transfer: WorkingTransfer::new(document.color_space),
        assets: renderer.assets, embedded: Default::default(),
    };
    match probe {
        LayoutProbe::Hit { point, all_hits, native_pixel } => {
            if !point.into_iter().all(|n| (0.0..=1.0).contains(&n)) {
                return Err("画布取样位置无效".into());
            }
            let [x, y] = point.map(|n| ((n * size as f64) as usize).min(size - 1));
            let local = !authored.iter().any(|layer| {
                let adjustment = &layer["adjustment"];
                spatial_adjustment(adjustment).is_some() || pattern::nonlocal(adjustment)
            });
            let layers = prepare_layers(authored, document.color_space)?;
            // Existing scripted probes intentionally request a coarse sample.
            let detail = native_pixel.then(|| layout_hit_window(&document, authored, &layers, point, size)).flatten();
            let id = if let Some((grid, window, id)) = detail {
                source.grid = grid;
                source.window = Some(window);
                id
            } else {
                (size - 1 - y) * size + x
            };
            let mut scratch = DrawingScratch::anonymous(source.grid[0] * source.grid[0])?;
            source.embedded = renderer.prepare_visible(authored, &layers, document.color_space)?;
            let hits = source.composite_pick(authored, &layers, scratch.pixels(), Some(Pick { id, local }), None)?;
            let mut result = serde_json::json!({ "hit": hits.first() });
            if all_hits { result["hits"] = serde_json::json!(hits); }
            Ok(result)
        }
        LayoutProbe::Bounds { layer_ids } => {
            // Explicit bounds can address a hidden layer.
            let requested = authored.iter().filter(|layer| layer_ids.iter().any(|id| layer["id"] == *id));
            source.embedded = renderer.prepare(requested, document.color_space)?;
            let mut bounds = serde_json::Map::new();
            for id in layer_ids {
                let layer = authored.iter().find(|layer| layer["id"] == id).ok_or("图层不存在")?;
                let mut prepared = prepare_layers(std::slice::from_ref(layer), document.color_space)?.remove(0);
                prepared.opacity = 1.0;
                prepared.mode = NORMAL;
                prepared.mask_enabled = false;
                // Repeated raster transforms widen an edge by several samples
                // on a draft grid. Use the editing grid before measuring alpha.
                let resolution = if layer["kind"] == "pixel" { EDITING_SIDE } else { size };
                source.grid = [resolution, resolution, 0, 0];
                let mut result = source.layout_bounds(layer, &prepared)?;
                if result.is_none() && resolution < 1024 {
                    source.grid = [1024, 1024, 0, 0];
                    result = source.layout_bounds(layer, &prepared)?;
                }
                bounds.insert(id, serde_json::json!(result));
            }
            Ok(serde_json::json!({ "bounds": bounds }))
        }
    }
}

fn render<'a, T>(
    renderer: &mut embedded::Renderer<'a>,
    document: &'a Value,
    output: OutputFrame,
    finish: impl FnOnce(&[[f32; 4]], usize, &PreviewFrame, &str) -> Result<T>,
) -> Result<T> {
    let authored = embedded::layers(document)?;
    let document = Document::deserialize(document)?;
    let layers = prepare_layers(authored, document.color_space)?;
    let plan = document.plan(output, authored, &layers)?;
    render_stack(renderer, &document, authored, &layers, plan, finish)
}

fn render_stack<'a, T>(
    renderer: &mut embedded::Renderer<'a>, document: &Document<'_>, authored: &'a [Value],
    layers: &[Layer<'_>], plan: Plan,
    finish: impl FnOnce(&[[f32; 4]], usize, &PreviewFrame, &str) -> Result<T>,
) -> Result<T> {
    let Plan { grid, frame, window } = plan;
    let side = grid[0];
    let transfer = WorkingTransfer::new(document.color_space);
    let tile_cache = Cell::new(None);
    let canvas = Canvas {
        native_preview: document.native_preview(),
        image_cache: None,
        mask_cache: None,
        tile_cache: window.map(|_| &tile_cache),
        grid,
        window,
        space: document.color_space,
        transfer,
        assets: renderer.assets,
        embedded: renderer.prepare_visible(authored, layers, document.color_space)?,
    };
    let mut scratch = DrawingScratch::anonymous(side * side)?;
    let pixels = scratch.pixels();
    let output = window.filter(|_| !frame.resize).map(|_| {
        let [x, y] = frame.origin;
        let [w, h] = frame.shape;
        [side - y - h, side - y, x, x + w]
    });
    canvas.composite_pick(authored, layers, pixels, None, output)?;
    finish(pixels, side, &frame, document.color_space)
}

#[derive(Deserialize)]
struct Placement {
    x: f64,
    y: f64,
    scale: f64,
    rotation: f64,
    stretch: [f64; 2],
}

impl Placement {
    fn values(&self) -> [f64; 6] {
        [
            self.x,
            self.y,
            self.scale,
            self.rotation,
            self.stretch[0],
            self.stretch[1],
        ]
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ShapeInput<'a> {
    kind: &'a str,
    width: f64,
    height: f64,
    corner_radius: f64,
    geometry: Option<crate::pen_path::PenPath>,
    #[serde(default)]
    contours: Vec<crate::pen_path::PenPath>,
    end_width: Option<f64>,
    stroke_end: Option<&'a str>,
    fill_end: Option<&'a str>,
    fill_interpolation: Option<&'a str>,
    fill_angle: Option<f64>,
    mirror: Option<&'a str>,
    stroke_width: f64,
    fill: Option<&'a str>,
    stroke: Option<&'a str>,
}

#[derive(Deserialize)]
struct GradientInput<'a> {
    kind: &'a str,
    start: [f64; 2],
    end: [f64; 2],
    colors: [&'a str; 2],
    alpha: [f64; 2],
    clip: Option<[f64; 4]>,
    #[serde(flatten)]
    selection: SelectionShape,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct MaskStroke {
    #[serde(flatten)]
    geometry: UvStroke,
    value: f32,
    mask_space: Option<[f64; 6]>,
    #[serde(default)]
    mask_warp_index: usize,
}

impl MaskStroke {
    fn space(&self) -> [f64; 6] {
        self.mask_space.unwrap_or(DEFAULT_MASK_SPACE)
    }
}

fn mask_selection_feather(strokes: &[Rc<MaskStroke>]) -> f64 {
    strokes.iter().map(|s| s.geometry.selection.feather).fold(0., f64::max)
}

// Selections are blurred independently. Each of the three extended box
// passes may sample one more texel at its fringe.
fn selection_halo(feather: f64) -> usize {
    if feather > 0.0 { 3 * (feather.ceil() as usize + 1) } else { 0 }
}

fn mask_stroke_grid(
    mask: &AuthoredMask, space: [f64; 6], step: usize, group: &[Rc<MaskStroke>],
) -> [usize; 4] {
    let grid @ [side, raster, ..] = mask.source_grid(space, step);
    // Direct replay uses destination IDs and its halo is already included.
    if side == raster || (space == mask.current && step == mask.warps.len()) {
        return grid;
    }
    // After transforming a mask, feathering still happens in the original
    // stroke grid. The mapped source window only includes bilinear neighbors.
    padded_source_grid(grid, mask_selection_feather(group))
}

fn padded_source_grid([side, raster, left, top]: [usize; 4], feather: f64) -> [usize; 4] {
    let pad = selection_halo(feather.min(256.0) * raster as f64 / EDITING_SIDE as f64);
    let span = (side + 2 * pad).min(raster);
    let start = |v: usize| v.saturating_sub(pad).min(raster - span);
    [span, raster, start(left), start(top)]
}

// Mapped gradients read their selection in the original raster. Keep
// only the needed texels, but index them in global coordinates so that
// interpolation uses exactly the same taps as a full-canvas render.
fn gradient_selection(
    sources: &mut StrokeSources<'_>, rect: [f64; 4], shape: &SelectionShape,
    grid: [usize; 4], mapped: bool,
) -> Result<Selection> {
    let grid = if mapped { padded_source_grid(grid, shape.feather) } else { grid };
    let mut clip = sources.take_selection(grid, rect, shape)?;
    if mapped {
        let [_, _, x, y] = grid;
        let [y0, y1, x0, x1] = clip.bounds;
        clip.bounds = [y0 + y, y1 + y, x0 + x, x1 + x];
    }
    Ok(clip)
}

#[derive(Deserialize)]
struct SavedMaskWarp {
    space: [f64; 6],
    placement: [f64; 6],
    from: Option<AuthoredWarp>,
    to: Option<AuthoredWarp>,
}

fn replay_mask_group(
    strokes: &[Rc<MaskStroke>],
    grid: [usize; 4],
    sources: &mut StrokeSources<'_>,
) -> Result<MaskPixels> {
    let rectangles = strokes
        .iter()
        .map(|stroke| {
            let rect = stroke.geometry.plain_rectangle()?;
            let bounds = uv_pixel_bounds(grid, rect);
            Some((bounds, stroke.geometry.opacity as f32, stroke.value))
        })
        .collect::<Option<Vec<_>>>();
    if let Some(rectangles) = rectangles {
        // Uniform fills cover large areas. Their row-wise replay avoids
        // materializing a separate ID and opacity array for every rectangle.
        let rectangles: Vec<_> = rectangles
            .into_iter()
            .filter(|&(bounds, opacity, _)| {
                bounds[0] < bounds[1] && bounds[2] < bounds[3] && opacity != 0.0
            })
            .collect();
        return Ok(MaskPixels::rectangles(grid[0], &rectangles));
    }
    let mut history = MaskHistory::new(grid[0] * grid[0]);
    for stroke in strokes {
        let (ids, weights) = stroke.geometry.samples(grid, sources)?;
        if !ids.is_empty() {
            history.append(ids, weights, stroke.value);
        }
    }
    history
        .finish()
        .ok_or_else(|| "蒙版笔触像素超出画布".into())
}

use precision::sources::{Cache as ImageCache, CachedImage};

// One recent crop per local render. The canvas grid, asset map and working
// space are fixed for its lifetime; never reuse decoded pixels across requests.
struct DecodedTile {
    path: PathBuf,
    authored: bool,
    placement: [f64; 6],
    sample: Option<usize>,
    size: [usize; 2],
    crop: [usize; 3],
    pixels: std::sync::Arc<Vec<Pixel>>,
}

struct Canvas<'a> {
    native_preview: bool,
    image_cache: Option<&'a ImageCache>,
    mask_cache: Option<&'a std::cell::RefCell<crate::feather_mask::BitmapCache>>,
    tile_cache: Option<&'a Cell<Option<DecodedTile>>>,
    grid: [usize; 4],
    window: Option<[usize; 3]>,
    space: &'a str,
    transfer: WorkingTransfer,
    assets: &'a IndexMap<String, PathBuf>,
    embedded: embedded::PlacedSources<'a>,
}

struct LayerPaint<'a> {
    channel: Option<(usize, WorkingTransfer)>,
    target: &'a mut [Pixel],
    measure: Option<&'a mut LayoutBounds>,
    touched: Option<&'a Cell<[usize; 2]>>,
    options: TileBlend,
    mask: Option<&'a DrawingMask>,
    store: bool,
    gates: Option<ToneGates>,
    local: bool,
    picked: f32,
}

impl LayerPaint<'_> {
    fn local_pixel(&self) -> Option<usize> {
        self.local.then_some(self.options.sample as usize)
    }

    fn bounds(&self, bounds: [usize; 4], side: usize) -> [usize; 4] {
        let Some(id) = self.local_pixel() else { return bounds; };
        let [first, last, left, right] = bounds;
        let (row, col) = (id / side, id % side);
        if (first..last).contains(&row) && (left..right).contains(&col) {
            [row, row + 1, col, col + 1]
        } else {
            [0; 4]
        }
    }

    fn draw(&mut self, pixels: impl Iterator<Item = (usize, Pixel)> + Clone) {
        if let Some(bounds) = &mut self.measure {
            bounds.extend(pixels);
            return;
        }
        if let Some(touched) = self.touched {
            // These are final replay IDs, after erasing, selection and transforms.
            // A mask may remove ink, so keep the exact alpha check in the planner.
            let extent = pixels.clone().fold(touched.get(), |[lo, hi], (id, _)| {
                [lo.min(id), hi.max(id + 1)]
            });
            touched.set(extent);
        }
        let coverage = if let Some((channel, transfer)) = self.channel {
            let sample = self.local_pixel();
            draw_channel(self.target, pixels.filter(move |(id, _)| sample.is_none_or(|p| p == *id)),
                &self.options, self.mask, self.gates.as_mut(), channel, transfer)
        } else if self.local {
            let sample = self.options.sample as usize;
            draw_source(self.target, pixels.filter(move |(id, _)| *id == sample),
                &self.options, self.mask, self.store, self.gates.as_mut())
        } else {
            draw_source(self.target, pixels, &self.options, self.mask, self.store, self.gates.as_mut())
        };
        if coverage >= 0.0 {
            self.picked = coverage;
        }
    }
}

const LAYOUT_ALPHA: f32 = 1.0 / 255.0;

struct LayoutBounds {
    side: usize,
    edges: [usize; 4],
    virtual_uv: Option<[f64; 4]>,
}

impl LayoutBounds {
    fn extend(&mut self, pixels: impl Iterator<Item = (usize, Pixel)>) {
        let [mut top, mut bottom, mut left, mut right] = self.edges;
        for (id, _) in pixels.filter(|(_, pixel)| pixel[3] > LAYOUT_ALPHA) {
            let x = id % self.side;
            let y = self.side - 1 - id / self.side;
            left = left.min(x);
            right = right.max(x + 1);
            top = top.min(y);
            bottom = bottom.max(y + 1);
        }
        self.edges = [top, bottom, left, right];
    }

    pub(crate) fn extend_virtual(
        &mut self,
        frame: crate::paint_sample::VirtualFrame,
        ids: &[i32],
        alpha: &[f32],
    ) {
        let [mut min_rx, mut max_rx] = [isize::MAX, isize::MIN];
        let [mut min_ry, mut max_ry] = [isize::MAX, isize::MIN];
        for (&id, &a) in ids.iter().zip(alpha) {
            if a <= LAYOUT_ALPHA {
                continue;
            }
            let id = id as usize;
            let rx = frame.left + (id % frame.width) as isize;
            let ry = frame.bottom + (id / frame.width) as isize;
            min_rx = min_rx.min(rx);
            max_rx = max_rx.max(rx);
            min_ry = min_ry.min(ry);
            max_ry = max_ry.max(ry);
        }
        if min_rx > max_rx {
            return;
        }
        let rw = frame.raster_width as f64;
        let rh = frame.raster_height as f64;
        let left = min_rx as f64 / rw;
        let right = (max_rx + 1) as f64 / rw;
        let top = (frame.raster_height as isize - 1 - max_ry) as f64 / rh;
        let bottom = (frame.raster_height as isize - min_ry) as f64 / rh;
        self.virtual_uv = Some(match self.virtual_uv {
            Some([l, t, r, b]) => [l.min(left), t.min(top), r.max(right), b.max(bottom)],
            None => [left, top, right, bottom],
        });
    }
}

fn bands([first, last, left, right]: [usize; 4]) -> impl Iterator<Item = [usize; 4]> {
    let rows = (DOCUMENT_TILE_PIXELS / right.saturating_sub(left).max(1)).max(1);
    (first..last)
        .step_by(rows)
        .map(move |row| [row, last.min(row + rows), left, right])
}

fn color_bytes(hex: &str) -> Result<[u8; 3]> {
    let value = hex
        .strip_prefix('#')
        .filter(|value| value.len() == 6 && value.is_ascii())
        .ok_or("绘制颜色无效")?;
    let read = |start| u8::from_str_radix(&value[start..start + 2], 16);
    Ok([read(0)?, read(2)?, read(4)?])
}

impl Canvas<'_> {
    fn layout_bounds(&self, layer: &Value, prepared: &Layer<'_>) -> Result<Option<[f64; 4]>> {
        let size = self.grid[0];
        let [top, bottom, left, right] = if layer["kind"] == "pixel"
            && prepared.styles.is_none() && prepared.blend_if.is_none()
        {
            // Pixel replay emits the final covered pixels once, so measuring
            // them requires no additional full-size RGBA compositing buffer.
            let mut bounds = LayoutBounds { side: size, edges: [size, 0, size, 0], virtual_uv: None };
            self.draw_content(layer, &mut LayerPaint {
                channel: None,
                target: &mut [],
                measure: Some(&mut bounds),
                touched: None,
                options: TileBlend::drawing(1.0, NORMAL, false, None),
                mask: None,
                store: false,
                gates: None,
                local: false,
                picked: 0.0,
            })?;
            if let Some(uv) = bounds.virtual_uv {
                return Ok(Some(uv));
            }
            bounds.edges
        } else {
            let mut scratch = DrawingScratch::anonymous(size * size)?;
            let pixels = scratch.pixels();
            self.draw(layer, prepared, Action::Draw, pixels, -1, false, None)?;
            let rows = pixels.chunks_exact(size).rev().map(|row| &row.as_flattened()[3..]);
            alpha_bounds_over(rows, size, size, 4, LAYOUT_ALPHA)
        };
        Ok((bottom != 0).then(|| [left, top, right, bottom].map(|edge| edge as f64 / size as f64)))
    }

    fn composite(&self, authored: &[Value], layers: &[Layer<'_>], pixels: &mut [Pixel]) -> Result<()> {
        self.composite_pick(authored, layers, pixels, None, None)?;
        Ok(())
    }

    fn composite_pick<'a>(&self, authored: &[Value], layers: &[Layer<'a>], pixels: &mut [Pixel],
        pick: Option<Pick>, output: Option<[usize; 4]>) -> Result<Vec<&'a str>>
    {
        let [side, resolution, ..] = self.grid;
        // For a plain ink stack, the replay itself tells us which pages of
        // the fresh zeroed canvas can contain alpha. Never infer this from
        // stamp positions or from the current gesture alone.
        let touched = output.and_then(|_| {
            let (last, sources) = authored.split_last()?;
            (spatial_adjustment(&last["adjustment"]).is_some()
                && last["adjustment"]["radius"].as_f64()? >= 32.0
                && sources.iter().zip(layers).all(|(raw, layer)| {
                    raw["kind"] == "pixel" && raw["parentId"].is_null()
                        && raw["clipped"] != true && raw["raster"].is_null()
                        && layer.styles.is_none()
                })).then(|| Cell::new([pixels.len(), 0]))
        });
        paint_native(
            layers, pixels, side, resolution, self.transfer,
            &|index, action, target, sample, local| {
                let raw = &authored[index];
                if index + 1 == layers.len() && raw["kind"] == "adjustment"
                    && raw["parentId"].is_null() && matches!(action, Action::Draw)
                {
                    let scan = touched.as_ref().map(|ids| {
                        let [lo, hi] = ids.get();
                        lo.min(hi) / side..hi.div_ceil(side)
                    });
                    self.adjust(raw, &layers[index], action, target, output, scan)?;
                    return Ok(0.0);
                }
                self.draw(raw, &layers[index], action, target, sample, local, touched.as_ref())
            },
            &|index, paint| self.with_mask(&authored[index], paint),
            pick,
        )
    }

    fn color(&self, hex: &str) -> Result<[f32; 3]> {
        Ok(self
            .transfer
            .decode(color_bytes(hex)?.map(|byte| f32::from(byte) / 255.0)))
    }

    fn asset(&self, id: &Value) -> Result<&PathBuf> {
        id.as_str()
            .and_then(|id| self.assets.get(id))
            .ok_or_else(|| "绘制图层缺少素材".into())
    }

    fn with_mask<T>(
        &self,
        raw: &Value,
        paint: impl FnOnce(Option<&DrawingMask>) -> Result<T>,
    ) -> Result<T> {
        let density = raw["maskDensity"].as_f64().unwrap_or(1.0);
        if density == 0.0 {
            return paint(None);
        }
        let mut sources = StrokeSources::new(self.assets);
        let base = raw["maskBase"].as_f64().unwrap_or(1.0);
        let warps = raw["maskWarpSteps"]
            .as_array()
            .into_iter()
            .flatten()
            .map(|entry| {
                let step = SavedMaskWarp::deserialize(entry)?;
                Ok(AuthoredMaskWarp {
                    space: step.space,
                    placement: step.placement,
                    inverse: step
                        .to
                        .map(|warp| warp.pack(true))
                        .transpose()?
                        .unwrap_or_default(),
                    forward: step
                        .from
                        .map(|warp| warp.pack(false))
                        .transpose()?
                        .unwrap_or_default(),
                })
            })
            .collect::<Result<Vec<_>>>()?;
        let transformed = raw.get("maskTransform").is_some() || !warps.is_empty();
        let mut mask = AuthoredMask {
            grid: self.grid,
            current: Option::<[f64; 6]>::deserialize(&raw["maskTransform"])?
                .unwrap_or(DEFAULT_MASK_SPACE),
            gradient: None,
            base,
            density,
            feather: raw["maskFeather"].as_f64().unwrap_or(0.0),
            transformed,
            warps,
        };
        let ramp = &raw["maskGradient"];
        if !ramp.is_null() {
            let spec = GradientInput::deserialize(ramp)?;
            let stop = |i: usize| -> Result<f32> {
                let ink = f64::from(color_bytes(spec.colors[i])?[0]) / 255.0;
                let alpha = spec.alpha[i];
                Ok((ink * alpha + base * (1.0 - alpha)) as f32)
            };
            let space = Option::<[f64; 6]>::deserialize(&ramp["maskSpace"])?
                .unwrap_or(DEFAULT_MASK_SPACE);
            let step = Option::<usize>::deserialize(&ramp["maskWarpIndex"])?.unwrap_or(0);
            if step > mask.warps.len() {
                return Err("渐变蒙版变形起点无效".into());
            }
            let mapped = space != mask.current || step != mask.warps.len();
            let clip = spec.clip.map(|rect| {
                let grid = mask.source_grid(space, step);
                gradient_selection(&mut sources, rect, &spec.selection, grid, mapped)
                    .map(|selection| (rect, selection))
            }).transpose()?;
            mask.gradient = Some(AuthoredGradient {
                axes: [spec.start[0], spec.start[1], spec.end[0], spec.end[1]],
                stops: [stop(0)?, stop(1)?],
                radial: spec.kind == "radial",
                space,
                step,
                clip,
            });
        }
        let saved = raw["maskStrokes"].as_array().map_or(&[][..], Vec::as_slice);
        let strokes = pixels::decode_mask(saved)?;
        let bitmap = crate::feather_mask::Bitmap::open(raw, self.assets, self.mask_cache, Some(&mask))?;
        if let [stroke] = strokes.as_slice() {
            if bitmap.is_none() && saved[0].get("strokeBlock").is_none() && transformed {
                if let Some(rect) = stroke.geometry.plain_rectangle() {
                    if let Some(rectangle) = mask.translated_rectangle(
                        rect,
                        stroke.space(),
                        stroke.geometry.opacity as f32,
                        stroke.value,
                    ) {
                        return mask.read_rectangle(&rectangle, paint);
                    }
                }
            }
        }
        let bounds = |stroke: &MaskStroke| {
            if transformed {
                (stroke.space(), stroke.mask_warp_index)
            } else {
                (DEFAULT_MASK_SPACE, 0)
            }
        };
        let mut replay = Vec::new();
        for group in strokes.chunk_by(|a, b| bounds(a) == bounds(b)) {
            let (space, step) = bounds(&group[0]);
            if step > mask.warps.len() {
                return Err("蒙版变形起点无效".into());
            }
            let grid = mask_stroke_grid(&mask, space, step, group);
            let pixels = replay_mask_group(group, grid, &mut sources)?;
            replay.push(AuthoredMaskSource {
                pixels,
                grid,
                space,
                step,
            });
        }
        mask.read_with_bitmap(&replay, bitmap.as_ref(), paint)
    }

    fn draw_masked(
        &self,
        raw: &Value,
        layer: &Layer<'_>,
        action: Action,
        target: &mut [Pixel],
        mask: Option<&DrawingMask>,
        sample: isize,
        local: bool,
        touched: Option<&Cell<[usize; 2]>>,
    ) -> Result<f32> {
        let base = matches!(action, Action::ClipStack);
        let opacity = if base { 1.0 } else { layer.opacity as f32 };
        let mode = if base { NORMAL } else { layer.mode };
        let clipped = matches!(action, Action::Clipped);
        let tone = if base { None } else { layer.blend_if.as_ref() };
        let edge = if let Some(effect) = mask.and_then(|_| raw.get("edgeDecontaminate")) {
            let color = effect["color"].as_str().ok_or("边缘净化颜色无效")?;
            let amount = effect["amount"].as_f64().ok_or("边缘净化强度无效")? as f32;
            let [r, g, b] = self.color(color)?;
            Some([r, g, b, amount])
        } else {
            None
        };
        if let Some(styles) = &layer.styles {
            let mut scratch = DrawingScratch::anonymous(target.len())?;
            let source = scratch.pixels();
            self.draw_content(
                raw,
                &mut LayerPaint {
                    channel: None,
                    target: source,
                    measure: None,
                    touched: None,
                    options: TileBlend::drawing(1.0, NORMAL, false, edge.as_ref()),
                    mask,
                    store: true,
                    gates: None,
                    local: false,
                    picked: 0.0,
                },
            )?;
            let options = StyleBlend {
                opacity,
                mode,
                clipped,
                local,
                sample,
                tone: tone.map_or(std::ptr::null(), |tone| tone),
            };
            // Tone borrows the current layer until the style blend returns.
            return Ok(unsafe {
                apply_styles(
                    target,
                    source,
                    self.grid[0],
                    self.grid[1],
                    styles,
                    &self.transfer,
                    &options,
                )
            });
        }
        let mut options = TileBlend::drawing(opacity, mode, clipped, edge.as_ref());
        options.sample = sample;
        let mut paint = LayerPaint {
            channel: raw.get("writeChannel").and_then(Value::as_str)
                .and_then(|key| ["r", "g", "b", "a"].iter().position(|&name| name == key))
                .map(|index| (index, self.transfer)),
            target, measure: None, touched, options, mask, store: false, local, picked: 0.0,
            gates: tone.map(|tone| ToneGates::new(tone, self.transfer)),
        };
        self.draw_content(raw, &mut paint)?;
        Ok(paint.picked)
    }

    fn draw(
        &self,
        raw: &Value,
        layer: &Layer<'_>,
        action: Action,
        target: &mut [Pixel],
        sample: isize,
        local: bool,
        touched: Option<&Cell<[usize; 2]>>,
    ) -> Result<f32> {
        if raw["kind"] == "adjustment" {
            self.adjust(raw, layer, action, target, None, None)?;
            return Ok(0.0);
        }
        self.with_layer_mask(raw, layer, |mask| {
            self.draw_masked(raw, layer, action, target, mask, sample, local, touched)
        })
    }

    fn with_layer_mask<T>(
        &self,
        raw: &Value,
        layer: &Layer<'_>,
        paint: impl FnOnce(Option<&DrawingMask>) -> Result<T>,
    ) -> Result<T> {
        if layer.mask_enabled {
            self.with_mask(raw, paint)
        } else {
            paint(None)
        }
    }

    fn adjust(
        &self,
        raw: &Value,
        layer: &Layer<'_>,
        action: Action,
        target: &mut [Pixel],
        output: Option<[usize; 4]>,
        scan: Option<std::ops::Range<usize>>,
    ) -> Result<()> {
        let adjustment = &raw["adjustment"];
        let opacity = layer.opacity as f32;
        if let Some(filter) = pattern::Filter::parse(adjustment, self.grid[1], self.transfer)? {
            return self.with_layer_mask(raw, layer, |mask| {
                filter.apply(target, self.grid, self.transfer, mask, opacity, layer.mode,
                    matches!(action, Action::Clipped));
                Ok(())
            });
        }
        if let Some(sharpen) = spatial_adjustment(adjustment) {
            let radius = adjustment["radius"].as_f64().ok_or("滤镜半径无效")?;
            let options = SpatialOptions {
                opacity,
                amount: (adjustment["amount"].as_f64().unwrap_or(0.0) / 100.0) as f32,
                threshold: (adjustment["threshold"].as_f64().unwrap_or(0.0) / 255.0) as f32,
                mode: layer.mode,
                clipped: matches!(action, Action::Clipped),
                sharpen,
            };
            let side = self.grid[0];
            let Some((region, occupied)) = plan_spatial_filter(target, side, self.grid[1], radius, &options, scan.unwrap_or(0..side)) else {
                return Ok(());
            };
            return self.with_layer_mask(raw, layer, |mask| {
                if let Some(rect) = output.filter(|_| !sharpen && layer.mode == NORMAL
                    && opacity == 1.0 && mask.is_none() && !options.clipped && radius >= 32.0)
                {
                    crate::filters::preview_blur(target, side, &region, occupied, rect)?;
                } else {
                    apply_spatial_filter(target, side, &region, &options, self.space, mask, occupied)?;
                }
                Ok(())
            });
        }
        let (program, neutral) = PreparedAdjustment::authored(adjustment)?;
        if neutral && layer.mode == NORMAL {
            return Ok(());
        }
        self.with_layer_mask(raw, layer, |mask| {
            program.apply(target, self.space, opacity, layer.mode, mask);
            Ok(())
        })
    }

    fn draw_content(&self, raw: &Value, paint: &mut LayerPaint<'_>) -> Result<()> {
        let side = self.grid[0];
        let warp = Option::<AuthoredWarp>::deserialize(&raw["warp"])?;
        match raw["kind"].as_str() {
            Some("pixel") => {
                let mut checkpoint = None;
                if !raw["raster"].is_null() {
                    checkpoint = Some(precision::sources::checkpoint(self, &raw["raster"])?);
                }
                let strokes = pixel_strokes(raw);
                if strokes.is_empty() {
                    if let Some(pixels) = checkpoint {
                        for (tile, pixels) in pixels.chunks(DOCUMENT_TILE_PIXELS).enumerate() {
                            let first = tile * DOCUMENT_TILE_PIXELS;
                            paint.draw(
                                pixels
                                    .iter()
                                    .copied()
                                    .enumerate()
                                    .filter(|(_, ink)| ink[3] > 0.0)
                                    .map(|(i, ink)| (first + i, ink)),
                            );
                        }
                    }
                } else {
                    pixels::draw(self, paint, raw, strokes, checkpoint)?;
                }
            }
            Some("image") => {
                let placement = Placement::deserialize(raw)?.values();
                if let Some(instance) = embedded::instance(raw)? {
                    let image = &self.embedded[&instance];
                    self.image(paint, image.size, &image.pixels, placement, warp.as_ref(), [0, 0, image.size[0]])?;
                } else {
                    if let Some(cache) = self.image_cache {
                        let key = raw["asset"].as_str().ok_or("图像素材缺失")?;
                        match cache.get(key).ok_or("图像素材缺失")? {
                            CachedImage::Rows(source) => {
                                let mut source = source.borrow_mut();
                                if let Some(warp) = warp.as_ref() {
                                    return precision::sources::draw_warped(&mut source, self.grid, placement, warp, paint);
                                }
                                let size = source.size;
                                let (matrix, rows, side) = self.image_placement(size, placement, paint.local_pixel());
                                if rows[0] >= rows[1] { return Ok(()); }
                                let rect @ [x, y, stride, height] = precision::sources::footprint(size, matrix, side);
                                if stride == 0 || height == 0 { return Ok(()); }
                                if stride * height > precision::sources::MAX_FLOAT_PIXELS {
                                    // Pin the packed rows while visiting smaller windows, since
                                    // the next horizontal window can use earlier scanlines.
                                    source.prepare(affine_footprint(size, matrix, side))?;
                                    return precision::sources::draw_minified(
                                        &mut source, matrix, side, [0, side - rows[1], side, side - rows[0]], paint,
                                    );
                                }
                                let pixels = source.crop(rect)?;
                                return self.image(paint, size, &pixels, placement, None, [x, y, stride]);
                            }
                            CachedImage::Legacy(size, pixels) => {
                                return self.image(paint, *size, pixels, placement, warp.as_ref(), [0, 0, size[0]]);
                            }
                        }
                    }
                    let path = self.asset(&raw["asset"])?;
                    let authored = !raw["text"].is_null() || paint.channel.is_some();
                    let sample = paint.local_pixel();
                    if let Some(cache) = self.tile_cache {
                        if let Some(tile) = cache.take().filter(|tile| {
                            warp.is_none() && tile.path == *path && tile.authored == authored
                                && tile.placement == placement && tile.sample == sample
                        }) {
                            self.image(paint, tile.size, &tile.pixels, placement, None, tile.crop)?;
                            cache.set(Some(tile));
                            return Ok(());
                        }
                    }
                    let (reader, stamp) = crate::document_png::tile_cache::open(
                        path, self.tile_cache.is_some(),
                    )?;
                    let size = [reader.info().width as usize, reader.info().height as usize];
                    // Judge the whole padded tile, including the filter halo.
                    // At 8K this limits warped windows to 4096 and drafts to 2048.
                    // A 4:1 source/window area ratio leaves 64 float RGBA
                    // bytes per output tap for its 24-byte (id,u,v) record
                    // plus row bins, including wide and portrait sources.
                    let ratio = if warp.is_some() && self.grid[0] < self.grid[1] { 4 } else { 16 };
                    if (warp.is_some() || sample.is_none() && self.grid[0] == self.grid[1])
                        && !reader.info().interlaced
                        && size.iter().all(|&n| n <= 8192)
                        && size[0] * size[1] >= ratio * side * side
                    {
                        if let Some(warp) = warp.as_ref() {
                            return placed_preview::warped(self, reader, stamp, authored, placement, warp, paint);
                        }
                        let source = crate::document_png::strips::Source::preview(reader, self.space, authored)?;
                        let (matrix, rows, _) = self.image_placement(size, placement, None);
                        return placed_preview::draw(source, matrix, side, rows, paint);
                    }
                    let [x, y, stride, height] = if warp.is_none()
                        && (self.grid[0] < self.grid[1] || sample.is_some())
                    {
                        let (matrix, _, side) = self.image_placement(size, placement, sample);
                        affine_footprint(size, matrix, side)
                    } else {
                        [0, 0, size[0], size[1]]
                    };
                    let (pixels, crop) = crate::document_png::tile_cache::read(
                        reader, stamp, self.space, authored, [x, y, stride, height],
                    )?;
                    self.image(paint, size, &pixels, placement, warp.as_ref(), crop)?;
                    if let Some(cache) = self.tile_cache {
                        // A typical 256px brush tile plus bilinear taps fits in 2 MiB.
                        if warp.is_none() && pixels.len() <= 2 * 1024 * 1024 / size_of::<Pixel>() {
                            cache.set(Some(DecodedTile {
                                path: path.clone(), authored, placement, sample, size, crop, pixels,
                            }));
                        }
                    }
                }
            }
            Some("shape") => {
                let shape = ShapeInput::deserialize(&raw["shape"])?;
                let stroke = shape.stroke.filter(|_| shape.stroke_width != 0.0);
                if shape.fill.is_none() && stroke.is_none() {
                    return Ok(());
                }
                let color =
                    |value: Option<&str>| value.map_or(Ok([0.0; 3]), |color| self.color(color));
                let style = ShapeStyle {
                    dimensions: [shape.width, shape.height],
                    radius: shape.corner_radius,
                    stroke_width: stroke.map_or(0.0, |_| shape.stroke_width),
                    fill: color(shape.fill)?,
                    stroke: color(stroke)?,
                    filled: shape.fill.is_some(),
                    rectangle: shape.kind == "rectangle",
                };
                let placement = Placement::deserialize(raw)?.values();
                if shape.kind == "path" {
                    let geometry = shape.geometry.filter(|p| p.valid() && p.anchors.len() >= 2)
                        .ok_or("路径几何无效")?;
                    if !crate::pen_path::valid_shape_contours(&geometry, &shape.contours, style.filled) {
                        return Err("路径子轮廓无效".into());
                    }
                    let effects = crate::vector_path::PathEffects {
                        end_width: stroke.and(shape.end_width),
                        stroke_end: shape.stroke_end.map(|hex| self.color(hex)).transpose()?,
                        fill_end: shape.fill_end.map(|hex| self.color(hex)).transpose()?,
                        svg_ramp: match (shape.fill_interpolation, shape.fill, shape.fill_end) {
                            (Some("sRGB"), Some(a), Some(b)) if self.space != "linear" => Some(
                                crate::vector_path::svg_ramp(self.space, color_bytes(a)?, color_bytes(b)?)?,
                            ),
                            _ => None,
                        },
                        fill_angle: shape.fill_angle.unwrap_or(0.),
                        mirror_x: matches!(shape.mirror, Some("x" | "xy")),
                        mirror_y: matches!(shape.mirror, Some("y" | "xy")),
                    };
                    let (path, bounds) = crate::vector_path::PathPaint::prepare(
                        self.grid, placement, &style, &geometry, &shape.contours, effects,
                    );
                    if let Some(warp) = &warp {
                        draw_warped_layer(
                            self.grid, placement, warp, WarpedLayer::Path(&path, style.dimensions),
                            |pixels| paint.draw(pixels.iter().copied()),
                        )?;
                    } else {
                        for band in bands(paint.bounds(bounds, side)) {
                            paint.draw(path.pixels(band));
                        }
                    }
                    return Ok(());
                }
                let (shape, bounds) = Shape::prepare(self.grid, placement, &style);
                if let Some(warp) = &warp {
                    draw_warped_layer(
                        self.grid,
                        placement,
                        warp,
                        WarpedLayer::Shape(&shape, style.dimensions),
                        |pixels| paint.draw(pixels.iter().copied()),
                    )?;
                } else {
                    let flat = !paint.store && !paint.target.is_empty()
                        && paint.gates.is_none() && paint.options.flat_fill_opacity().is_some_and(
                            |opacity| shape.composite_flat_rectangle(paint.target, bounds, opacity, paint.mask),
                        );
                    if !flat {
                        for band in bands(paint.bounds(bounds, side)) {
                            paint.draw(shape.pixels(band));
                        }
                    }
                }
            }
            Some("gradient") => {
                let spec = GradientInput::deserialize(&raw["gradient"])?;
                let [x, y] = spec.start;
                let [end_x, end_y] = spec.end;
                let gradient = Gradient::new([x, y, end_x, end_y], spec.kind == "radial");
                let stop = |i: usize| -> Result<Pixel> {
                    let [r, g, b] = self.color(spec.colors[i])?;
                    Ok([r, g, b, spec.alpha[i] as f32])
                };
                let stops = [stop(0)?, stop(1)?];
                let transform = Option::<[f64; 6]>::deserialize(&raw["gradientTransform"])?;
                let mut sources = StrokeSources::new(self.assets);
                let shaped = spec.selection != SelectionShape::default();
                let rect = spec.clip.or(if transform.is_none() && shaped {
                    Some([0.0, 0.0, 1.0, 1.0])
                } else {
                    None
                });
                let [_, raster, ox, oy] = self.grid;
                let selection = rect.map(|rect| {
                    let grid = transform.map_or(self.grid, |space| {
                        crate::sampling::MaskProjection::affine_source_grid(self.grid, space, DEFAULT_MASK_SPACE)
                    });
                    gradient_selection(&mut sources, rect, &spec.selection, grid, transform.is_some())
                }).transpose()?;
                let authored = selection.as_ref().map(|clip| clip.bounds);
                let bounds = if transform.is_some() && side != raster {
                    let full = gradient_bounds(raster, authored, transform);
                    std::array::from_fn(|i| full[i].saturating_sub(if i < 2 { oy } else { ox }).min(side))
                } else {
                    gradient_bounds(side, authored, transform)
                };
                let clip = if shaped || transform.is_some() {
                    selection.as_ref().map(|s| Clip::selection(s, raster))
                } else {
                    None
                };
                for band in bands(paint.bounds(bounds, side)) {
                    paint.draw(gradient_pixels(
                        self.grid, band, &gradient, stops, transform, clip,
                    ));
                }
            }
            _ => return Err("绘制图层无法在原生烘焙中栅格化".into()),
        }
        Ok(())
    }

    fn image_placement(
        &self, size: [usize; 2], placement: [f64; 6], sample: Option<usize>,
    ) -> ([f64; 6], [usize; 2], usize) {
        let [side, raster, left, bottom] = self.grid;
        let top = raster - bottom - side;
        let mut affine = [0.0; 6];
        let mut rows = [0; 2];
        let (side, left, top) = sample.map_or((side, left, top), |id| {
            (1, left + id % side, top + side - 1 - id / side)
        });
        arachne_plan_image_placement_v1(
            &size,
            &[side; 2],
            raster,
            &placement,
            &[0, 0, left as isize, top as isize],
            true,
            &mut affine,
            &mut rows,
        );
        (affine, rows, side)
    }

    fn image(
        &self,
        paint: &mut LayerPaint<'_>,
        size: [usize; 2],
        pixels: &[Pixel],
        placement: [f64; 6],
        warp: Option<&AuthoredWarp>,
        crop @ [ox, oy, stride]: [usize; 3],
    ) -> Result<()> {
        if let Some(warp) = warp {
            draw_warped_layer(
                self.grid,
                placement,
                warp,
                WarpedLayer::Image(pixels, size),
                |pixels| paint.draw(pixels.iter().copied()),
            )?;
            return Ok(());
        }
        let sample = paint.local_pixel();
        let (affine, rows, side) = self.image_placement(size, placement, sample);
        if rows[0] >= rows[1] {
            return Ok(());
        }
        // A 1:1 image may occupy only part of the editing grid. At exact
        // pixel centers both interpolation weights are zero. Intersect the
        // source with this tile and draw its rows without staging samples.
        let [a, b, x, d, e, y] = affine;
        if [a, b, d, e] == [1., 0., 0., 1.] && x.fract() == 0. && y.fract() == 0. {
            let overlap = |offset: f64, length: usize| {
                let dst = (-offset).max(0.) as usize;
                let src = offset.max(0.) as usize;
                (dst, src, side.saturating_sub(dst).min(length.saturating_sub(src)))
            };
            let (left, sx, width) = overlap(x, size[0]);
            let (top, sy, height) = overlap(y, size[1]);
            if width == 0 || height == 0 {
                return Ok(());
            }
            let bottom = side - top - height;
            for [first, last, _, _] in bands([0, height, 0, width]) {
                paint.draw((first..last).flat_map(|row| {
                    let start = (sy + height - 1 - row - oy) * stride + (sx - ox);
                    let dst = (bottom + row) * side + left;
                    pixels[start..start + width]
                        .iter()
                        .copied()
                        .enumerate()
                        .filter(|(_, ink)| ink[3] > 0.0)
                        .map(move |(col, ink)| (sample.unwrap_or(dst + col), ink))
                }));
            }
            return Ok(());
        }
        Self::draw_image_bands(paint, size, pixels, crop, affine, side, 0..side, rows);
        Ok(())
    }

    fn draw_image_bands(
        paint: &mut LayerPaint<'_>, size: [usize; 2], pixels: &[Pixel], crop: [usize; 3],
        affine: [f64; 6], side: usize, columns: std::ops::Range<usize>, rows: [usize; 2],
    ) {
        let sample = paint.local_pixel();
        let width = columns.len();
        let step = (131072 / width).max(1).min(rows[1] - rows[0]);
        let mut ids = Vec::<isize>::with_capacity(step * width);
        let mut values = Vec::<Pixel>::with_capacity(step * width);
        for start in (rows[0]..rows[1]).step_by(step) {
            let count = step.min(rows[1] - start);
            ids.clear();
            values.clear();
            let used = sample_affine_region(
                pixels, size, crop, affine, [side; 2], columns.clone(), start,
                &mut values.spare_capacity_mut()[..count * width],
                Some(&mut ids.spare_capacity_mut()[..count * width]),
            );
            // The sampler initializes exactly the occupied prefix of both bands.
            unsafe {
                ids.set_len(used);
                values.set_len(used);
            }
            let samples = ids
                .iter()
                .zip(&values)
                .map(|(&id, &pixel)| (sample.unwrap_or(id as usize), pixel));
            paint.draw(samples);
        }
    }
}
