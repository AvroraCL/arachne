//! Execute drawing selections that do not require a composed image.

use crate::{
    asset_png::{stage_project_png, Asset},
    bicubic_resize, byte_mask, document_png,
    document_raster::{drawing_canvas, render_document, with_layer_mask, DocumentInput, OutputFrame},
    edge, filters, framed_document::pack_frame, local_edge, morphology, path_selection,
    pen_geometry, sampling, selection, selection_masks, uv_selection::SelectionFrame,
};
use crate::drawing_scratch::{DrawingScratch, Pixel};
use crate::feather_mask::DrawingMask;
use crate::pen_path::PenPath;
use crate::color_pixels::ColorEncoding;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::{
    collections::BTreeMap,
    fs,
    io::{BufWriter, Read, Write},
    path::{Path, PathBuf},
};

mod native_stack;
mod saved_mask;
pub(crate) mod uv_mask;
pub(crate) use native_stack::NativeStack;

type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;
const DOCUMENT_SIZE: usize = 4096;
const INVALID: &str = "选区修改参数无效";

#[derive(Deserialize)]
struct MaskGrid {
    size: usize,
    assets: BTreeMap<String, PathBuf>,
}

#[derive(Deserialize)]
struct Request {
    #[serde(flatten)]
    grid: MaskGrid,
    frame: [f64; 4],
    #[serde(rename = "outputSize")]
    output_size: Option<[usize; 2]>,
    selection: Selection,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Selection {
    source: Source,
    operation: Operation,
    previous: Option<Shape>,
    candidate: Option<Shape>,
    transform: Option<Affine>,
    edge: Option<LocalEdge>,
    strokes: Option<Vec<MaskStroke>>,
    path: Option<PenPath>,
    pixels: Option<usize>,
    #[serde(default)]
    feather: u16,
}

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "lowercase")]
enum Source {
    Path,
    Refine,
}

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "camelCase")]
enum Operation {
    Replace,
    Invert,
    Add,
    Subtract,
    Intersect,
    Expand,
    Contract,
    Smooth,
    Reshape,
    LocalEdge,
    QuickMask,
}

