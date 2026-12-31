//! Replay the saved pixel-layer history before compositing the layer.

use super::retouch::{Retouch, RetouchSources};
use super::{Canvas, LayerPaint, Result, StrokeSources, UvStroke};
use crate::document_dimensions::EDITING_SIDE;
use crate::drawing_scratch::Pixel;
use crate::mask::DOCUMENT_TILE_PIXELS;
use crate::paint_batch::{Ink, PaintChannel, PaintSamples, SparsePaint};
use crate::paint_sample::{clear_coverage, AffineUv, AuthoredTransform, PaintFrame, VirtualFrame};
use crate::selection::{sparse_bucket_samples, Bucket};
use crate::uv_selection::SelectionShape;
use serde::Deserialize;
use serde_json::Value;
use std::rc::Rc;

mod fills;
mod hairline;
mod packed;
pub(super) use packed::{decode_mask, export_paths};
pub(crate) use packed::{preview_links, set_preview_cache_limit};

const BATCH_PIXELS: usize = 1024 * 1024;

#[derive(Deserialize)]
#[serde(untagged)]
enum Edit<S = Rc<Stroke>> {
    Clear(Clear),
    Transform {
        #[serde(rename = "transformUV")]
        uv: AuthoredTransform,
    },
    Stroke(S),
}

// Worker threads decode owned strokes. The rendering thread alone
// creates and shares reference-counted paths in its preview cache.
impl From<Edit<Stroke>> for Edit {
    fn from(value: Edit<Stroke>) -> Self {
        match value {
            Edit::Clear(clear) => Edit::Clear(clear),
            Edit::Transform { uv } => Edit::Transform { uv },
            Edit::Stroke(stroke) => Edit::Stroke(Rc::new(stroke)),
        }
    }
}

#[derive(Deserialize)]
struct Clear {
    #[serde(rename = "clearUV")]
    rect: [f64; 4],
    #[serde(flatten)]
    selection: SelectionShape,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Stroke {
    color: String,
    brush_blend: Option<String>,
    erase: bool,
    #[serde(default)]
    preserve_alpha: bool,
    flood: Option<Flood>,
    #[serde(rename = "clone")]
    retouch: Option<Retouch>,
    #[serde(flatten)]
    geometry: UvStroke,
}

#[derive(Deserialize)]
struct Flood {
    point: [f64; 2],
    tolerance: u8,
    contiguous: bool,
}

impl Flood {
    fn samples(
        &self,
        stroke: &UvStroke,
        paint: &SparsePaint,
        grid: [usize; 4],
        space: &str,
        sources: &mut StrokeSources<'_>,
    ) -> Result<(Vec<i32>, Vec<f32>)> {
        let side = grid[0];
        let rect = stroke.clip.unwrap_or([0.0, 0.0, 1.0, 1.0]);
        let selection = sources.selection(grid, rect, &stroke.selection)?;
        let [u, v] = self.point;
        let coordinate = |uv: f64| ((uv * side as f64) as usize).min(side - 1);
        let [row, column] = [side - 1 - coordinate(v), coordinate(u)];
        let [top, bottom, left, right] = selection.bounds;
        if !(top..bottom).contains(&row) || !(left..right).contains(&column) {
            return Ok((Vec::new(), Vec::new()));
        }
        let bucket = Bucket {
            bounds: selection.bounds,
            atlas_width: side,
            seed: [row, column],
            opacity: stroke.opacity as f32,
            tolerance: self.tolerance,
            weighted: selection.weighted(),
            contiguous: self.contiguous,
        };
        let (alpha, values) = paint.channels[0]
            .as_ref()
            .map_or((&[][..], &[][..]), |color| {
                (color.alpha.as_slice(), color.values.as_chunks::<3>().0)
            });
        Ok(sparse_bucket_samples(
            &bucket,
            &paint.ids,
            alpha,
            values,
            selection.bytes(),
            space,
        ))
    }
}

enum CoalescedEdit {
    Clear(Clear),
    WholeTransform(AffineUv),
    SelectionTransform(AuthoredTransform),
    Stroke(Rc<Stroke>),
}

fn coalesce_edits(edits: Vec<Edit>) -> Result<Vec<CoalescedEdit>> {
    let mut out: Vec<CoalescedEdit> = Vec::with_capacity(edits.len());
    for edit in edits {
        match edit {
            Edit::Transform { uv } if uv.is_whole_layer() => {
                let affine = AffineUv::from_authored(&uv)?;
                if let Some(CoalescedEdit::WholeTransform(prev)) = out.last_mut() {
                    *prev = prev.compose(&affine);
                    if prev.is_identity() {
                        out.pop();
                    }
                } else if !affine.is_identity() {
                    out.push(CoalescedEdit::WholeTransform(affine));
                }
            }
            Edit::Transform { uv } => out.push(CoalescedEdit::SelectionTransform(uv)),
            Edit::Clear(clear) => out.push(CoalescedEdit::Clear(clear)),
            Edit::Stroke(stroke) => out.push(CoalescedEdit::Stroke(stroke)),
        }
    }
    Ok(out)
}

// Only the source neighborhood mapped to the requested output is needed.
// Coalescing preserves consecutive transforms as a single resampling.
struct Projection {
    source: [f64; 6],
    feather: f64,
    // Index and destination feather of any edits after the transform.
    trailing: Option<(usize, f64)>,
}

impl Projection {
    fn limit(&self, density: usize) -> usize {
        // Absolute row sums bound each side of the inverse-mapped square.
        // Reserve both bilinear neighbors, rounding and feather in source
        // pixels so zooming out cannot turn a small tile into an 8K plane.
        let [a, b, c, d, ..] = self.source;
        let expansion = (a.abs() + c.abs()).max(b.abs() + d.abs());
        let halo = super::selection_halo(self.feather * density as f64);
        let budget = super::MAX_TILE_SIDE.saturating_sub(2 * halo + 4);
        (budget as f64 / expansion).floor() as usize
    }

