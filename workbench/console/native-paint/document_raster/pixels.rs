//! Replay the saved pixel-layer history before compositing the layer.

use super::retouch::{Retouch, RetouchSources};
use super::{Canvas, LayerPaint, Result, StrokeSources, UvStroke};
use crate::document_dimensions::EDITING_SIDE;
use crate::drawing_scratch::Pixel;
use crate::mask::DOCUMENT_TILE_PIXELS;
use crate::paint_batch::{Ink, PaintChannel, PaintSamples, SparsePaint};
use crate::paint_sample::{AuthoredTransform, PaintFrame};
use crate::selection::{sparse_bucket_samples, Bucket};
use crate::stroke_blocks::decode_strokes;
use crate::uv_selection::SelectionShape;
use serde::Deserialize;
use serde_json::Value;

const BATCH_PIXELS: usize = 1024 * 1024;

#[derive(Deserialize)]
#[serde(untagged)]
enum Edit {
    Clear(Clear),
    Transform {
        #[serde(rename = "transformUV")]
        uv: AuthoredTransform,
    },
    Stroke(Stroke),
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

pub(super) fn window_padding(layer: &Value, strokes: &[Value]) -> Option<(usize, Option<[f64; 4]>)> {
    let edits = decode_strokes::<Edit>(strokes).ok()?;
    let destination = translated_fill_bounds(layer, &edits);
    let mut padding = 0;
    for edit in edits {
        match edit {
            Edit::Clear(clear) if clear.selection.feather > 0.0 => return None,
            Edit::Stroke(stroke)
                if stroke.retouch.is_some()
                    || stroke.flood.is_some()
                    || stroke.geometry.selection.feather > 0.0 =>
            {
                return None;
            }
            Edit::Transform { uv } => {
                if uv.scale != [1.0; 2]
                    || uv.angle != 0.0
                    || uv.selection.feather > 0.0
                    || uv.selection.coverage.is_some()
                {
                    return None;
                }
                let reach = uv.offset[0].abs().max(uv.offset[1].abs());
                padding += (reach * EDITING_SIDE as f64).ceil() as usize + 1;
            }
            _ => (),
        }
    }
    if destination.is_some_and(sparse) {
        padding = 0;
    }
    Some((padding, destination))
}

fn translated_fill_bounds(layer: &Value, edits: &[Edit]) -> Option<[f64; 4]> {
    if layer["kind"] != "pixel" || !layer["raster"].is_null() {
        return None;
    }
    let mut bounds: Option<[f64; 4]> = None;
    let mut moved = false;
    for edit in edits {
        match edit {
            Edit::Transform { uv } if uv.whole_translation() => {
                let [left, top, right, bottom] = bounds?;
                let [x, y] = uv.offset.map(|axis| axis * EDITING_SIDE as f64);
                bounds = Some([left + x - 2.0, top + y - 2.0, right + x + 2.0, bottom + y + 2.0]);
                moved = true;
            }
            Edit::Stroke(stroke)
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
    clear: Clear,
    grid: [usize; 4],
    frame: &PaintFrame,
    sources: &mut StrokeSources<'_>,
) -> Result<()> {
    let side = grid[0];
    let selection = sources.selection(grid, clear.rect, &clear.selection)?;
    let [left, low_v, right, high_v] = clear.rect;
    paint.clear(|id| {
        let (x, y) = (id as usize % side, id as usize / side);
        if selection.bytes().is_some() {
            selection.coverage(x, y)
        } else {
            let (u, v) = frame.uv(x, y);
            u8::from(u >= left && u < right && v >= low_v && v < high_v) as f32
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
    let edits = decode_strokes::<Edit>(strokes)?;
    let [side, resolution, ox, oy] = canvas.grid;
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
                Edit::Clear(clear) => &clear.selection,
                Edit::Stroke(stroke) if stroke.flood.is_none() && stroke.retouch.is_none() => &stroke.geometry.selection,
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
    let frame = PaintFrame::from_grid(grid);
    let atlas = grid[0] * grid[0];
    let mut paint = checkpoint.map(checkpoint_paint).unwrap_or_default();
    let mut sources = StrokeSources::new(canvas.assets);
    let mut retouch_sources = RetouchSources::default();
    let mut batch = Vec::with_capacity(128);
    let mut pixels = 0;
    for edit in edits {
        let stroke = match edit {
            Edit::Stroke(stroke) => stroke,
            edit => {
                paint.replay(atlas, &batch)?;
                batch.clear();
                pixels = 0;
                match edit {
                    Edit::Clear(clear) => {
                        clear_paint(&mut paint, clear, grid, &frame, &mut sources)?
                    }
                    Edit::Transform { uv } => {
                        let selection = sources.selection(grid, uv.rect, &uv.selection)?;
                        uv.apply(&mut paint, &frame, None, selection)?;
                    }
                    Edit::Stroke(_) => unreachable!(),
                }
                continue;
            }
        };
        if let Some(retouch) = &stroke.retouch {
            paint.replay(atlas, &batch)?;
            batch.clear();
            pixels = 0;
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
        let (ids, weights) = if let Some(flood) = &stroke.flood {
            // Sample the source layer at this revision of its history.
            paint.replay(atlas, &batch)?;
            batch.clear();
            pixels = 0;
            flood.samples(&stroke.geometry, &paint, grid, canvas.space, &mut sources)?
        } else {
            stroke.geometry.samples(grid, &mut sources)?
        };
        if ids.is_empty() {
            continue;
        }
        let color = if stroke.erase {
            [0.0; 3]
        } else {
            canvas.color(&stroke.color)?
        };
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
            paint.replay(atlas, &batch)?;
            batch.clear();
            pixels = 0;
        }
    }
    paint.replay(atlas, &batch)?;
    if let Some(color) = &paint.channels[0] {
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
                        let local = if replay_full {
                            let (x, y) = (id % resolution, id / resolution);
                            if x < ox || x >= ox + side || y < oy || y >= oy + side {
                                return None;
                            }
                            (y - oy) * side + x - ox
                        } else {
                            sample.unwrap_or(id)
                        };
                        Some((local, [r, g, b, a]))
                    }),
            );
        }
    }
    Ok(())
}