type Point = [f64; 2];
type Ring = Vec<Point>;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct LocalEdge {
    points: Vec<Point>,
    radius: usize,
    amount: i32,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct MaskStroke {
    points: Vec<Point>,
    radius: usize,
    opacity: u8,
    protect: bool,
}

// The overlay is transient. Rasterize once on confirmation, reusing the same
// 4K coverage grid and bounded brush stencil as local selection refinement.
fn paint_mask(pixels: &mut [u8], size: usize, strokes: &[MaskStroke], aspect: f64) -> Result<()> {
    let mut budget = 256 * 1024 * 1024usize;
    if !(1..=1024).contains(&strokes.len()) {
        return Err(INVALID.into());
    }
    for stroke in strokes {
        if !(1..=8192).contains(&stroke.points.len())
            || !stroke.points.iter().flatten().copied().all(normalized)
            || !(1..=512).contains(&stroke.radius)
        {
            return Err(INVALID.into());
        }
        // The editor sends a radius in horizontal grid units. After a
        // nonuniform resize, a round output tip spans different grid radii.
        let rx = stroke.radius;
        let ry = (rx as f64 * aspect).round().clamp(1., DOCUMENT_SIZE as f64) as usize;
        let [left, mut top, right, mut bottom] = local_edge::window(&stroke.points, size, rx, 0);
        if ry != rx {
            [_, top, _, bottom] = local_edge::window(&stroke.points, size, ry, 0);
        }
        let shape = [right - left, bottom - top];
        let cost = shape[0] * shape[1] + stroke.points.len() * stroke.radius;
        budget = budget.checked_sub(cost).ok_or("快速蒙版笔触过多，请分批应用")?;
        let mut points = local_edge::local_points(&stroke.points, size, [left, top, right, bottom]);
        // Sweep the ordinary round stencil in a square-pixel scratch tile.
        // Compress only the longer radius so the scratch stays within budget.
        let radius = rx.min(ry);
        let work = std::array::from_fn(|i| {
            let axis = [rx, ry][i];
            ((shape[i] * radius + axis / 2) / axis).max(1)
        });
        if work != shape {
            for point in &mut points {
                for i in 0..2 {
                    point[i] *= work[i] as f64 / shape[i] as f64;
                }
            }
        }
        let mut weights = vec![0; work[0] * work[1]];
        local_edge::stencil(&mut weights, &points, work, radius as f64);
        if work != shape {
            weights = bicubic_resize::bilinear_gray(work, shape, |x, y| weights[y * work[0] + x]);
        }
        for (y, row) in weights.chunks_exact(shape[0]).enumerate() {
            let start = (top + y) * size + left;
            for (pixel, &weight) in pixels[start..start + shape[0]].iter_mut().zip(row) {
                let alpha = (u32::from(weight) * u32::from(stroke.opacity) + 127) / 255;
                let target = if stroke.protect { 0 } else { 255 };
                *pixel = ((u32::from(*pixel) * (255 - alpha) + target * alpha + 127) / 255) as u8;
            }
        }
    }
    Ok(())
}

#[derive(Deserialize)]
struct Shape {
    rect: [f64; 4],
    coverage: Option<String>,
    polygon: Option<Ring>,
    regions: Option<Vec<Vec<Ring>>>,
    #[serde(default)]
    feather: u16,
}

#[derive(Deserialize)]
struct Affine {
    offset: Point,
    scale: Point,
    angle: f64,
    pivot: Point,
}

struct Tile {
    left: usize,
    top: usize,
    width: usize,
    height: usize,
    bytes: Vec<u8>,
}

fn normalized(value: f64) -> bool {
    (0.0..=1.0).contains(&value)
}

impl MaskGrid {
    fn shape_bounds(&self, shape: &Shape) -> Result<[usize; 4]> {
        if !shape.rect.iter().copied().all(normalized)
            || shape.rect[0] >= shape.rect[2]
            || shape.rect[1] >= shape.rect[3]
            || shape.feather > 256
        {
            return Err(INVALID.into());
        }
        Ok(shape.rect.map(|edge| (edge * self.size as f64 - 0.5).ceil() as usize))
    }

    fn render_tile(&self, shape: &Shape) -> Result<Tile> {
        let size = self.size;
        let [x0, y0, x1, y1] = self.shape_bounds(shape)?;
        let (width, height) = (x1 - x0, y1 - y0);
        let mut bytes = vec![0; width * height];
        if width == 0 || height == 0 {
            return Ok(Tile {
                left: x0,
                top: y0,
                width,
                height,
                bytes,
            });
        }
        let polygon = shape
            .polygon
            .as_ref()
            .map(|ring| std::slice::from_ref(ring));
        if let Some(asset) = &shape.coverage {
            let path = self.assets.get(asset).ok_or("找不到选区覆盖图")?;
            let crop = [x0, y0, width, height].map(|value| value as u32);
            let valid = if size == DOCUMENT_SIZE {
                document_png::decode_selection(
                    &fs::read(path)?,
                    DOCUMENT_SIZE as u32,
                    crop,
                    0,
                    &mut bytes,
                )?
            } else {
                let mut scaled = vec![0; size * size];
                let valid = document_png::decode_selection(
                    &fs::read(path)?,
                    DOCUMENT_SIZE as u32,
                    [0, 0, DOCUMENT_SIZE as u32, DOCUMENT_SIZE as u32],
                    size as u32,
                    &mut scaled,
                )?;
                for (y, row) in bytes.chunks_exact_mut(width).enumerate() {
                    row.copy_from_slice(&scaled[(y0 + y) * size + x0..(y0 + y) * size + x1]);
                }
                valid
            };
            if !valid {
                return Err("选区覆盖图格式无效".into());
            }
        } else if polygon.is_some() || shape.regions.is_some() {
            let mut points = Vec::new();
            let mut rings = vec![0];
            let mut regions = vec![0];
            let mut add_region = |contours: &[Ring]| -> Result<()> {
                if contours.is_empty() {
                    return Err(INVALID.into());
                }
                for ring in contours {
                    if ring.len() < 3 || !ring.iter().flatten().copied().all(normalized) {
                        return Err(INVALID.into());
                    }
                    points.extend_from_slice(ring);
                    rings.push(points.len());
                }
                regions.push(rings.len() - 1);
                Ok(())
            };
            if let Some(region) = polygon {
                add_region(region)?;
            }
            if let Some(items) = &shape.regions {
                for item in items {
                    add_region(item)?;
                }
            }
            SelectionFrame {
                raster: size,
                origin_x: 0,
                origin_y: 0,
                left: x0,
                right: x1,
                top: size - y1,
                bottom: size - y0,
            }
            .fill_regions(&points, &rings, &regions, &mut bytes, width, 255);
            for row in 0..height / 2 {
                let lower = height - row - 1;
                let (top, bottom) = bytes.split_at_mut(lower * width);
                top[row * width..(row + 1) * width].swap_with_slice(&mut bottom[..width]);
            }
        } else {
            bytes.fill(255);
        }
        if shape.feather == 0 {
            return Ok(Tile {
                left: x0,
                top: y0,
                width,
                height,
                bytes,
            });
        }
        let radius = f64::from(shape.feather) * size as f64 / DOCUMENT_SIZE as f64;
        let pad = (3.0 * radius).ceil() as usize + 1;
        let (left, top) = (x0.saturating_sub(pad), y0.saturating_sub(pad));
        let width_padded = (x1 + pad).min(size) - left;
        let height_padded = (y1 + pad).min(size) - top;
        let mut expanded = vec![0; width_padded * height_padded];
        for (row, values) in bytes.chunks_exact(width).enumerate() {
            let start = (y0 - top + row) * width_padded + x0 - left;
            expanded[start..start + width].copy_from_slice(values);
        }
        byte_mask::gaussian(&mut expanded, [width_padded, height_padded], radius as f32);
        Ok(Tile {
            left,
            top,
            width: width_padded,
            height: height_padded,
            bytes: expanded,
        })
    }

    fn mask(&self, shape: Option<&Shape>) -> Result<Vec<u8>> {
        let size = self.size;
        let Some(shape) = shape else { return Ok(vec![0; size * size]); };
        if let Some(asset) = shape.coverage.as_ref().filter(|_| shape.feather == 0) {
            let bounds = self.shape_bounds(shape)?;
            let path = self.assets.get(asset).ok_or("找不到选区覆盖图")?;
            let mut pixels = vec![0; size * size];
            let resized = if size == DOCUMENT_SIZE { 0 } else { size as u32 };
            let valid = document_png::decode_selection(
                &fs::read(path)?, DOCUMENT_SIZE as u32,
                [0, 0, DOCUMENT_SIZE as u32, DOCUMENT_SIZE as u32], resized, &mut pixels,
            ).map_err(|_| "选区覆盖图格式无效")?;
            if !valid {
                return Err("选区覆盖图格式无效".into());
            }
            clip(&mut pixels, size, bounds);
            return Ok(pixels);
        }
        let tile = self.render_tile(shape)?;
        if tile.width == size && tile.height == size {
            return Ok(tile.bytes);
        }
        let mut pixels = vec![0; size * size];
        if tile.width != 0 {
            for (y, row) in tile.bytes.chunks_exact(tile.width).enumerate() {
                let start = (tile.top + y) * size + tile.left;
                pixels[start..start + tile.width].copy_from_slice(row);
            }
        }
        Ok(pixels)
    }
}

fn raster_frame(size: usize, [x, y, w, h]: [f64; 4]) -> [usize; 4] {
    let scale = size as f64 / DOCUMENT_SIZE as f64;
    [x, y, x + w, y + h].map(|value| (value * scale - 0.5).ceil().clamp(0.0, size as f64) as usize)
}

fn clip(pixels: &mut [u8], size: usize, [left, top, right, bottom]: [usize; 4]) {
    pixels[..top * size].fill(0);
    pixels[bottom * size..].fill(0);
    for row in pixels[top * size..bottom * size].chunks_exact_mut(size) {
        row[..left].fill(0);
        row[right..].fill(0);
    }
}

impl Request {
    // A resize changes the output dimensions but leaves the editing frame
    // fixed. Convert the user's pixel radius independently on each axis.
    fn refinement_radius(&self, pixels: usize) -> Result<[usize; 2]> {
        let Some(output) = self.output_size else { return Ok([pixels; 2]) };
        if output.contains(&0) {
            return Err(INVALID.into());
        }
        let scale = self.grid.size as f64 / DOCUMENT_SIZE as f64;
        Ok(std::array::from_fn(|i| {
            let radius = pixels as f64 * scale * self.frame[i + 2] / output[i] as f64;
            (radius.round() as usize).clamp(1, self.grid.size)
        }))
    }

    fn reshape(&self) -> Result<Vec<u8>> {
        let spec = self.selection.transform.as_ref().ok_or(INVALID)?;
        if !spec.pivot.iter().copied().all(normalized) || spec.scale.iter().any(|&n| n == 0.0) {
            return Err(INVALID.into());
        }
        let mut pixels: Vec<u8> = vec![0; self.grid.size * self.grid.size];
        let Some(shape) = &self.selection.previous else {
            return Ok(pixels);
        };
        let src = self.grid.render_tile(shape)?;
        let size = self.grid.size as f64;
        let [dx, dy] = spec.offset.map(|axis| axis * size);
        let [cx, cy] = spec.pivot.map(|axis| axis * size);
        let [sx, sy] = spec.scale;
        let angle = spec.angle.to_radians();
        let (s, c) = (angle.sin(), angle.cos());
        let (a, b, d, e) = (c / sx, s / sx, -s / sy, c / sy);
        let inverse = [
            a,
            b,
            cx - a * (cx + dx) - b * (cy + dy),
            d,
            e,
            cy - d * (cx + dx) - e * (cy + dy),
        ];
        if !inverse.iter().all(|n| n.is_finite()) {
            return Err(INVALID.into());
        }
        // The initialized output and structurally bounded tile are disjoint.
        unsafe {
            sampling::arachne_sample_affine_mask_v3(
                src.bytes.as_ptr(),
                src.width as isize,
                &[src.left, src.top, src.width, src.height],
                &[self.grid.size, self.grid.size],
                &inverse,
                self.grid.size,
                self.grid.size,
                pixels.as_mut_ptr().cast(),
            );
        }
        Ok(pixels)
    }

    fn path(&self) -> Result<Vec<u8>> {
        let path = self.selection.path.as_ref().ok_or(INVALID)?;
        if !path.closed || !path.valid() || self.selection.feather > 256 {
            return Err(INVALID.into());
        }
        let anchors: Vec<_> = path
            .anchors
            .iter()
            .map(|anchor| anchor.controls())
            .collect();
        let mut points = Vec::new();
        pen_geometry::flatten(&anchors, true, |point| points.push(point));
        let mut pixels = vec![0; self.grid.size * self.grid.size];
        path_selection::fill_path(&points, self.grid.size, &mut pixels);
        if self.selection.feather == 0 {
            return Ok(pixels);
        }
        let mut soft = vec![0; pixels.len()];
        byte_mask::shifted_blur(
            &pixels,
            &mut soft,
            [self.grid.size, self.grid.size],
            [0, 0],
            f32::from(self.selection.feather),
        );
        Ok(soft)
    }

    fn render(&self) -> Result<Vec<u8>> {
        let selection = &self.selection;
        let previous = || self.grid.mask(selection.previous.as_ref());
        match (selection.source, selection.operation) {
            (Source::Path, Operation::Replace) => self.path(),
            (Source::Refine, Operation::Replace) => previous(),
            (Source::Refine, Operation::Reshape) => self.reshape(),
            (Source::Refine, Operation::QuickMask) => {
                let mut pixels = previous()?;
                let aspect = match self.output_size {
                    Some([0, _] | [_, 0]) => return Err(INVALID.into()),
                    Some([w, h]) => self.frame[3] * w as f64 / (self.frame[2] * h as f64),
                    None => 1.,
                };
                paint_mask(&mut pixels, self.grid.size, selection.strokes.as_deref().ok_or(INVALID)?, aspect)?;
                Ok(pixels)
            }
            (Source::Refine, Operation::LocalEdge) => {
                let edge = selection.edge.as_ref().ok_or(INVALID)?;
                if selection.previous.is_none()
                    || !(1..=2048).contains(&edge.points.len())
                    || !edge.points.iter().flatten().copied().all(normalized)
                    || !(2..=512).contains(&edge.radius)
                    || !(-64..=64).contains(&edge.amount)
                {
                    return Err(INVALID.into());
                }
                let mut pixels = previous()?;
                local_edge::refine(
                    &mut pixels,
                    self.grid.size,
                    &edge.points,
                    edge.radius,
                    edge.amount,
                );
                Ok(pixels)
            }
            (Source::Refine, Operation::Expand | Operation::Contract | Operation::Smooth) => {
                let radius = selection
                    .pixels
                    .filter(|&n| (1..=256).contains(&n))
                    .ok_or(INVALID)?;
                let radius = self.refinement_radius(radius)?;
                let mut pixels = previous()?;
                if matches!(selection.operation, Operation::Smooth) {
                    byte_mask::smooth_selection_axes(&mut pixels, self.grid.size, radius.map(|r| r as f32));
                    return Ok(pixels);
                }
                let mut output = vec![0; pixels.len()];
                let row = |y: usize| &pixels[y * self.grid.size..(y + 1) * self.grid.size];
                if matches!(selection.operation, Operation::Expand) {
                    morphology::morph_axes::<true>(
                        row,
                        &mut output,
                        [self.grid.size, self.grid.size],
                        radius,
                    );
                } else {
                    morphology::morph_axes::<false>(
                        row,
                        &mut output,
                        [self.grid.size, self.grid.size],
                        radius,
                    );
                }
                Ok(output)
            }
            (source, Operation::Add | Operation::Subtract | Operation::Intersect) => {
                let base = previous()?;
                let other = match source {
                    Source::Path => self.path()?,
                    Source::Refine => self
                        .grid
                        .mask(Some(selection.candidate.as_ref().ok_or(INVALID)?))?,
                };
                let mode = match selection.operation {
                    Operation::Add => 0,
                    Operation::Subtract => 1,
                    _ => 2,
                };
                let mut output = vec![0; base.len()];
                selection_masks::combine(&base, &other, mode, &mut output);
                Ok(output)
            }
            (Source::Refine, Operation::Invert) => {
                let mut pixels = previous()?;
                pixels.iter_mut().for_each(|byte| *byte = 255 - *byte);
                Ok(pixels)
            }
            _ => Err(INVALID.into()),
        }
    }
}

#[derive(Serialize)]
struct Outline {
    size: usize,
    path: String,
}

#[derive(Serialize)]
struct Coverage {
    rect: [f64; 4],
    #[serde(rename = "nativeSize", skip_serializing_if = "Option::is_none")]
    native_size: Option<[usize; 2]>,
    #[serde(rename = "nativeOrigin", skip_serializing_if = "Option::is_none")]
    native_origin: Option<[usize; 2]>,
    outline: Outline,
}

fn read_selection(input: impl Read) -> Result<SelectionRaster> {
    let config: Request = serde_json::from_reader(input)?;
    let size = config.grid.size;
    if !(1..=DOCUMENT_SIZE).contains(&size) || config.frame[2] <= 0.0 || config.frame[3] <= 0.0 {
        return Err(INVALID.into());
    }
    let mut pixels = config.render()?;
    clip(&mut pixels, size, raster_frame(size, config.frame));
    Ok(SelectionRaster { size, pixels, native_size: None, native_origin: None })
}

pub fn write_selection_reply(input: impl Read, output: impl Write) -> Result<()> {
    read_selection(input)?.write_reply(output)
}

pub fn prepare_selection_asset(input: impl Read, folder: &Path, output: impl Write) -> Result<()> {
    read_selection(input)?.stage(folder, output)
}

pub(crate) struct SelectionRaster {
    size: usize,
    // Display only. Selection operations continue to address the editing grid.
    native_size: Option<[usize; 2]>,
    native_origin: Option<[usize; 2]>,
    pixels: Vec<u8>,
}

impl SelectionRaster {
    fn coverage(&self) -> Result<Option<Coverage>> {
        let Self { size, pixels, native_size, native_origin } = self;
        let size = *size;
        let [top, bottom, left, right] =
            filters::alpha_bounds_from_rows(pixels.chunks_exact(size), size, size, 1);
        if bottom == 0 {
            return Ok(None);
        }
        let mut path = Vec::new();
        selection_masks::write_outline(pixels, size, top, left, native_size.is_some(), &mut path)?;
        Ok(Some(Coverage {
            native_size: *native_size,
            native_origin: *native_origin,
            rect: [left, top, right, bottom].map(|edge| edge as f64 / size as f64),
            outline: Outline {
                size: selection_masks::PROXY,
                path: String::from_utf8(path)?,
            },
        }))
    }

    fn write_png(&self, mut output: impl Write) -> Result<()> {
        let mut info = png::Info::with_size(self.size as u32, self.size as u32);
        info.color_type = png::ColorType::Grayscale;
        document_png::encode_scanlines(info, &mut output, |writer| writer.write_all(&self.pixels))?;
        Ok(output.flush()?)
    }

    pub(crate) fn write_reply(&self, mut output: impl Write) -> Result<()> {
        let coverage = self.coverage()?;
        let meta = serde_json::to_vec(&coverage)?;
        output.write_all(&(meta.len() as u32).to_be_bytes())?;
        output.write_all(&meta)?;
        if coverage.is_some() {
            self.write_png(&mut output)?;
        }
        Ok(output.flush()?)
    }

    pub(crate) fn stage(&self, folder: &Path, output: impl Write) -> Result<()> {
        #[derive(Serialize)]
        struct Staged {
            #[serde(flatten)]
            coverage: Coverage,
            asset: Asset,
        }
        let result = if let Some(coverage) = self.coverage()? {
            let source = folder.join("selection.png");
            self.write_png(BufWriter::new(fs::File::create(&source)?))?;
            let asset = stage_project_png(&source, folder)?;
            Some(Staged { coverage, asset })
        } else {
            None
        };
        serde_json::to_writer(output, &result)?;
        Ok(())
    }
}

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "camelCase")]
enum RasterSource {
    Wand,
    ColorRange,
    Alpha,
    Mask,
    VisibleAlpha,
}

