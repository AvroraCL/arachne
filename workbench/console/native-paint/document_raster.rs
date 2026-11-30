//! Rasterize authored drawing layers on their original editing grid.

use crate::bicubic_resize::PreviewFrame;
use crate::composite::{draw_source, drawing_blend_mode, TileBlend, ToneGates, NORMAL};
use crate::document_dimensions::{default_frame, exact_window, texture_sample, EDITING_SIDE};
use crate::document_png::document_raster_plane;
use crate::document_stack::{paint_native, Action, Layer};
use crate::drawing_scratch::{DrawingScratch, Pixel};
use crate::framed_document::pack_frame;
use crate::image_gradient::{gradient_bounds, gradient_pixels, Clip, Gradient};
use crate::sampling::{arachne_plan_image_placement_v1, arachne_sample_affine_v3};
use crate::shapes::{Shape, ShapeStyle};
use crate::transfer::WorkingTransfer;
use crate::uv_selection::uv_pixel_bounds;
use indexmap::IndexMap;
use serde::Deserialize;
use serde_json::Value;
use std::path::PathBuf;

type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;

fn supported(layer: &Value) -> bool {
    let absent = |key: &str| layer[key].is_null();
    if layer["maskEnabled"] == true
        || !absent("warp")
        || !absent("embedded")
        || layer["styles"]
            .as_object()
            .is_some_and(|styles| styles.values().any(|style| style["enabled"] == true))
    {
        return false;
    }
    match layer["kind"].as_str() {
        Some("pixel") => layer["strokes"].as_array().is_none_or(Vec::is_empty),
        Some("group" | "image" | "shape") => true,
        Some("gradient") => ["polygon", "regions", "coverage", "feather"]
            .iter()
            .all(|key| layer["gradient"][key].is_null()),
        _ => false,
    }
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
    document: &Value,
    assets: &IndexMap<String, PathBuf>,
    limit: usize,
) -> Result<Option<Raster>> {
    let authored = document["layers"]
        .as_array()
        .ok_or("图像文档缺少图层列表")?;
    if !authored.iter().all(supported) {
        return Ok(None);
    }
    let document = Document::deserialize(document)?;
    let dimensions = [
        document.width.unwrap_or(EDITING_SIDE),
        document.height.unwrap_or(EDITING_SIDE),
    ];
    let frame = document
        .frame
        .unwrap_or_else(|| default_frame(dimensions[0] as f64, dimensions[1] as f64));
    let (size, resolution) = texture_sample(dimensions, frame, limit);
    let window = (resolution == EDITING_SIDE
        && authored
            .iter()
            .all(|layer| layer["gradientTransform"].is_null()))
    .then(|| exact_window(frame, resolution))
    .flatten();
    let [left, top, side] = window.unwrap_or([0, 0, resolution]);
    let grid = [side, resolution, left, resolution - top - side];
    let output = PreviewFrame::for_document(
        [side; 2],
        dimensions,
        frame,
        limit,
        Some(size),
        window.map(|_| [left, top]),
    )
    .ok_or("图像文档输出范围无效")?;
    let layers = authored
        .iter()
        .map(|entry| {
            let mut layer = Layer::deserialize(entry)?;
            let blend = entry["blend"].as_str().unwrap_or("normal");
            layer.mode = drawing_blend_mode(blend)?;
            layer.passthrough = blend == "passThrough";
            layer.styles = None;
            Ok(layer)
        })
        .collect::<Result<Vec<_>>>()?;
    let transfer = WorkingTransfer::new(document.color_space);
    let canvas = Canvas {
        grid,
        window,
        space: document.color_space,
        transfer,
        assets,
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
    )?;
    Ok(Some(Raster {
        size,
        pixels: pack_frame(pixels, side, &output, document.color_space),
    }))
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
    alpha: [f32; 2],
    clip: Option<[f64; 4]>,
}

struct Canvas<'a> {
    grid: [usize; 4],
    window: Option<[usize; 3]>,
    space: &'a str,
    transfer: WorkingTransfer,
    assets: &'a IndexMap<String, PathBuf>,
}

