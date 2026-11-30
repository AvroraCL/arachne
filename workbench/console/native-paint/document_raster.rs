//! Rasterize authored drawing layers on their original editing grid.

mod embedded;
mod pixels;
mod retouch;
mod strokes;

use crate::adjustments::PreparedAdjustment;
use crate::bicubic_resize::PreviewFrame;
use crate::composite::{draw_source, drawing_blend_mode, TileBlend, ToneGates, NORMAL};
use crate::document_dimensions::{
    default_frame, exact_window, sample_resolution, texture_sample, EDITING_SIDE,
};
use crate::document_png::document_raster_plane;
use crate::document_stack::{paint_native, Action, Layer};
use crate::drawing_scratch::{DrawingScratch, Pixel};
use crate::feather_mask::{
    mask_shift, translated_source_grid, translation_only, AuthoredGradient, AuthoredMask,
    AuthoredMaskSource, AuthoredMaskWarp, DrawingMask, DEFAULT_MASK_SPACE,
};
use crate::filters::{apply_spatial_filter, gaussian_box, plan_spatial_filter, SpatialOptions};
use crate::framed_document::{pack_frame, pack_mask_frame, pack_mask_grid};
use crate::image_gradient::{gradient_bounds, gradient_pixels, Clip, Gradient};
use crate::layer_styles::{apply_styles, StyleBlend};
use crate::mask::DOCUMENT_TILE_PIXELS;
use crate::mask_replay::{MaskHistory, MaskPixels};
use crate::sampling::{
    arachne_plan_image_placement_v1, arachne_sample_affine_v3, draw_warped_layer, WarpedLayer,
};
use crate::shapes::{Shape, ShapeStyle};
use crate::stroke_blocks::decode_strokes;
use crate::transfer::WorkingTransfer;
use crate::uv_selection::{uv_pixel_bounds, Selection, SelectionShape};
use crate::warp_setup::AuthoredWarp;
use indexmap::IndexMap;
use serde::Deserialize;
use serde_json::Value;
use std::collections::HashMap;
use std::path::PathBuf;
use strokes::{StrokeSources, UvStroke};

type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;

fn pixel_strokes(layer: &Value) -> &[Value] {
    layer["strokes"].as_array().map_or(&[], Vec::as_slice)
}

fn has_mask_warps(layer: &Value) -> bool {
    layer["maskWarpSteps"]
        .as_array()
        .is_some_and(|steps| !steps.is_empty())
}

fn spatial_adjustment(adjustment: &Value) -> Option<bool> {
    match adjustment["type"].as_str() {
        Some("gaussianBlur") => Some(false),
        Some("unsharpMask") => Some(true),
        _ => None,
    }
}