#[derive(Deserialize)]
struct RasterRequest {
    frame: [f64; 4],
    assets: BTreeMap<String, PathBuf>,
    #[serde(flatten)]
    options: RasterOptions,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct RasterOptions {
    source: RasterSource,
    operation: Operation,
    previous: Option<Shape>,
    point: Option<Point>,
    tolerance: Option<u8>,
    #[serde(default)]
    contiguous: bool,
    mask_id: Option<String>,
    alpha_input: Option<AlphaInput>,
}

#[derive(Deserialize)]
#[serde(untagged)]
pub(crate) enum ComposedSelection {
    Native(NativeStack),
    Raster(RasterOptions),
    Guided(GuidedOptions),
}

#[derive(Deserialize)]
pub(crate) struct GuidedOptions {
    source: Source,
    previous: Shape,
    edge: GuidedEdge,
}

#[derive(Deserialize)]
struct GuidedEdge {
    points: Vec<Point>,
    radius: usize,
    amount: i32,
    foreground: Option<Point>,
    background: Option<Point>,
}

#[derive(Deserialize)]
struct AlphaInput {
    base: Option<Value>,
    ancestors: Vec<Value>,
}

fn raster_reply<'a>(
    request: RasterRequest,
    size: usize,
    row: impl Fn(usize) -> &'a [[u8; 4]],
) -> Result<SelectionRaster> {
    let source = request.options.source;
    let frame = raster_frame(size, request.frame);
    let mut pixels = vec![0; size * size];
    match source {
        RasterSource::Wand | RasterSource::ColorRange => {
            let point = request.options
                .point
                .filter(|p| p.iter().copied().all(normalized))
                .ok_or(INVALID)?;
            let mut seed = point.map(|v| ((v * size as f64) as usize).min(size - 1));
            // Odd high-resolution documents can end between sample centers.
            // Only snap picks that are still inside the continuous frame.
            let [x, y, width, height] = request.frame;
            let [px, py] = point.map(|v| v * DOCUMENT_SIZE as f64);
            let [left, top, right, bottom] = frame;
            if (x..=x + width).contains(&px) && (y..=y + height).contains(&py)
                && left < right && top < bottom
            {
                seed[0] = seed[0].clamp(left, right - 1);
                seed[1] = seed[1].clamp(top, bottom - 1);
            }
            let tolerance = request.options.tolerance.ok_or(INVALID)?;
            let mode = if matches!(source, RasterSource::ColorRange) {
                2
            } else {
                u8::from(request.options.contiguous)
            };
            selection::sample_colors(
                row,
                [size, size],
                seed,
                frame,
                tolerance,
                mode,
                &mut pixels,
            );
        }
        _ => return Err(INVALID.into()),
    }
    finish_raster_reply(request, size, pixels)
}

