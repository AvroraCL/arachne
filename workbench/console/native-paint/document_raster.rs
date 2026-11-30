//! Rasterize authored drawing layers on their original editing grid.

mod embedded;

use crate::adjustments::PreparedAdjustment;
use crate::bicubic_resize::PreviewFrame;
use crate::composite::{draw_source, drawing_blend_mode, TileBlend, ToneGates, NORMAL};
use crate::document_dimensions::{default_frame, exact_window, texture_sample, EDITING_SIDE};
use crate::document_png::document_raster_plane;
use crate::document_stack::{paint_native, Action, Layer};
use crate::drawing_scratch::{DrawingScratch, Pixel};
use crate::feather_mask::{
    AuthoredGradient, AuthoredMask, AuthoredMaskRectangle, AuthoredMaskWarp, DrawingMask,
    DEFAULT_MASK_SPACE,
};
use crate::filters::{apply_spatial_filter, gaussian_box, plan_spatial_filter, SpatialOptions};
use crate::framed_document::pack_frame;
use crate::image_gradient::{gradient_bounds, gradient_pixels, Clip, Gradient};
use crate::layer_styles::{apply_styles, StyleBlend};
use crate::mask::DOCUMENT_TILE_PIXELS;
use crate::sampling::{
    arachne_plan_image_placement_v1, arachne_sample_affine_v3, draw_warped_layer, WarpedLayer,
};
use crate::shapes::{Shape, ShapeStyle};
use crate::transfer::WorkingTransfer;
use crate::uv_selection::uv_pixel_bounds;
use crate::warp_setup::AuthoredWarp;
use indexmap::IndexMap;
use serde::Deserialize;
use serde_json::Value;
use std::collections::HashMap;
use std::path::PathBuf;

type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;

fn supported(layer: &Value) -> bool {
    let warped = has_mask_warps(layer);
    if layer["maskStrokes"].as_array().is_some_and(|strokes| {
        !strokes.is_empty()
            && ((!warped && !layer["maskTransform"].is_null())
                || !strokes.iter().all(|stroke| rectangle_mask(stroke, warped)))
    }) || !plain_gradient(&layer["maskGradient"])
    {
        return false;
    }
    match layer["kind"].as_str() {
        Some("pixel") => layer["strokes"].as_array().is_none_or(Vec::is_empty),
        Some("group" | "image" | "shape" | "adjustment") => true,
        Some("gradient") => plain_gradient(&layer["gradient"]),
        _ => false,
    }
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

fn rectangle_mask(stroke: &Value, warped: bool) -> bool {
    stroke["rect"].is_array()
        && stroke.as_object().is_some_and(|edit| {
            edit.keys().all(|name| {
                matches!(name.as_str(), "rect" | "uv" | "opacity" | "value")
                    || warped && matches!(name.as_str(), "maskSpace" | "maskWarpIndex")
            })
        })
}

fn plain_gradient(gradient: &Value) -> bool {
    ["polygon", "regions", "coverage", "feather"]
        .iter()
        .all(|key| gradient[key].is_null())
}

fn padded_window(
    frame: [f64; 4],
    resolution: usize,
    authored: &[Value],
    layers: &[Layer<'_>],
) -> Option<[usize; 3]> {
    if resolution != EDITING_SIDE {
        return None;
    }
    let [left, top, side] = exact_window(frame, resolution)?;
    let mut padding = 0;
    for (entry, layer) in authored.iter().zip(layers) {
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
        if let Some(styles) = &layer.styles {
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
) -> Result<Option<Raster>> {
    embedded::Renderer::new(documents, assets).texture(id, limit)
}

fn rasterize<'a>(
    renderer: &mut embedded::Renderer<'a>,
    document: &'a Value,
    limit: usize,
) -> Result<Raster> {
    let authored = embedded::layers(document)?;
    let document = Document::deserialize(document)?;
    let dimensions = [
        document.width.unwrap_or(EDITING_SIDE),
        document.height.unwrap_or(EDITING_SIDE),
    ];
    let frame = document
        .frame
        .unwrap_or_else(|| default_frame(dimensions[0] as f64, dimensions[1] as f64));
    let (size, resolution) = texture_sample(dimensions, frame, limit);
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
    let window = padded_window(frame, resolution, authored, &layers);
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
    Ok(Raster {
        size,
        pixels: pack_frame(pixels, side, &output, document.color_space),
    })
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
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct MaskRectangle {
    rect: [f64; 4],
    opacity: f32,
    value: f32,
    mask_space: Option<[f64; 6]>,
    #[serde(default)]
    mask_warp_index: usize,
}

#[derive(Deserialize)]
struct SavedMaskWarp {
    space: [f64; 6],
    placement: [f64; 6],
    from: Option<AuthoredWarp>,
    to: Option<AuthoredWarp>,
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
                clip: spec.clip,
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
        let mask = AuthoredMask {
            grid: self.grid,
            current: Option::<[f64; 6]>::deserialize(&raw["maskTransform"])?
                .unwrap_or(DEFAULT_MASK_SPACE),
            gradient,
            base,
            density: raw["maskDensity"].as_f64().unwrap_or(1.0),
            feather: raw["maskFeather"].as_f64().unwrap_or(0.0),
            rectangles: raw["maskStrokes"]
                .as_array()
                .into_iter()
                .flatten()
                .map(MaskRectangle::deserialize)
                .collect::<std::result::Result<Vec<_>, _>>()?
                .into_iter()
                .map(|stroke| AuthoredMaskRectangle {
                    paint: (
                        uv_pixel_bounds(self.grid, stroke.rect),
                        stroke.opacity,
                        stroke.value,
                    ),
                    space: stroke.mask_space.unwrap_or(DEFAULT_MASK_SPACE),
                    step: stroke.mask_warp_index,
                })
                .collect(),
            warps,
        };
        mask.read(paint)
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
                if !raw["raster"].is_null() {
                    let (_, pixels) = document_raster_plane(
                        self.asset(&raw["raster"])?,
                        self.space,
                        false,
                        Some((side, self.window)),
                    )?;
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
                let clip = spec.clip.map(|rect| uv_pixel_bounds(self.grid, rect));
                let bounds = gradient_bounds(side, clip, transform);
                for band in bands(bounds) {
                    paint.draw(gradient_pixels(
                        self.grid,
                        band,
                        &gradient,
                        stops,
                        transform,
                        clip.map(Clip::rect),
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