    fn grid(&self, grid: [usize; 4]) -> Option<[usize; 4]> {
        // A small transformed layer usually misses most output tiles.
        // Skip an entire cell only if a separating source axis excludes
        // even the outer bilinear neighbor.
        let [side, raster, left, bottom] = grid;
        let half = side as f64 * 0.5;
        let r = raster as f64;
        let (u, v) = crate::sampling::from_space(
            (left as f64 + half) / r, 1. - (bottom as f64 + half) / r, self.source,
        );
        let [a, b, c, d, ..] = self.source;
        let misses = |center: f64, span: f64| {
            let reach = (half * span + 1.) / r;
            center + reach < 0. || center - reach > 1.
        };
        if misses(u, a.abs() + c.abs()) || misses(v, b.abs() + d.abs()) {
            return None;
        }
        let mapped = crate::sampling::MaskProjection::affine_source_grid(
            grid, crate::feather_mask::DEFAULT_MASK_SPACE, self.source,
        );
        Some(super::padded_source_grid(mapped, self.feather))
    }
}

fn local_feather(edits: &[CoalescedEdit]) -> Option<f64> {
    let mut feather = 0.0_f64;
    for edit in edits {
        let selection = match edit {
            CoalescedEdit::Stroke(s) if s.flood.is_none() && s.retouch.is_none() => &s.geometry.selection,
            CoalescedEdit::Clear(c) => &c.selection,
            _ => return None,
        };
        feather = feather.max(selection.feather);
    }
    (feather <= 256.).then_some(feather)
}

fn projection(edits: &[CoalescedEdit]) -> Option<Projection> {
    // A single affine checkpoint is safe to crop: later strokes/clears
    // cannot pull hidden off-canvas pixels back into the destination.
    let index = edits.iter().position(|e| matches!(e, CoalescedEdit::WholeTransform(_)))?;
    let CoalescedEdit::WholeTransform(affine) = &edits[index] else { return None };
    let after = &edits[index + 1..];
    let reach = local_feather(after)?;
    Some(Projection {
        source: affine.source_space()?,
        feather: local_feather(&edits[..index])?,
        trailing: (!after.is_empty()).then_some((index + 1, reach)),
    })
}

pub(super) struct WindowPadding {
    pub(super) reach: usize,
    pub(super) destination: Option<[f64; 4]>,
    pub(super) max_side: usize,
}

pub(super) fn window_padding(
    layer: &Value, strokes: &[Value], mut feather: f64, density: usize, require_projection: bool,
) -> Option<WindowPadding> {
    let edits = coalesce_edits(packed::decode(strokes).ok()?).ok()?;
    // Both pre- and post-transform selections have their own halo.
    // Raster checkpoints still use the legacy editing-grid translation.
    if layer["raster"].is_null() {
        if let Some(projection) = projection(&edits) {
            if let Some((_, after)) = projection.trailing {
                feather = feather.max(after);
            }
            return (feather <= 256.).then(|| WindowPadding {
                reach: super::selection_halo(feather),
                destination: None,
                max_side: projection.limit(density),
            });
        }
    }
    let destination = translated_fill_bounds(layer, &edits);
    let mut padding = 0;
    let mut retouch_margin = 0;
    for edit in edits {
        match edit {
            CoalescedEdit::Clear(clear) => feather = feather.max(clear.selection.feather),
            CoalescedEdit::Stroke(stroke) => {
                if stroke.flood.is_some() {
                    return None;
                }
                if let Some(retouch) = &stroke.retouch {
                    let reach = retouch.window_padding(&stroke.geometry)?;
                    if retouch.reads_current() {
                        // A clone can sample the result of the previous clone.
                        padding += reach;
                    } else {
                        retouch_margin = retouch_margin.max(reach);
                    }
                }
                feather = feather.max(stroke.geometry.selection.feather);
            }
            CoalescedEdit::WholeTransform(affine) => {
                if require_projection || !affine.is_translation_only() {
                    return None;
                }
                let [dx, dy] = affine.translation();
                let reach = dx.abs().max(dy.abs());
                padding += (reach * EDITING_SIDE as f64).ceil() as usize + 1;
            }
            CoalescedEdit::SelectionTransform(uv) => {
                if require_projection || uv.scale != [1.0; 2]
                    || uv.angle != 0.0
                    || uv.selection.feather > 0.0
                    || uv.selection.coverage.is_some()
                {
                    return None;
                }
                let reach = uv.offset[0].abs().max(uv.offset[1].abs());
                padding += (reach * EDITING_SIDE as f64).ceil() as usize + 1;
            }
        }
    }
    if destination.is_some_and(sparse) {
        padding = 0;
    }
    if feather > 256.0 {
        return None;
    }
    padding += super::selection_halo(feather) + retouch_margin;
    Some(WindowPadding { reach: padding, destination, max_side: usize::MAX })
}

fn translated_fill_bounds(layer: &Value, edits: &[CoalescedEdit]) -> Option<[f64; 4]> {
    if layer["kind"] != "pixel" || !layer["raster"].is_null() {
        return None;
    }
    let mut bounds: Option<[f64; 4]> = None;
    let mut moved = false;
    for edit in edits {
        match edit {
            CoalescedEdit::WholeTransform(affine) if affine.is_translation_only() => {
                let [left, top, right, bottom] = bounds?;
                let [x, y] = affine.translation().map(|axis| axis * EDITING_SIDE as f64);
                bounds = Some([left + x - 2.0, top + y - 2.0, right + x + 2.0, bottom + y + 2.0]);
                moved = true;
            }
            CoalescedEdit::Stroke(stroke)
                if stroke.flood.is_none() && stroke.retouch.is_none()
                    && stroke.geometry.selection.feather == 0.0 =>
            {
                let [x0, y0, x1, y1] = stroke.geometry.rect?.map(|axis| axis * EDITING_SIDE as f64);
                bounds = Some(bounds.map_or([x0, y0, x1, y1], |[left, top, right, bottom]| {
                    [left.min(x0), top.min(y0), right.max(x1), bottom.max(y1)]
                }));
            }
            _ => return None,
        }
    }
    bounds.filter(|_| moved)
}

fn sparse([left, top, right, bottom]: [f64; 4]) -> bool {
    (right - left) * (bottom - top) <= BATCH_PIXELS as f64
}

fn checkpoint_paint(pixels: Vec<Pixel>) -> SparsePaint {
    let rows = pixels.iter().filter(|pixel| pixel[3] != 0.0).count();
    let mut paint = SparsePaint {
        ids: Vec::with_capacity(rows),
        ..SparsePaint::default()
    };
    let mut channel = PaintChannel::with_capacity(rows, 3);
    for (id, [r, g, b, alpha]) in pixels.into_iter().enumerate() {
        if alpha != 0.0 {
            paint.ids.push(id as i32);
            channel.alpha.push(alpha);
            channel.values.extend_from_slice(&[r, g, b]);
        }
    }
    paint.channels[0] = Some(channel);
    paint
}

fn clear_paint(
    paint: &mut SparsePaint,
    clear: &Clear,
    grid: [usize; 4],
    frame: &PaintFrame,
    sources: &mut StrokeSources<'_>,
) -> Result<()> {
    let selection = sources.selection(grid, clear.rect, &clear.selection)?;
    let mask = selection.mask();
    paint.clear(clear_coverage(frame, clear.rect, mask.as_ref(), selection.weighted()));
    Ok(())
}

fn clear_paint_virtual(
    paint: &mut SparsePaint,
    clear: &Clear,
    grid: [usize; 4],
    vframe: VirtualFrame,
    real_frame: VirtualFrame,
    sources: &mut StrokeSources<'_>,
) -> Result<()> {
    let selection = sources.selection(grid, clear.rect, &clear.selection)?;
    let mask = selection.mask();
    let weighted = selection.weighted();
    let [left, low, right, high] = clear.rect;
    paint.clear(move |id| {
        let id = id as usize;
        let (vcol, vrow) = (id % vframe.width, id / vframe.width);
        let rx = vframe.left + vcol as isize;
        let ry = vframe.bottom + vrow as isize;
        if let Some(mask) = &mask {
            let col = rx - real_frame.left;
            let row = ry - real_frame.bottom;
            if col < 0 || row < 0
                || col >= real_frame.width as isize
                || row >= real_frame.height as isize
            {
                return 0.0;
            }
            let value = mask.at(col as usize, row as usize);
            if weighted {
                (f64::from(value) / 255.0) as f32
            } else {
                u8::from(value != 0) as f32
            }
        } else {
            let (u, v) = vframe.uv(vcol, vrow);
            u8::from(u >= left && u < right && v >= low && v < high) as f32
        }
    });
    Ok(())
}

pub(super) fn draw(
    canvas: &Canvas<'_>,
    layer: &mut LayerPaint<'_>,
    raw: &Value,
    strokes: &[Value],
    checkpoint: Option<Vec<Pixel>>,
) -> Result<()> {
    let edits = coalesce_edits(packed::decode(strokes)?)?;
    if checkpoint.is_none() && fills::draw(canvas, layer, &edits)? {
        return Ok(());
    }
    let [side, resolution, ox, oy] = canvas.grid;
    if canvas.native_preview && resolution == EDITING_SIDE && checkpoint.is_none()
        && hairline::needs_detail(&edits)
    {
        // Replay the sparse paint at output density. Clear operations and
        // overlapping colors must see the same subpixels as a final export.
        return replay(canvas, layer, &edits, None, None, canvas.grid.map(|n| n * 2), None);
    }
    let output = VirtualFrame::from_grid(canvas.grid);
    if resolution >= EDITING_SIDE && side != resolution && checkpoint.is_none() && layer.measure.is_none() {
        if let Some(projection) = projection(&edits) {
            // Only split this layer. Each destination ID belongs to one
            // rectangle; source windows may overlap for filtering.
            let limit = projection.limit(resolution / EDITING_SIDE).clamp(1, side);
            let span = side.div_ceil(side.div_ceil(limit));
            for y in (0..side).step_by(span) {
                for x in (0..side).step_by(span) {
                    let tile = VirtualFrame {
                        left: (ox + x) as isize,
                        bottom: (oy + y) as isize,
                        width: (side - x).min(span),
                        height: (side - y).min(span),
                        ..output
                    };
                    let cell = [
                        span, resolution, (ox + x).min(resolution - span),
                        (oy + y).min(resolution - span),
                    ];
                    let trailing = projection.trailing.map(|(_, feather)| {
                        let [extent, _, left, bottom] = super::padded_source_grid(cell, feather);
                        // The outer window already includes a destination
                        // halo. Only interior splits need their own overlap.
                        let n = extent.min(side);
                        [n, resolution, left.clamp(ox, ox + side - n), bottom.clamp(oy, oy + side - n)]
                    });
                    if let Some(source) = projection.grid(cell) {
                        replay(canvas, layer, &edits, None, None, source, Some((tile, trailing)))?;
                    } else if let Some(((start, _), grid)) = projection.trailing.zip(trailing) {
                        // Fresh paint can exist outside the rotated layer.
                        replay(canvas, layer, &edits[start..], None, None, grid, Some((tile, None)))?;
                    }
                }
            }
            return Ok(());
        }
    }
    let destination = canvas.window.and_then(|_| translated_fill_bounds(raw, &edits));
    if let Some(([left, top, width], [x0, y0, x1, y1])) = canvas.window.zip(destination) {
        if x0 >= (left + width) as f64 || x1 <= left as f64
            || y0 >= (top + width) as f64 || y1 <= top as f64
        {
            return Ok(());
        }
    }
    let replay_full = destination.is_some_and(sparse);
    let sample = layer.local_pixel().filter(|_| checkpoint.is_none() && !replay_full
        && edits.iter().all(|edit| {
            let selection = match edit {
                CoalescedEdit::Clear(clear) => &clear.selection,
                CoalescedEdit::Stroke(stroke) if stroke.flood.is_none() && stroke.retouch.is_none() => &stroke.geometry.selection,
                _ => return false,
            };
            selection.coverage.is_none() && selection.feather == 0.0
        }));
    let grid = if replay_full {
        [resolution, resolution, 0, 0]
    } else if let Some(id) = sample {
        [1, resolution, ox + id % side, oy + id / side]
    } else {
        canvas.grid
    };
    replay(canvas, layer, &edits, checkpoint, sample, grid, None)
}

fn replay(
    canvas: &Canvas<'_>, layer: &mut LayerPaint<'_>, edits: &[CoalescedEdit],
    checkpoint: Option<Vec<Pixel>>, sample: Option<usize>,
    mut grid: [usize; 4], projected: Option<(VirtualFrame, Option<[usize; 4]>)>,
) -> Result<()> {
    let [side, _, ox, oy] = canvas.grid;
    let (output_frame, trailing) = projected.unwrap_or((VirtualFrame::from_grid(canvas.grid), None));
    let mut frame = PaintFrame::from_grid(grid);
    let mut real_frame = VirtualFrame::from_grid(grid);
    let mut vframe = real_frame;
    let mut paint = checkpoint.map(checkpoint_paint).unwrap_or_default();
    let mut sources = StrokeSources::new(canvas.assets);
    let mut retouch_sources = RetouchSources::default();
    let mut batch = Vec::with_capacity(128);
    let mut pixels = 0;
    let edit_count = edits.len();
    for (edit_index, edit) in edits.iter().enumerate() {
        let stroke = match edit {
            CoalescedEdit::Stroke(stroke) => stroke,
            edit => {
                paint.replay(vframe.atlas_len(), &batch)?;
                batch.clear();
                pixels = 0;
                match edit {
                    CoalescedEdit::Clear(clear) => {
                        if vframe == real_frame {
                            clear_paint(&mut paint, clear, grid, &frame, &mut sources)?;
                        } else {
                            clear_paint_virtual(&mut paint, clear, grid, vframe, real_frame, &mut sources)?;
                        }
                    }
                    CoalescedEdit::WholeTransform(affine) => {
                        let is_last = edit_index + 1 == edit_count;
                        let clip = ((is_last || trailing.is_some()) && layer.measure.is_none() && sample.is_none())
                            .then_some(output_frame);
                        vframe = affine.apply_virtual(&mut paint, vframe, clip, None)?;
                        if let Some(destination) = trailing {
                            // Subsequent brushes use destination UVs and
                            // feather in their own padded selection grid.
                            grid = destination;
                            frame = PaintFrame::from_grid(grid);
                            real_frame = VirtualFrame::from_grid(grid);
                        }
                    }
                    CoalescedEdit::SelectionTransform(uv) => {
                        if vframe != real_frame {
                            vframe.clip_paint(&mut paint, real_frame);
                            vframe = real_frame;
                        }
                        let selection = sources.selection(grid, uv.rect, &uv.selection)?;
                        uv.apply(&mut paint, &frame, None, selection)?;
                    }
                    CoalescedEdit::Stroke(_) => unreachable!(),
                }
                continue;
            }
        };
        if let Some(retouch) = &stroke.retouch {
            paint.replay(vframe.atlas_len(), &batch)?;
            batch.clear();
            pixels = 0;
            if vframe != real_frame {
                vframe.clip_paint(&mut paint, real_frame);
                vframe = real_frame;
            }
            retouch.apply(
                canvas,
                &frame,
                &mut paint,
                &stroke.geometry,
                stroke.preserve_alpha,
                &mut sources,
                &mut retouch_sources,
            )?;
            continue;
        }
        let (mut ids, weights) = if let Some(flood) = &stroke.flood {
            // Sample the source layer at this revision of its history.
            paint.replay(vframe.atlas_len(), &batch)?;
            batch.clear();
            pixels = 0;
            if vframe != real_frame {
                vframe.clip_paint(&mut paint, real_frame);
                vframe = real_frame;
            }
            flood.samples(&stroke.geometry, &paint, grid, canvas.space, &mut sources)?
        } else {
            stroke.geometry.samples(grid, &mut sources)?
        };
        if ids.is_empty() {
            continue;
        }
        if !vframe.contains(real_frame) {
            paint.replay(vframe.atlas_len(), &batch)?;
            batch.clear();
            pixels = 0;
            if let Some(expanded) = vframe.union(real_frame) {
                vframe.remap_paint(&mut paint, expanded);
                vframe = expanded;
            } else {
                vframe.clip_paint(&mut paint, real_frame);
                vframe = real_frame;
            }
        }
        vframe.remap_ids(&mut ids, real_frame);
        let color = if stroke.erase {
            [0.0; 3]
        } else {
            canvas.color(&stroke.color)?
        };
        if let Some(mode) = &stroke.brush_blend {
            // A blend stroke needs the accumulated backdrop, including earlier
            // strokes in the same batch. Sparse color channels are premultiplied.
            let atlas = vframe.atlas_len();
            paint.replay(atlas, &batch)?;
            batch.clear();
            pixels = 0;
            if !stroke.preserve_alpha {
                paint.expand(atlas, &[&ids])?;
            }
            let plane =
                paint.channels[0].get_or_insert_with(|| PaintChannel::zeros(paint.ids.len(), 3));
            let blend = crate::composite::select_blend(
                crate::drawing_blend_mode::drawing_blend_mode(mode)?,
            );
            crate::paint_batch::apply_weights(&ids, &paint.ids, &weights, |i, w| {
                let a = plane.alpha[i];
                let rgb = &mut plane.values[i * 3..i * 3 + 3];
                let base = if a > 0. {
                    [rgb[0] / a, rgb[1] / a, rgb[2] / a]
                } else {
                    [0.; 3]
                };
                let mixed = blend(base, color);
                for k in 0..3 {
                    let src = mixed[k] * a
                        + if stroke.preserve_alpha {
                            0.
                        } else {
                            color[k] * (1. - a)
                        };
                    rgb[k] = rgb[k] * (1. - w) + src * w;
                }
                if !stroke.preserve_alpha {
                    plane.alpha[i] = a + (1. - a) * w;
                }
            });
            continue;
        }
        let mut ink = [None; 8];
        ink[0] = Some(Ink {
            values: color.map(f64::from),
            wide: false,
        });
        pixels += ids.len();
        batch.push(PaintSamples {
            ids,
            weights,
            ink,
            erase: stroke.erase,
            preserve_alpha: stroke.preserve_alpha,
        });
        if batch.len() == 128 || pixels >= BATCH_PIXELS {
            paint.replay(vframe.atlas_len(), &batch)?;
            batch.clear();
            pixels = 0;
        }
    }
    paint.replay(vframe.atlas_len(), &batch)?;
    if let Some(color) = &paint.channels[0] {
        if let Some(bounds) = &mut layer.measure {
            bounds.extend_virtual(vframe, &paint.ids, &color.alpha);
            return Ok(());
        }
        if grid[1] == canvas.grid[1] * 2 {
            hairline::draw(side, layer, &paint.ids, color);
            return Ok(());
        }
        let ox_i = ox as isize;
        let oy_i = oy as isize;
        let side_i = side as isize;
        let same_output = vframe == output_frame
            && output_frame == VirtualFrame::from_grid(canvas.grid) && sample.is_none();
        for (tile, ids) in paint.ids.chunks(DOCUMENT_TILE_PIXELS).enumerate() {
            let start = tile * DOCUMENT_TILE_PIXELS;
            let stop = start + ids.len();
            layer.draw(
                ids.iter()
                    .zip(&color.alpha[start..stop])
                    .zip(color.values[start * 3..stop * 3].as_chunks::<3>().0)
                    .filter_map(|((&id, &a), &[r, g, b])| {
                        if a <= 0.0 {
                            return None;
                        }
                        let id = id as usize;
                        let local = if same_output {
                            id
                        } else if let Some(target) = sample {
                            target
                        } else {
                            let rx = vframe.left + (id % vframe.width) as isize;
                            let ry = vframe.bottom + (id / vframe.width) as isize;
                            if rx < output_frame.left || rx >= output_frame.left + output_frame.width as isize
                                || ry < output_frame.bottom || ry >= output_frame.bottom + output_frame.height as isize
                            {
                                return None;
                            }
                            ((ry - oy_i) * side_i + (rx - ox_i)) as usize
                        };
                        Some((local, [r, g, b, a]))
                    }),
            );
        }
    }
    Ok(())
}