fn finish_raster_reply(request: RasterRequest, size: usize, mut pixels: Vec<u8>) -> Result<SelectionRaster> {
    let source = request.options.source;
    let frame = raster_frame(size, request.frame);
    let mode = match request.options.operation {
        Operation::Replace => None,
        Operation::Add => Some(0),
        Operation::Subtract if matches!(source, RasterSource::ColorRange) => Some(3),
        Operation::Subtract => Some(1),
        Operation::Intersect => Some(2),
        _ => return Err(INVALID.into()),
    };
    if let Some(mode) = mode {
        let grid = MaskGrid {
            size,
            assets: request.assets,
        };
        let base = grid.mask(request.options.previous.as_ref())?;
        for (pixel, old) in pixels.iter_mut().zip(base) {
            *pixel = selection_masks::combined_coverage(old, *pixel, mode);
        }
    }
    clip(&mut pixels, size, frame);
    Ok(SelectionRaster { size, pixels, native_size: None, native_origin: None })
}

/// Pick and merge a color-based selection from composed RGBA8 rows.
///
/// # Safety
/// The caller supplies size readable rows with the declared signed byte
/// stride, each holding size RGBA8 pixels. Config is a readable byte slice.
/// Both output parameters are writable. Free the result with
/// arachne_free_document_png_v1.
#[no_mangle]
pub unsafe extern "C" fn arachne_color_selection_reply_v1(
    input: *const u8,
    size: usize,
    stride: isize,
    config: *const u8,
    config_len: usize,
    length: &mut usize,
    success: &mut bool,
) -> *mut u8 {
    let render = || -> Result<SelectionRaster> {
        let request = raster_config(size, unsafe { std::slice::from_raw_parts(config, config_len) })?;
        raster_reply(request, size, |y| unsafe {
            std::slice::from_raw_parts(input.offset(y as isize * stride).cast(), size)
        })
    };
    finish_reply(render(), length, success)
}

fn raster_config(size: usize, config: &[u8]) -> Result<RasterRequest> {
    if !(1..=DOCUMENT_SIZE).contains(&size) {
        return Err(INVALID.into());
    }
    let request: RasterRequest = serde_json::from_slice(config)?;
    if !(request.frame[2] > 0.0 && request.frame[3] > 0.0) {
        return Err(INVALID.into());
    }
    Ok(request)
}

#[repr(C)]
pub struct AlphaAncestor {
    opacity: f32,
    visible: bool,
    masked: bool,
}

type RenderSelection = extern "C" fn(bool, *mut crate::drawing_scratch::Pixel) -> bool;
type ReadSelectionMask = extern "C" fn(usize, &mut *const crate::feather_mask::DrawingMask) -> bool;

struct SelectionRows {
    size: usize,
    bounds: [usize; 4],
}

impl SelectionRows {
    fn new(size: usize, frame: [f64; 4]) -> Self {
        Self { size, bounds: raster_frame(size, frame) }
    }

    fn width(&self) -> usize {
        self.bounds[2] - self.bounds[0]
    }

    fn height(&self) -> usize {
        self.bounds[3] - self.bounds[1]
    }

    fn rows(&self) -> impl Iterator<Item = (usize, usize)> + '_ {
        let [left, top, _, bottom] = self.bounds;
        (top..bottom).map(move |y| ((self.size - 1 - y) * self.size + left, y * self.size + left))
    }

    fn occupied(&self, source: &[[f32; 4]]) -> Option<Self> {
        let width = self.width();
        let [x, y, _, _] = self.bounds;
        let rows = self.rows().map(|(start, _)| &source[start..start + width].as_flattened()[3..]);
        let [top, bottom, left, right] =
            filters::alpha_bounds_from_rows(rows, width, self.height(), 4);
        (bottom != 0).then_some(Self { size: self.size, bounds: [x + left, y + top, x + right, y + bottom] })
    }

    fn read_mask(&self, mask: &crate::feather_mask::DrawingMask, mut row: impl FnMut(usize, &[f32])) {
        const BAND: usize = 32;
        let [left, top, _, bottom] = self.bounds;
        let width = self.width();
        let mut samples = vec![0.0; width * self.height().min(BAND)];
        for y in (top..bottom).step_by(BAND) {
            let rows = (bottom - y).min(BAND);
            let band = &mut samples[..rows * width];
            // Sample in bottom-up order, then yield rows in document order.
            let bottom_id = (self.size - y - rows) * self.size + left;
            unsafe {
                if width == self.size {
                    mask.read(|i| (bottom_id + i) as isize, band);
                } else {
                    mask.read(|i| (bottom_id + i / width * self.size + i % width) as isize, band);
                }
            }
            for (offset, values) in band.chunks_exact(width).rev().enumerate() {
                row((y - top + offset) * width, values);
            }
        }
    }
}