impl Canvas<'_> {
    fn color(&self, hex: &str) -> Result<[f32; 3]> {
        let value = hex
            .strip_prefix('#')
            .filter(|value| value.len() == 6 && value.is_ascii())
            .ok_or("绘制颜色无效")?;
        let read = |start| {
            u8::from_str_radix(&value[start..start + 2], 16).map(|byte| f32::from(byte) / 255.0)
        };
        Ok(self.transfer.decode([read(0)?, read(2)?, read(4)?]))
    }

    fn asset(&self, id: &Value) -> Result<&PathBuf> {
        id.as_str()
            .and_then(|id| self.assets.get(id))
            .ok_or_else(|| "绘制图层缺少素材".into())
    }

    fn draw(
        &self,
        raw: &Value,
        layer: &Layer<'_>,
        action: Action,
        target: &mut [Pixel],
    ) -> Result<()> {
        let base = matches!(action, Action::ClipStack);
        let options = TileBlend::drawing(
            if base { 1.0 } else { layer.opacity as f32 },
            if base { NORMAL } else { layer.mode },
            matches!(action, Action::Clipped),
        );
        let mut gates = (!base)
            .then(|| layer.blend_if.as_ref())
            .flatten()
            .map(|tone| ToneGates::new(tone, self.transfer));
        let side = self.grid[0];
        match raw["kind"].as_str() {
            Some("pixel") => {
                if !raw["raster"].is_null() {
                    let (_, pixels) = document_raster_plane(
                        self.asset(&raw["raster"])?,
                        self.space,
                        false,
                        Some((side, self.window)),
                    )?;
                    draw_source(
                        target,
                        pixels.iter().copied().enumerate(),
                        &options,
                        None,
                        false,
                        gates.as_mut(),
                    );
                }
            }
            Some("image") => {
                let (size, pixels) = document_raster_plane(
                    self.asset(&raw["asset"])?,
                    self.space,
                    !raw["text"].is_null(),
                    None,
                )?;
                let placement = Placement::deserialize(raw)?.values();
                self.image(target, size, &pixels, placement, &options, gates.as_mut());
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
                let (shape, bounds) =
                    Shape::prepare(self.grid, Placement::deserialize(raw)?.values(), &style);
                draw_source(
                    target,
                    shape.pixels(bounds),
                    &options,
                    None,
                    false,
                    gates.as_mut(),
                );
            }
            Some("gradient") => {
                let spec = GradientInput::deserialize(&raw["gradient"])?;
                let [x, y] = spec.start;
                let [end_x, end_y] = spec.end;
                let gradient = Gradient::new([x, y, end_x, end_y], spec.kind == "radial");
                let stop = |i: usize| -> Result<Pixel> {
                    let [r, g, b] = self.color(spec.colors[i])?;
                    Ok([r, g, b, spec.alpha[i]])
                };
                let stops = [stop(0)?, stop(1)?];
                let transform = Option::<[f64; 6]>::deserialize(&raw["gradientTransform"])?;
                let clip = spec.clip.map(|rect| uv_pixel_bounds(self.grid, rect));
                let bounds = gradient_bounds(side, clip, transform);
                let samples = gradient_pixels(
                    self.grid,
                    bounds,
                    &gradient,
                    stops,
                    transform,
                    clip.map(Clip::rect),
                );
                draw_source(target, samples, &options, None, false, gates.as_mut());
            }
            _ => return Err("绘制图层无法在原生烘焙中栅格化".into()),
        }
        Ok(())
    }

    fn image(
        &self,
        target: &mut [Pixel],
        size: [usize; 2],
        pixels: &[Pixel],
        placement: [f64; 6],
        options: &TileBlend,
        mut gates: Option<&mut ToneGates>,
    ) {
        let [side, raster, left, bottom] = self.grid;
        let top = raster - bottom - side;
        if size == [raster; 2] && placement == [0.5, 0.5, 1.0, 0.0, 1.0, 1.0] {
            let rows = (top..top + side).rev().flat_map(|y| {
                let start = y * raster + left;
                pixels[start..start + side].iter().copied()
            });
            draw_source(target, rows.enumerate(), options, None, false, gates);
            return;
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
            draw_source(target, samples, options, None, false, gates.as_deref_mut());
        }
    }
}