fn padded_window(
    [left, top, side]: [usize; 3],
    authored: &[Value],
    layers: &[Layer<'_>],
) -> Option<[usize; 3]> {
    let mut padding = 0;
    for (index, entry) in authored.iter().enumerate() {
        if has_mask_warps(entry)
            || !entry["gradientTransform"].is_null()
            || spatial_adjustment(&entry["adjustment"]).is_some()
        {
            return None;
        }
        if let Some(transform) = entry["maskTransform"].as_array() {
            if !entry["maskGradient"].is_null()
                || transform[..4]
                    .iter()
                    .zip(DEFAULT_MASK_SPACE)
                    .any(|(value, identity)| value.as_f64() != Some(identity))
            {
                return None;
            }
        }
        if [&entry["gradient"], &entry["maskGradient"]]
            .iter()
            .any(|gradient| {
                gradient["feather"]
                    .as_f64()
                    .is_some_and(|feather| feather > 0.0)
            })
        {
            return None;
        }
        if let Some(strokes) = entry["maskStrokes"].as_array() {
            let strokes = decode_strokes::<MaskStroke>(strokes).ok()?;
            if strokes.iter().any(|stroke| {
                stroke.geometry.selection.feather > 0.0
                    || entry.get("maskTransform").is_some() && !translation_only(stroke.space())
            }) {
                return None;
            }
        }
        padding += pixels::window_padding(pixel_strokes(entry))?;
        if let Some(styles) = layers.get(index).and_then(|layer| layer.styles.as_ref()) {
            padding += styles.window_padding()?;
        }
        if let Some(feather) = entry["maskFeather"]
            .as_f64()
            .filter(|&feather| feather != 0.0)
        {
            padding += 3 * (gaussian_box(feather).0 + 1);
        }
    }
    let padded = side + 2 * padding;
    (padded <= 2048).then(|| {
        let origin = |offset: usize| offset.saturating_sub(padding).min(EDITING_SIDE - padded);
        [origin(left), origin(top), padded]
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
    fn canvas(&self) -> Result<([usize; 2], [f64; 4])> {
        let dimensions = [self.width.unwrap_or(EDITING_SIDE), self.height.unwrap_or(EDITING_SIDE)];
        if dimensions
            .iter()
            .any(|&side| !(1..=EDITING_SIDE).contains(&side))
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
                (dimensions, EDITING_SIDE)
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
                .and_then(|window| padded_window(window, authored, layers))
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
            let window = if matches!(output, OutputFrame::Texture(_)) && resolution != EDITING_SIDE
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
    let Plan {
        grid,
        frame,
        window,
    } = document.plan(output, authored, &[])?;
    let Some(layer) = authored.iter().find(|layer| layer["id"] == inspect) else {
        return Ok(vec![[0; 4]; frame.target[0] * frame.target[1]]);
    };
    let canvas = Canvas {
        grid,
        window,
        space: document.color_space,
        transfer: WorkingTransfer::new(document.color_space),
        assets,
        embedded: Default::default(),
    };
    canvas.with_mask(layer, |mask| Ok(pack_mask_frame(mask, grid[0], &frame)))
}

fn render<'a, T>(
    renderer: &mut embedded::Renderer<'a>,
    document: &'a Value,
    output: OutputFrame,
    finish: impl FnOnce(&[[f32; 4]], usize, &PreviewFrame, &str) -> Result<T>,
) -> Result<T> {
    let authored = embedded::layers(document)?;
    let document = Document::deserialize(document)?;
    let layers = authored
        .iter()
        .map(|entry| {
            let mut layer = Layer::deserialize(entry)?;
            let blend = entry["blend"].as_str().unwrap_or("normal");
            layer.mode = drawing_blend_mode(blend)?;
            layer.passthrough = blend == "passThrough";
            layer.styles = layer
                .styles
                .and_then(|styles| styles.enabled(&entry["styles"]));
            Ok(layer)
        })
        .collect::<Result<Vec<_>>>()?;
    let Plan {
        grid,
        frame,
        window,
    } = document.plan(output, authored, &layers)?;
    let [side, resolution, ..] = grid;
    let transfer = WorkingTransfer::new(document.color_space);
    let canvas = Canvas {
        grid,
        window,
        space: document.color_space,
        transfer,
        assets: renderer.assets,
        embedded: renderer.prepare(authored, document.color_space)?,
    };
    let mut scratch = DrawingScratch::anonymous(side * side)?;
    let pixels = scratch.pixels();
    paint_native(
        &layers,
        pixels,
        side,
        resolution,
        transfer,
        &|index, action, target, _, _| {
            canvas.draw(&authored[index], &layers[index], action, target)?;
            Ok(0.0)
        },
        &|index, paint| canvas.with_mask(&authored[index], paint),
    )?;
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

#[derive(Deserialize)]
struct SavedMaskWarp {
    space: [f64; 6],
    placement: [f64; 6],
    from: Option<AuthoredWarp>,
    to: Option<AuthoredWarp>,
}

fn replay_mask_group(
    strokes: &[MaskStroke],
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

struct Canvas<'a> {
    grid: [usize; 4],
    window: Option<[usize; 3]>,
    space: &'a str,
    transfer: WorkingTransfer,
    assets: &'a IndexMap<String, PathBuf>,
    embedded: embedded::PlacedSources<'a>,
}

struct LayerPaint<'a> {
    target: &'a mut [Pixel],
    options: TileBlend,
    mask: Option<&'a DrawingMask>,
    store: bool,
    gates: Option<ToneGates>,
}

impl LayerPaint<'_> {
    fn draw(&mut self, pixels: impl Iterator<Item = (usize, Pixel)> + Clone) {
        draw_source(
            self.target,
            pixels,
            &self.options,
            self.mask,
            self.store,
            self.gates.as_mut(),
        );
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
        let ramp = &raw["maskGradient"];
        let gradient = if ramp.is_null() {
            None
        } else {
            let spec = GradientInput::deserialize(ramp)?;
            let stop = |i: usize| -> Result<f32> {
                let ink = f64::from(color_bytes(spec.colors[i])?[0]) / 255.0;
                let alpha = spec.alpha[i];
                Ok((ink * alpha + base * (1.0 - alpha)) as f32)
            };
            Some(AuthoredGradient {
                axes: [spec.start[0], spec.start[1], spec.end[0], spec.end[1]],
                stops: [stop(0)?, stop(1)?],
                radial: spec.kind == "radial",
                space: Option::<[f64; 6]>::deserialize(&ramp["maskSpace"])?
                    .unwrap_or(DEFAULT_MASK_SPACE),
                step: Option::<usize>::deserialize(&ramp["maskWarpIndex"])?.unwrap_or(0),
                clip: spec
                    .clip
                    .map(|rect| {
                        sources
                            .take_selection(self.grid, rect, &spec.selection)
                            .map(|clip| (rect, clip))
                    })
                    .transpose()?,
            })
        };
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
        if gradient
            .as_ref()
            .is_some_and(|gradient| gradient.step > warps.len())
        {
            return Err("渐变蒙版变形起点无效".into());
        }
        let transformed = raw.get("maskTransform").is_some() || !warps.is_empty();
        let mask = AuthoredMask {
            grid: self.grid,
            current: Option::<[f64; 6]>::deserialize(&raw["maskTransform"])?
                .unwrap_or(DEFAULT_MASK_SPACE),
            gradient,
            base,
            density,
            feather: raw["maskFeather"].as_f64().unwrap_or(0.0),
            transformed,
            warps,
        };
        let saved = raw["maskStrokes"].as_array().map_or(&[][..], Vec::as_slice);
        let strokes = decode_strokes::<MaskStroke>(saved)?;
        if let [stroke] = strokes.as_slice() {
            if saved[0].get("strokeBlock").is_none() && transformed {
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
            let grid = if mask.current != space {
                translated_source_grid(self.grid, mask_shift(mask.current), mask_shift(space))
            } else {
                self.grid
            };
            let pixels = replay_mask_group(group, grid, &mut sources)?;
            replay.push(AuthoredMaskSource {
                pixels,
                grid,
                space,
                step,
            });
        }
        mask.read(&replay, paint)
    }

    fn draw_masked(
        &self,
        raw: &Value,
        layer: &Layer<'_>,
        action: Action,
        target: &mut [Pixel],
        mask: Option<&DrawingMask>,
    ) -> Result<()> {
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
                    target: source,
                    options: TileBlend::drawing(1.0, NORMAL, false, edge.as_ref()),
                    mask,
                    store: true,
                    gates: None,
                },
            )?;
            let options = StyleBlend {
                opacity,
                mode,
                clipped,
                local: false,
                sample: -1,
                tone: tone.map_or(std::ptr::null(), |tone| tone),
            };
            // Tone borrows the current layer until the style blend returns.
            unsafe {
                apply_styles(
                    target,
                    source,
                    self.grid[0],
                    self.grid[1],
                    styles,
                    &self.transfer,
                    &options,
                )
            };
            return Ok(());
        }
        self.draw_content(
            raw,
            &mut LayerPaint {
                target,
                options: TileBlend::drawing(opacity, mode, clipped, edge.as_ref()),
                mask,
                store: false,
                gates: tone.map(|tone| ToneGates::new(tone, self.transfer)),
            },
        )
    }

    fn draw(
        &self,
        raw: &Value,
        layer: &Layer<'_>,
        action: Action,
        target: &mut [Pixel],
    ) -> Result<()> {
        if raw["kind"] == "adjustment" {
            return self.adjust(raw, layer, action, target);
        }
        self.with_layer_mask(raw, layer, |mask| {
            self.draw_masked(raw, layer, action, target, mask)
        })
    }

    fn with_layer_mask(
        &self,
        raw: &Value,
        layer: &Layer<'_>,
        paint: impl FnOnce(Option<&DrawingMask>) -> Result<()>,
    ) -> Result<()> {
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
    ) -> Result<()> {
        let adjustment = &raw["adjustment"];
        let opacity = layer.opacity as f32;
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
            let Some(region) = plan_spatial_filter(target, side, radius, &options) else {
                return Ok(());
            };
            return self.with_layer_mask(raw, layer, |mask| {
                apply_spatial_filter(target, side, &region, &options, self.space, mask)?;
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
                    let (_, pixels) = document_raster_plane(
                        self.asset(&raw["raster"])?,
                        self.space,
                        false,
                        Some((side, self.window)),
                    )?;
                    checkpoint = Some(pixels);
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
                    pixels::draw(self, paint, strokes, checkpoint)?;
                }
            }
            Some("image") => {
                let placement = Placement::deserialize(raw)?.values();
                if let Some(instance) = embedded::instance(raw)? {
                    let image = &self.embedded[&instance];
                    self.image(paint, image.size, &image.pixels, placement, warp.as_ref())?;
                } else {
                    let (size, pixels) = document_raster_plane(
                        self.asset(&raw["asset"])?,
                        self.space,
                        !raw["text"].is_null(),
                        None,
                    )?;
                    self.image(paint, size, &pixels, placement, warp.as_ref())?;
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
                    for band in bands(bounds) {
                        paint.draw(shape.pixels(band));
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
                let selection = rect
                    .map(|rect| sources.selection(self.grid, rect, &spec.selection))
                    .transpose()?;
                let bounds = gradient_bounds(side, selection.map(|clip| clip.bounds), transform);
                let clip = if shaped || transform.is_some() {
                    selection.map(Clip::selection)
                } else {
                    None
                };
                for band in bands(bounds) {
                    paint.draw(gradient_pixels(
                        self.grid, band, &gradient, stops, transform, clip,
                    ));
                }
            }
            _ => return Err("绘制图层无法在原生烘焙中栅格化".into()),
        }
        Ok(())
    }

    fn image(
        &self,
        paint: &mut LayerPaint<'_>,
        size: [usize; 2],
        pixels: &[Pixel],
        placement: [f64; 6],
        warp: Option<&AuthoredWarp>,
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
        let [side, raster, left, bottom] = self.grid;
        let top = raster - bottom - side;
        if size == [raster; 2] && placement == [0.5, 0.5, 1.0, 0.0, 1.0, 1.0] {
            for [first, last, _, _] in bands([0, side, 0, side]) {
                paint.draw((first..last).flat_map(|row| {
                    let start = (top + side - 1 - row) * raster + left;
                    pixels[start..start + side]
                        .iter()
                        .copied()
                        .enumerate()
                        .filter(|(_, ink)| ink[3] > 0.0)
                        .map(move |(col, ink)| (row * side + col, ink))
                }));
            }
            return Ok(());
        }
        let mut affine = [0.0; 6];
        let mut rows = [0; 2];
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
        let step = (131072 / side).max(1);
        let [width, height] = size;
        let mut ids = Vec::<isize>::with_capacity(step * side);
        let mut values = Vec::<Pixel>::with_capacity(step * side);
        for start in (rows[0]..rows[1]).step_by(step) {
            let count = step.min(rows[1] - start);
            ids.clear();
            values.clear();
            // Buffers cover the entire band. Each emitted pixel has a unique
            // index inside this target grid.
            let used = unsafe {
                arachne_sample_affine_v3(
                    pixels.as_ptr(),
                    width,
                    height,
                    &affine,
                    side,
                    side,
                    start,
                    count,
                    values.spare_capacity_mut().as_mut_ptr(),
                    ids.spare_capacity_mut().as_mut_ptr(),
                )
            };
            unsafe {
                ids.set_len(used);
                values.set_len(used);
            }
            let samples = ids
                .iter()
                .zip(&values)
                .map(|(&id, &pixel)| (id as usize, pixel));
            paint.draw(samples);
        }
        Ok(())
    }
}