type AlphaPlane<'a> = dyn FnMut(&[Pixel]) + 'a;
type LayerMask<'a> = dyn FnMut(Option<&DrawingMask>) + 'a;

fn alpha_reply(
    request: RasterRequest,
    size: usize,
    has_base: bool,
    ancestors: &[AlphaAncestor],
    mut render: impl FnMut(bool, &mut AlphaPlane<'_>) -> Result<()>,
    mut with_mask: impl FnMut(usize, &mut LayerMask<'_>) -> Result<()>,
) -> Result<SelectionRaster> {
    if !matches!(request.options.source, RasterSource::Alpha | RasterSource::VisibleAlpha) {
        return Err(INVALID.into());
    }
    let frame = SelectionRows::new(size, request.frame);
    let width = frame.width();
    let mut pixels = vec![0; size * size];
    if width == 0
        || frame.height() == 0
        || ancestors.iter().any(|group| !group.visible || group.opacity == 0.0)
    {
        return finish_raster_reply(request, size, pixels);
    }

    let mut occupied = None;
    let mut alpha = Vec::new();
    render(false, &mut |source| {
        if !has_base && ancestors.is_empty() {
            for (start, target) in frame.rows() {
                for (out, pixel) in pixels[target..target + width].iter_mut().zip(&source[start..start + width]) {
                    *out = crate::color_pixels::unit_byte(pixel[3]);
                }
            }
        } else if let Some(frame) = frame.occupied(source) {
            let width = frame.width();
            alpha.reserve_exact(width * frame.height());
            for (start, _) in frame.rows() {
                alpha.extend(source[start..start + width].iter().map(|pixel| pixel[3]));
            }
            occupied = Some(frame);
        }
    })?;
    if let Some(frame) = occupied {
        let width = frame.width();
        if has_base {
            render(true, &mut |source| {
                for ((start, _), row) in frame.rows().zip(alpha.chunks_exact_mut(width)) {
                    for (coverage, pixel) in row.iter_mut().zip(&source[start..start + width]) {
                        *coverage *= pixel[3];
                    }
                }
            })?;
        }
        for (index, group) in ancestors.iter().enumerate() {
            let mut apply = |mask: Option<&DrawingMask>| {
                if let Some(mask) = mask {
                    frame.read_mask(mask, |row, samples| {
                        for (target, &coverage) in alpha[row..row + width].iter_mut().zip(samples) {
                            *target = (*target * group.opacity) * coverage;
                        }
                    });
                } else {
                    for value in &mut alpha {
                        *value *= group.opacity;
                    }
                }
            };
            if group.masked {
                with_mask(index, &mut apply)?;
            } else {
                apply(None);
            }
        }
        for ((_, start), row) in frame.rows().zip(alpha.chunks_exact(width)) {
            for (out, &value) in pixels[start..start + width].iter_mut().zip(row) {
                *out = crate::color_pixels::unit_byte(value);
            }
        }
    }
    finish_raster_reply(request, size, pixels)
}

/// Extract editable layer coverage while retaining unquantized clipping and
/// ancestor opacity until the final byte conversion.
///
/// # Safety
/// Config and ancestors have the given readable lengths. Each synchronous
/// render callback writes only the supplied size squared pixels and does not
/// retain their pointer. An ancestor mask is valid for this grid until the
/// next mask callback or return. Output slots are writable and disjoint.
/// Free the result with arachne_free_document_png_v1.
#[no_mangle]
pub unsafe extern "C" fn arachne_layer_alpha_selection_v1(
    size: usize, config: *const u8, config_len: usize, has_base: bool,
    ancestors: *const AlphaAncestor, ancestor_count: usize, render: RenderSelection,
    read_mask: ReadSelectionMask, length: &mut usize, success: &mut bool,
) -> *mut u8 {
    let result = || {
        let request = raster_config(size, unsafe { std::slice::from_raw_parts(config, config_len) })?;
        let ancestors = unsafe { std::slice::from_raw_parts(ancestors, ancestor_count) };
        alpha_reply(request, size, has_base, ancestors,
            |base, sample| {
                let mut canvas = DrawingScratch::anonymous(size * size)?;
                let pixels = canvas.pixels();
                if !render(base, pixels.as_mut_ptr()) {
                    return Err("无法合成图层选区".into());
                }
                sample(pixels);
                Ok(())
            },
            |index, sample| {
                let mut mask = std::ptr::null();
                if !read_mask(index, &mut mask) {
                    return Err("无法读取图层组选区蒙版".into());
                }
                sample(unsafe { mask.as_ref() });
                Ok(())
            })
    };
    finish_reply(result(), length, success)
}

/// Quantize a layer mask directly, without materializing RGBA pixels.
///
/// # Safety
/// The optional mask is live for the provided raster. Config has the given
/// length, output parameters are independent, and the result is released
/// with arachne_free_document_png_v1.
#[no_mangle]
pub unsafe extern "C" fn arachne_layer_mask_selection_v1(
    size: usize, config: *const u8, config_len: usize, present: bool,
    mask: Option<&crate::feather_mask::DrawingMask>, length: &mut usize, success: &mut bool,
) -> *mut u8 {
    let result = || {
        let request = raster_config(size, unsafe { std::slice::from_raw_parts(config, config_len) })?;
        if !matches!(request.options.source, RasterSource::Mask) {
            return Err(INVALID.into());
        }
        mask_reply(request, size, present, mask)
    };
    finish_reply(result(), length, success)
}

fn mask_reply(
    request: RasterRequest, size: usize, present: bool, mask: Option<&DrawingMask>,
) -> Result<SelectionRaster> {
    let frame = SelectionRows::new(size, request.frame);
    let mut pixels = vec![0; size * size];
    let [left, top, right, bottom] = frame.bounds;
    if present && left < right && top < bottom {
        if let Some(mask) = mask {
            let width = frame.width();
            frame.read_mask(mask, |offset, values| {
                let start = (top + offset / width) * size + left;
                for (dst, &coverage) in pixels[start..start + width].iter_mut().zip(values) {
                    *dst = crate::color_pixels::unit_byte(coverage);
                }
            });
        } else {
            for (_, start) in frame.rows() {
                pixels[start..start + frame.width()].fill(255);
            }
        }
    }
    finish_raster_reply(request, size, pixels)
}

// A stroke can fall between every editing-grid sample even when other
// marks are clearly visible. Decode the source once on the export grid,
// reducing two rows at a time into the ordinary selection buffer. Row
// order may be reversed by a Y flip. Native mask creation uses the source.
fn native_coverage(
    size: usize, frame: [f64; 4],
    collect: impl FnOnce(SelectionRows, &mut dyn FnMut(usize, usize, f32)) -> Result<bool>,
) -> Result<Option<SelectionRaster>> {
    let mut pixels = vec![0; size * size];
    let bounds = raster_frame(size, frame);
    let (mut left, mut top, mut right, mut bottom) = (size * 2, size * 2, 0, 0);
    let mut row = vec![0f32; size];
    let mut current = None;
    let mut flush = |y: usize, row: &mut [f32]| {
        for (dst, sum) in pixels[y * size..][..size].iter_mut().zip(row) {
            *dst = crate::color_pixels::unit_byte(*sum * 0.25);
            *sum = 0.;
        }
    };
    let sampled = collect(SelectionRows::new(size * 2, frame), &mut |x, y, value| {
        // Match the first nonzero value after native 16-bit mask quantization.
        if f64::from(value) * 65535. >= 0.5 {
            left = left.min(x);
            top = top.min(y);
            right = right.max(x + 1);
            bottom = bottom.max(y + 1);
        }
        let (x, y) = (x / 2, y / 2);
        if x < bounds[0] || y < bounds[1] || x >= bounds[2] || y >= bounds[3] {
            return;
        }
        if current != Some(y) {
            if let Some(prev) = current.replace(y) {
                flush(prev, &mut row);
            }
        }
        row[x] += value;
    })?;
    if !sampled {
        return Ok(None);
    }
    if let Some(last) = current {
        flush(last, &mut row);
    }
    let native_size = (bottom != 0).then(|| [right - left, bottom - top]);
    let native_origin=native_size.map(|_| [left, top]);
    Ok(Some(SelectionRaster { size, pixels, native_size, native_origin }))
}

fn render_raster_selection(
    drawing: &DocumentInput, mut options: RasterOptions, size: usize,
) -> Result<SelectionRaster> {
    let id = &drawing.image_document_id;
    let documents = &drawing.embedded_documents;
    let document = documents.get(id).ok_or(INVALID)?;
    let (dimensions, frame) = drawing_canvas(document)?;
    let fine = size == DOCUMENT_SIZE && dimensions.iter().any(|&n| n > size)
        && matches!(options.operation, Operation::Replace);
    let alpha = options.alpha_input.take();
    let mask_id = options.mask_id.take();
    let request = RasterRequest {
        frame,
        assets: drawing.assets.iter().map(|(key, path)| (key.clone(), path.clone())).collect(),
        options,
    };
    match request.options.source {
        RasterSource::Wand | RasterSource::ColorRange => {
            let rgba = render_document(id, documents, &drawing.assets, OutputFrame::Grid(size),
                |pixels, side, frame, working| Ok(pack_frame(pixels, side, frame, working)))?;
            raster_reply(request, size, |row| &rgba[row * size..][..size])
        }
        RasterSource::Mask => {
            let layers = document["layers"].as_array().ok_or(INVALID)?;
            let layer = layers.iter().find(|layer| layer["id"].as_str() == mask_id.as_deref());
            if let Some(layer) = layer {
                if let Some(pixels) = uv_mask::proxy(document, size)? {
                    let raster = finish_raster_reply(request, size, pixels)?;
                    if fine && raster.pixels.iter().all(|&value| value == 0) {
                        if let Some(found) = uv_mask::recover(document, size, frame, dimensions)? {
                            return Ok(found);
                        }
                    }
                    return Ok(raster);
                }
                if fine && layer["maskRaster"].is_object() && layer["maskGradient"].is_null()
                    && layer["maskFeather"].as_f64().unwrap_or(0.) == 0.
                    && layer["maskDensity"].as_f64().unwrap_or(1.) == 1.
                    && layer["maskStrokes"].as_array().is_none_or(Vec::is_empty)
                    && layer["maskWarpSteps"].as_array().is_none_or(Vec::is_empty)
                {
                    let sampled = native_coverage(size, frame, |grid, put| {
                        let width = grid.width();
                        let [left, top, _, _] = grid.bounds;
                        if width == 0 || grid.height() == 0 {
                            return Ok(true);
                        }
                        if saved_mask::stream(layer, drawing, &grid, put)? {
                            return Ok(true);
                        }
                        with_layer_mask(layer, &drawing.assets, grid.size, |mask| {
                            let Some(mask) = mask else { return Ok(false) };
                            grid.read_mask(mask, |offset, values| {
                                let y = top + offset / width;
                                for (x, &value) in values.iter().enumerate() {
                                    put(left + x, y, value);
                                }
                            });
                            Ok(true)
                        })
                    })?;
                    if let Some(raster) = sampled {
                        return Ok(raster);
                    }
                }
                with_layer_mask(layer, &drawing.assets, size, |mask| mask_reply(request, size, true, mask))
            } else {
                mask_reply(request, size, false, None)
            }
        }
        RasterSource::Alpha | RasterSource::VisibleAlpha => {
            let AlphaInput { base, ancestors } = alpha.unwrap_or(AlphaInput { base: None, ancestors: Vec::new() });
            if base.is_none() && ancestors.is_empty() {
                use crate::document_raster::single_image_alpha;
                if fine && matches!(request.options.source, RasterSource::Alpha) {
                    if let Some(raster) = native_coverage(size, frame, |grid, put| {
                        single_image_alpha(document, &drawing.assets, grid.size, grid.bounds, put)
                    })? {
                        return Ok(raster);
                    }
                } else {
                    let mut pixels = vec![0; size * size];
                    if single_image_alpha(document, &drawing.assets, size, raster_frame(size, frame),
                        |x, y, alpha| pixels[y * size + x] = crate::color_pixels::unit_byte(alpha),
                    )? {
                        return finish_raster_reply(request, size, pixels);
                    }
                }
            }
            let groups: Vec<_> = ancestors.iter().map(|layer| AlphaAncestor {
                opacity: layer["opacity"].as_f64().unwrap_or(1.0) as f32,
                visible: layer["visible"].as_bool().unwrap_or(true),
                masked: layer["maskEnabled"].as_bool().unwrap_or(false),
            }).collect();
            alpha_reply(request, size, base.is_some(), &groups,
                |is_base, sample| {
                    let replacement;
                    let docs = if is_base {
                        let mut base_docs = documents.clone();
                        base_docs.insert(id.clone(), serde_json::json!({
                            "colorSpace": document["colorSpace"],
                            "layers": base.as_ref().ok_or(INVALID)?,
                        }));
                        replacement = base_docs;
                        &replacement
                    } else {
                        documents
                    };
                    render_document(id, docs, &drawing.assets, OutputFrame::Grid(size), |pixels, _, _, _| {
                        sample(pixels);
                        Ok(())
                    })
                },
                |index, sample| {
                    with_layer_mask(&ancestors[index], &drawing.assets, size, |mask| {
                        sample(mask);
                        Ok(())
                    })
                })
        }
    }
}

pub(crate) fn render_composed_selection(
    drawing: &DocumentInput, selection: ComposedSelection, size: usize,
) -> Result<SelectionRaster> {
    match selection {
        ComposedSelection::Native(stack) => stack.preview(drawing, size),
        ComposedSelection::Raster(options) => render_raster_selection(drawing, options, size),
        ComposedSelection::Guided(options) => render_guided_selection(drawing, options, size),
    }
}

fn finish_reply(result: Result<SelectionRaster>, length: &mut usize, success: &mut bool) -> *mut u8 {
    let result = result.and_then(|selection| {
        let mut reply = Vec::new();
        selection.write_reply(&mut reply)?;
        Ok(reply)
    });
    *success = result.is_ok();
    let reply = result.unwrap_or_else(|error| error.to_string().into_bytes());
    *length = reply.len();
    Box::into_raw(reply.into_boxed_slice()).cast::<u8>()
}

#[derive(Deserialize)]
struct GuidedRequest {
    frame: [f64; 4],
    assets: BTreeMap<String, PathBuf>,
    previous: Shape,
}

fn guided_reply<'a>(
    request: GuidedRequest, size: usize, window: [usize; 4],
    points: &[Point], radius: usize, amount: i32, anchors: [[u8; 4]; 2], anchored: u8,
    row: impl Fn(usize) -> &'a [[u8; 4]],
) -> Result<SelectionRaster> {
    let grid = MaskGrid { size, assets: request.assets };
    let mut coverage = grid.mask(Some(&request.previous))?;
    if !edge::refine_guided(row, &mut coverage, window, size, points, radius, amount, anchors, anchored) {
        return Err("请在原图取样前景和背景，再拖动需要细化的边缘".into());
    }
    clip(&mut coverage, size, raster_frame(size, request.frame));
    Ok(SelectionRaster { size, pixels: coverage, native_size: None, native_origin: None })
}

fn render_guided_selection(
    drawing: &DocumentInput, options: GuidedOptions, size: usize,
) -> Result<SelectionRaster> {
    let GuidedEdge { points, radius, amount, foreground, background } = options.edge;
    if !matches!(options.source, Source::Refine) || size != DOCUMENT_SIZE
        || !(1..=2048).contains(&points.len()) || !(2..=512).contains(&radius)
        || !(-64..=64).contains(&amount) || !points.iter().flatten().copied().all(normalized)
        || ![foreground, background].into_iter().flatten().flatten().all(normalized)
    {
        return Err("局部修边参数无效".into());
    }
    let window = local_edge::window(&points, size, radius, amount);
    let [left, top, right, bottom] = window;
    let width = right - left;
    let taps = [foreground, background].map(|point| point.map(|p| {
        p.map(|axis| ((axis * size as f64) as usize).min(size - 1))
    }));
    let anchored = u8::from(foreground.is_some()) | (u8::from(background.is_some()) << 1);
    let id = &drawing.image_document_id;
    let document = drawing.embedded_documents.get(id).ok_or(INVALID)?;
    let request = GuidedRequest {
        frame: drawing_canvas(document)?.1,
        assets: drawing.assets.iter().map(|(key, path)| (key.clone(), path.clone())).collect(),
        previous: options.previous,
    };
    let (docs, assets) = (&drawing.embedded_documents, &drawing.assets);
    let output = OutputFrame::GridRegion([left, top, width, bottom - top]);
    let (tile, mut anchors) = render_document(id, docs, assets, output, |pixels, side, frame, space| {
        let [grid_left, grid_top] = [left - frame.origin[0], top - frame.origin[1]];
        let color = ColorEncoding::working(space);
        let anchors = taps.map(|point| {
            let [x, y] = point?;
            let x = x.checked_sub(grid_left)?;
            let y = y.checked_sub(grid_top)?;
            if x >= side || y >= side {
                return None;
            }
            let index = (side - 1 - y) * side + x;
            let mut encoded = [[0; 4]];
            color.write(&pixels[index..index + 1], &mut encoded, |out, pixel| *out = pixel);
            Some(encoded[0])
        });
        Ok((pack_frame(pixels, side, frame, space), anchors))
    })?;
    for (anchor, point) in anchors.iter_mut().zip(taps) {
        if let Some([x, y]) = point.filter(|_| anchor.is_none()) {
            let output = OutputFrame::GridRegion([x, y, 1, 1]);
            *anchor = Some(render_document(id, docs, assets, output, |pixels, side, frame, space| {
                Ok(pack_frame(pixels, side, frame, space)[0])
            })?);
        }
    }
    guided_reply(request, size, window, &points, radius, amount, anchors.map(Option::unwrap_or_default),
        anchored, |y| &tile[y * width..][..width])
}

/// Rebuild, refine and encode a selection using a bounded source image.
/// # Safety
/// Window is the crop from arachne_guided_edge_window_v1 for these points,
/// canvas size, radius and amount. RGBA contains the crop's readable rows
/// at the signed pixel stride. Points and config have the given readable
/// lengths. Anchors contains two RGBA samples. Output slots are independent.
/// Release the result with arachne_free_document_png_v1.
#[no_mangle]
pub unsafe extern "C" fn arachne_guided_selection_v1(
    rgba: *const [u8; 4], stride: isize, window: &[usize; 4], size: usize,
    points: *const Point, point_count: usize, radius: usize, amount: i32,
    anchors: &[[u8; 4]; 2], anchored: u8, config: *const u8, config_len: usize,
    length: &mut usize, success: &mut bool,
) -> *mut u8 {
    let render = || -> Result<SelectionRaster> {
        let request: GuidedRequest = serde_json::from_slice(unsafe { std::slice::from_raw_parts(config, config_len) })?;
        if !(1..=DOCUMENT_SIZE).contains(&size) || request.frame[2] <= 0.0 || request.frame[3] <= 0.0 {
            return Err(INVALID.into());
        }
        let width = window[2] - window[0];
        let image_row = |y| unsafe { std::slice::from_raw_parts(rgba.offset(y as isize * stride), width) };
        let points = unsafe { std::slice::from_raw_parts(points, point_count) };
        guided_reply(request, size, *window, points, radius, amount, *anchors, anchored, image_row)
    };
    finish_reply(render(), length, success)
}

#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
enum PreviewView {
    Mask,
    Coverage,
}

#[derive(Deserialize)]
pub(crate) struct PreviewRequest {
    view: PreviewView,
    frame: [f64; 4],
    width: usize,
    height: usize,
    assets: BTreeMap<String, PathBuf>,
    selection: Option<Shape>,
}

#[derive(Deserialize)]
pub(crate) struct EdgeViewOptions {
    view: edge::View,
    selection: Option<Shape>,
}

pub(crate) fn render_edge_view(drawing: &DocumentInput, size: usize, options: EdgeViewOptions) -> Result<Vec<u8>> {
    let id = &drawing.image_document_id;
    let document = drawing.embedded_documents.get(id).ok_or(INVALID)?;
    let (dimensions, frame) = drawing_canvas(document)?;
    let preview = bicubic_resize::PreviewFrame::new(size, dimensions, frame, size).ok_or(INVALID)?;
    let EdgeViewOptions { view, selection } = options;
    let mask = match (view, selection) {
        (edge::View::Original, _) | (_, None) => None,
        (_, Some(shape)) => {
            let grid = MaskGrid {
                size,
                assets: drawing.assets.iter().map(|(key, path)| (key.clone(), path.clone())).collect(),
            };
            Some(grid.render_tile(&shape)?)
        }
    };
    let mask_row = |y| {
        mask.as_ref().map(|tile| {
            let bytes = if (tile.top..tile.top + tile.height).contains(&y) {
                &tile.bytes[(y - tile.top) * tile.width..][..tile.width]
            } else {
                &[]
            };
            (tile.left, bytes)
        })
    };
    let (mut rgba, mut space) = render_document(id, &drawing.embedded_documents, &drawing.assets,
        OutputFrame::Grid(size), |pixels, side, frame, space| {
            Ok((pack_frame(pixels, side, frame, space), space.to_owned()))
        })?;
    if matches!(view, edge::View::Overlay) && crate::transfer::gray_space(&space) {
        use crate::{icc::profile_bytes, icc_pixels::convert_rgba_in_place};
        convert_rgba_in_place(&mut rgba, profile_bytes(&space)?, profile_bytes("srgb")?)?;
        space = "srgb".into();
    }
    let (tag, profile) = document_png::working_png_tags(&space);
    Ok(edge::encode_preview(|y| &rgba[y * size..][..size], mask_row, preview, view,
        crate::transfer::gray_space(&space), tag, profile)?)
}

/// Encode an inspection preview that only uses selection coverage.
pub fn write_selection_preview(input: impl Read, mut output: impl Write) -> Result<()> {
    let request: PreviewRequest = serde_json::from_reader(input)?;
    render_selection_preview(request, &mut output)
}

pub(crate) fn render_selection_preview(request: PreviewRequest, mut output: impl Write) -> Result<()> {
    const LIMIT: usize = 1024;
    let coverage = matches!(request.view, PreviewView::Coverage);
    // Coverage uses the authored 4K grid. The mask preview uses the reduced grid.
    let size = if coverage { DOCUMENT_SIZE } else { LIMIT };
    // The frame is on the 4K editing grid, but the document can be 8K.
    // PreviewFrame still bounds the returned PNG to LIMIT on both axes.
    if !(1..=8192).contains(&request.width) || !(1..=8192).contains(&request.height) {
        return Err(INVALID.into());
    }
    let preview = bicubic_resize::PreviewFrame::new(size, [request.width, request.height], request.frame, LIMIT)
        .ok_or(INVALID)?;
    let bicubic_resize::PreviewFrame { origin, shape, target, region, resize } = preview;
    let grid = MaskGrid {
        size,
        assets: request.assets,
    };
    let pixels = if request.selection.is_none() && !coverage {
        vec![255; size * size]
    } else {
        grid.mask(request.selection.as_ref())?
    };

    let row_at = |row| {
        let offset = (origin[1] + row) * size + origin[0];
        &pixels[offset..offset + shape[0]]
    };
    let mut info = png::Info::with_size(target[0] as u32, target[1] as u32);
    info.color_type = if coverage {
        png::ColorType::Rgba
    } else {
        png::ColorType::Grayscale
    };
    let scaled = resize.then(|| bicubic_resize::bicubic_gray(shape, target, region, &row_at));
    document_png::encode_scanlines(info, &mut output, |writer| {
        let mut tinted = if coverage {
            vec![0; target[0] * 4]
        } else {
            Vec::new()
        };
        for y in 0..target[1] {
            let row = if let Some(scaled) = &scaled {
                &scaled[y * target[0]..(y + 1) * target[0]]
            } else {
                row_at(y)
            };
            if coverage {
                for (pixel, &mask) in tinted.chunks_exact_mut(4).zip(row) {
                    pixel.copy_from_slice(&edge::coverage_tint(mask));
                }
                writer.write_all(&tinted)?;
            } else {
                writer.write_all(row)?;
            }
        }
        Ok(())
    })?;
    Ok(output.flush()?)
}

#[cfg(test)]
mod refinement_tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn native_coverage_respects_rows_cut_edges_and_empty_sources() -> Result<()> {
        let frame = [768., 768., 2304., 2304.];
        for reversed in [false, true] {
            let native = native_coverage(4, frame, |grid, put| {
                assert_eq!(grid.bounds, [1, 1, 6, 6]);
                for i in 1..6 {
                    let y = if reversed { 6 - i } else { i };
                    put(1, y, 1.); // Outside 4K centres but visible at native depth.
                    put(2, y, 0.5);
                    if y == 4 {
                        put(5, y, 1.);
                    }
                }
                Ok(true)
            })?.unwrap();
            assert_eq!(native.native_size, Some([5,5]));
            assert_eq!(native.pixels, [0,0,0,0, 0,64,0,0, 0,64,64,0, 0,0,0,0]);
        }
        assert!(native_coverage(4, frame, |_, _| Ok(false))?.is_none());
        let empty = native_coverage(4, frame, |_, _| Ok(true))?.unwrap();
        assert_eq!(empty.native_size, None);
        assert_eq!(empty.pixels, [0; 16]);
        Ok(())
    }

    #[test]
    fn color_picks_inside_fractional_edges_use_the_last_visible_sample() {
        let mut rows = [[[0; 4]; 8]; 8];
        for row in &mut rows[2..5] {
            row[2..5].fill([240, 100, 20, 255]);
        }
        // The visible frame spans [1.75, 5.5] in the 8x8 sampling grid.
        for source in ["wand", "colorRange"] {
            for (pos, count) in [(1.8, 9), (5.25, 9), (5.5, 9), (5.75, 0)] {
                let request = serde_json::from_value(json!({
                    "frame":[896,896,1920,1920],"assets":{},
                    "source":source,"operation":"replace","point":[pos/8.0,pos/8.0],
                    "tolerance":0,"contiguous":true
                })).unwrap();
                let mask = raster_reply(request, 8, |y| &rows[y]).unwrap();
                assert_eq!(mask.pixels.iter().filter(|&&v| v == 255).count(), count, "{source} at {pos}");
            }
        }
    }

    #[test]
    fn mask_and_coverage_previews_fit_large_documents_to_the_preview_limit() {
        for (view, width, height, stride) in [
            ("coverage", 8192, 4096, 4),
            ("mask", 4096, 8192, 1),
        ] {
            let request = json!({
                "view":view,"width":width,"height":height,"frame":[0,0,4096,4096],
                "assets":{},"selection":{"rect":[0.25,0.25,0.75,0.75]}
            });
            let mut bytes = Vec::new();
            write_selection_preview(request.to_string().as_bytes(), &mut bytes).unwrap();
            let mut reader = png::Decoder::new(std::io::Cursor::new(bytes)).read_info().unwrap();
            let mut pixels = vec![0; reader.output_buffer_size().unwrap()];
            let info = reader.next_frame(&mut pixels).unwrap();
            assert_eq!([info.width, info.height], [width / 8, height / 8]);
            let center = (info.height / 2 * info.width + info.width / 2) as usize;
            assert_eq!(pixels[stride - 1], 0);
            let selected = if view == "mask" { 255 } else { edge::coverage_tint(255)[3] };
            assert_eq!(pixels[center * stride + stride - 1], selected);
        }
    }

    #[test]
    fn quick_mask_keeps_a_round_tip_after_nonuniform_image_resize() {
        for [width, height] in [[512,256], [256,512], [256,256]] {
            let config = json!({
                "size":256,"frame":[0,0,4096,4096],"assets":{},"outputSize":[width,height],
                "selection":{"source":"refine","operation":"quickMask","strokes":[
                    {"points":[[0.5,0.5]],"radius":32,"opacity":255,"protect":false}
                ]}
            });
            let mask = read_selection(config.to_string().as_bytes()).unwrap();
            let selected = |i: usize| mask.pixels[i] >= 128;
            let horizontal = (0..256).filter(|x| selected(128 * 256 + x)).count() * width / 256;
            let vertical = (0..256).filter(|y| selected(y * 256 + 128)).count() * height / 256;
            assert!(horizontal.abs_diff(vertical) <= 2, "{width}x{height}: {horizontal}x{vertical}");
            assert!(horizontal > 45);
        }
    }

    fn refine(operation: &str, dimensions: Value) -> SelectionRaster {
        let config = json!({
            "size":64,"frame":[0,0,4096,4096],"assets":{},"outputSize":dimensions,
            "selection":{"source":"refine","operation":operation,"pixels":2,
                         "previous":{"rect":[0.25,0.25,0.75,0.75]}}
        });
        read_selection(config.to_string().as_bytes()).unwrap()
    }

    #[test]
    fn expand_and_contract_use_output_pixels_on_each_axis() {
        for (operation, bounds) in [
            ("expand", [8,12,56,52]),
            ("contract", [24,20,40,44]),
        ] {
            let mask = refine(operation, json!([16,32]));
            assert_eq!(mask.coverage().unwrap().unwrap().rect, bounds.map(|v| v as f64 / 64.));
        }
        for operation in ["expand", "contract", "smooth"] {
            assert_eq!(refine(operation, json!([64,64])).pixels, refine(operation, Value::Null).pixels);
        }
    }

    #[test]
    fn smoothing_follows_the_resized_document_axes() {
        let mask = refine("smooth", json!([16,32]));
        let transposed = refine("smooth", json!([32,16]));
        let sample = |x: usize, y: usize| mask.pixels[y * 64 + x];
        assert!(sample(14,32) > sample(32,14));
        assert_eq!(sample(14,32), transposed.pixels[14*64+32]);
    }
}
