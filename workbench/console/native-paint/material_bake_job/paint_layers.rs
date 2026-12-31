//! Replay material brush histories and mix their premultiplied channels.

use super::mask_strokes::StrokeGeometry;
use super::mask_surface::MaskSurfaces;
use super::{channel_value, srgb, Layer, Result, TileCoordinates, ValueInput};
use crate::material_atlas::MaterialAtlas;
use crate::material_channels::CHANNELS;
use crate::material_mix::{PaintAnchors, WorkingPixel};
use crate::paint_batch::{Ink, PaintSamples, SparsePaint};
use crate::paint_sample::{AffineUv, AuthoredTransform, PaintFrame, VirtualFrame};
use crate::stroke_blocks::decode_strokes;
use crate::uv_selection::SelectionShape;
use serde::Deserialize;
use serde_json::Value;

#[derive(Deserialize)]
pub(super) struct Stroke {
    #[serde(flatten)]
    geometry: StrokeGeometry,
    channels: Value,
    values: Value,
    erase: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Clear {
    #[serde(rename = "clearUV")]
    clear_uv: [f64; 4],
    #[serde(flatten)]
    shape: SelectionShape,
}

#[derive(Deserialize)]
pub(super) struct Transform {
    #[serde(rename = "transformUV")]
    uv: AuthoredTransform,
}

#[derive(Deserialize)]
#[serde(untagged)]
pub(super) enum Edit {
    Clear(Clear),
    Transform(Transform),
    Stroke(Stroke),
}

pub(super) enum PaintLayer {
    Authored(Vec<Edit>),
    Sampled(SparsePaint),
}

// Bound the retained ID and coverage payload instead of replaying after
// every eight strokes. Tiny strokes can share a union, while a full atlas
// never waits for seven more to be rasterized before it can be released.
const PREFERRED_SAMPLES: usize = 1024 * 1024;
const MAX_SAMPLES: usize = 8 * PREFERRED_SAMPLES;
const MAX_STROKES: usize = 64;

struct StrokeBatch {
    strokes: Vec<PaintSamples>,
    samples: usize,
    atlas: usize,
}

impl StrokeBatch {
    fn new(atlas: usize) -> Self {
        Self {
            strokes: Vec::with_capacity(8),
            samples: 0,
            atlas,
        }
    }

    fn flush(&mut self, paint: &mut SparsePaint) -> Result<()> {
        if !self.strokes.is_empty() {
            paint.replay(self.atlas, &self.strokes)?;
            self.strokes.clear();
            self.samples = 0;
        }
        Ok(())
    }

    fn push(&mut self, paint: &mut SparsePaint, stroke: PaintSamples) -> Result<()> {
        let count = stroke.ids.len();
        // Keep the old eight-stroke grouping for broad fills unless the
        // batch would exceed 64 MiB of sample IDs and weights.
        if self.samples + count > MAX_SAMPLES {
            self.flush(paint)?;
        }
        self.samples += count;
        self.strokes.push(stroke);
        if self.samples >= MAX_SAMPLES
            || self.strokes.len() == MAX_STROKES
            || (self.strokes.len() >= 8 && self.samples >= PREFERRED_SAMPLES)
        {
            self.flush(paint)?;
        }
        Ok(())
    }
}

impl PaintLayer {
    pub(super) fn authored(strokes: &[Value]) -> Result<Self> {
        Ok(Self::Authored(decode_strokes(strokes)?))
    }

    pub(super) fn needs_mesh(&self, current: &str) -> bool {
        matches!(self, Self::Authored(strokes) if strokes.iter().any(|edit|
            matches!(edit, Edit::Stroke(stroke) if stroke.geometry.needs_mesh(current))))
    }

    pub(super) fn prepare(
        self,
        atlas: &MaterialAtlas,
        surfaces: &mut MaskSurfaces<'_>,
        channels: &[f64; 8],
        changes: &[(usize, std::sync::Arc<super::uv_transfer::Lookup>)],
    ) -> Result<Self> {
        let Self::Authored(strokes) = self else {
            unreachable!("paint is prepared once")
        };
        let mut paint = SparsePaint::default();
        let mut batch = StrokeBatch::new(atlas.allowed.len());
        let mut pending_whole: Option<AffineUv> = None;
        let full = if changes.is_empty() {
            Vec::new()
        } else {
            vec![1; atlas.allowed.len()]
        };
        let count = strokes.len();
        let mut moves = changes.iter().filter(|(n, _)| *n <= count).peekable();
        let mut allowed = if moves.peek().is_some() {
            &full
        } else {
            &atlas.allowed
        };
        let flush_whole = |paint: &mut SparsePaint,
                           pending: &mut Option<AffineUv>,
                           allowed: &[u8]|
         -> Result<()> {
            if let Some(affine) = pending.take() {
                let side = atlas.side;
                let frame = VirtualFrame::from_grid([side, side, 0, 0]);
                affine.apply_virtual(paint, frame, Some(frame), Some(allowed))?;
            }
            Ok(())
        };
        for (index, edit) in strokes.into_iter().map(Some).chain([None]).enumerate() {
            while let Some((_, map)) = moves.next_if(|(n, _)| *n == index) {
                batch.flush(&mut paint)?;
                flush_whole(&mut paint, &mut pending_whole, allowed)?;
                allowed = if moves.peek().is_some() {
                    &full
                } else {
                    &atlas.allowed
                };
                let (ids, rows) = map.sparse(&paint.ids, allowed);
                paint.ids = ids;
                for (i, channel) in paint.channels.iter_mut().enumerate() {
                    let Some(channel) = channel else { continue };
                    let n = CHANNELS[i].samples;
                    channel.alpha = rows.iter().map(|&r| channel.alpha[r]).collect();
                    channel.values = rows
                        .iter()
                        .flat_map(|&r| channel.values[r * n..r * n + n].iter().copied())
                        .collect();
                }
            }
            let Some(edit) = edit else { break };
            let stroke = match edit {
                Edit::Stroke(stroke) => {
                    if pending_whole.is_some() {
                        batch.flush(&mut paint)?;
                        flush_whole(&mut paint, &mut pending_whole, allowed)?;
                    }
                    stroke
                }
                Edit::Clear(clear) => {
                    batch.flush(&mut paint)?;
                    flush_whole(&mut paint, &mut pending_whole, allowed)?;
                    let side = atlas.side;
                    let selection = clear.shape.selection(
                        [side, side, side, side, 0, 0],
                        clear.clear_uv,
                        None,
                    )?;
                    paint.clear(|id| selection.coverage(id as usize % side, id as usize / side));
                    continue;
                }
                Edit::Transform(transform) => {
                    batch.flush(&mut paint)?;
                    let uv = transform.uv;
                    if uv.is_whole_layer() {
                        let affine = AffineUv::from_authored(&uv)?;
                        pending_whole = match pending_whole {
                            Some(prev) => {
                                let merged = prev.compose(&affine);
                                (!merged.is_identity()).then_some(merged)
                            }
                            None => (!affine.is_identity()).then_some(affine),
                        };
                        continue;
                    }
                    flush_whole(&mut paint, &mut pending_whole, allowed)?;
                    let side = atlas.side;
                    let selection =
                        uv.selection
                            .selection([side, side, side, side, 0, 0], uv.rect, None)?;
                    uv.apply(
                        &mut paint,
                        &PaintFrame::from_grid([side, side, 0, 0]),
                        Some(allowed),
                        &selection,
                    )?;
                    continue;
                }
            };
            let (ids, weights) = match stroke.geometry {
                StrokeGeometry::Uv(uv) => uv.samples(atlas, allowed)?,
                StrokeGeometry::Brush(brush) => surfaces.brush_samples(&brush, atlas, allowed)?,
                StrokeGeometry::Region(_) => return Err("材质绘制层不支持三维蒙版填充".into()),
            };
            if ids.is_empty() {
                continue;
            }
            let mut ink = [None; 8];
            for (i, channel) in CHANNELS.iter().enumerate() {
                if channels[i] <= 0.0 || stroke.channels[channel.name] != true {
                    continue;
                }
                let (values, wide) = if stroke.erase {
                    ([0.0; 3], false)
                } else {
                    let value = stroke
                        .values
                        .get(channel.name)
                        .unwrap_or(channel.default);
                    match channel_value(channel, value)? {
                        ValueInput::Srgb(pixel) => (srgb(pixel), true),
                        ValueInput::Normal(pixel) => {
                            (pixel.map(|v| f64::from(f32::from(v) / 255.0)), false)
                        }
                        ValueInput::Scalar(value) => ([value, 0.0, 0.0], false),
                    }
                };
                ink[i] = Some(Ink { values, wide });
            }
            batch.push(&mut paint, PaintSamples {
                ids,
                weights,
                ink,
                erase: stroke.erase,
                preserve_alpha: false,
            })?;
        }
        batch.flush(&mut paint)?;
        flush_whole(&mut paint, &mut pending_whole, allowed)?;
        Ok(Self::Sampled(paint))
    }

    pub(super) fn apply(
        &self,
        layer: &Layer,
        result: &mut [WorkingPixel],
        tile: &TileCoordinates<'_>,
        written: &mut [u8],
    ) -> Result<()> {
        let Self::Sampled(paint) = self else {
            unreachable!("strokes are prepared before compositing")
        };
        let first = paint.ids.partition_point(|&id| (id as usize) < tile.start);
        let end = tile.start + tile.ids.len();
        let last = first + paint.ids[first..].partition_point(|&id| (id as usize) < end);
        if first == last {
            return Ok(());
        }
        let ids: Vec<_> = paint.ids[first..last]
            .iter()
            .map(|&id| id as isize - tile.start as isize)
            .collect();
        let weights = layer.weights(tile, &ids)?;
        let mut anchors = PaintAnchors {
            extra: Default::default(),
            coverage: (layer.anchor_channels & 1 != 0).then(|| vec![0.0; tile.ids.len()]),
            luminance: (layer.anchor_channels & 2 != 0).then(|| vec![0.0; tile.ids.len()]),
        };
        for fill in &layer.channels {
            let channel = &CHANNELS[fill.index];
            let Some(samples) = &paint.channels[fill.index] else {
                continue;
            };
            let alpha = &samples.alpha[first..last];
            let values = &samples.values[first * channel.samples..last * channel.samples];
            if let Some((idx, sample)) = fill.anchor_sample(layer.anchor_channels) {
                let mut pixels = vec![[0.; 14]; result.len()];
                sample.blend.apply_stroke::<1>(&mut pixels, &mut vec![0; result.len()],
                    &ids, &weights, alpha, values, &mut PaintAnchors::default(), false);
                anchors.extra[idx] = Some(pixels.iter().map(|p| p[sample.blend.column]).collect());
            }
            if layer.input_only && fill.index != 0 { continue; }
            if channel.samples == 3 {
                fill.blend.apply_stroke::<3>(
                    result,
                    written,
                    &ids,
                    &weights,
                    alpha,
                    values,
                    &mut anchors,
                    layer.input_only,
                );
            } else {
                fill.blend.apply_stroke::<1>(
                    result,
                    written,
                    &ids,
                    &weights,
                    alpha,
                    values,
                    &mut anchors,
                    layer.input_only,
                );
            }
        }
        if layer.anchor_channels != 0 {
            tile.anchors.borrow_mut().insert(layer.id.clone(), anchors);
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn stroke(step: usize, count: usize) -> PaintSamples {
        let ink = std::array::from_fn(|i| {
            ((step + i) % 3 != 0).then_some(Ink {
                values: [0.75, 0.19, (step % 13) as f64 / 13.],
                wide: i == 0,
            })
        });
        PaintSamples {
            ids: (0..count).map(|i| (i + step % 7) as i32).collect(),
            weights: (0..count).map(|i| ((step + i) % 27) as f32 / 27.).collect(),
            ink,
            erase: step % 11 == 0,
            preserve_alpha: false,
        }
    }

    #[test]
    fn overlapping_strokes_keep_all_channel_values_and_erase_order() -> Result<()> {
        let mut sequential = SparsePaint::default();
        let mut actual = SparsePaint::default();
        let mut batch = StrokeBatch::new(1024);
        for i in 0..149 {
            sequential.replay(1024, &[stroke(i, 513)])?;
            batch.push(&mut actual, stroke(i, 513))?;
            assert_eq!(batch.strokes.len(), (i + 1) % MAX_STROKES);
        }
        batch.flush(&mut actual)?;
        assert_eq!(actual.ids, sequential.ids);
        for (a, b) in actual.channels.iter().zip(sequential.channels) {
            let a = a.as_ref().unwrap();
            let b = b.unwrap();
            assert_eq!(a.alpha, b.alpha);
            assert_eq!(a.values, b.values);
        }
        Ok(())
    }

    #[test]
    fn narrow_and_broad_brushes_use_different_batch_limits() -> Result<()> {
        let mut paint = SparsePaint::default();
        let mut batch = StrokeBatch::new(2048);
        // Use short paths but account for a large retained payload. This
        // exercises both thresholds without allocating a full 8K atlas.
        for i in 0..7 {
            batch.push(&mut paint, stroke(i, 4))?;
        }
        batch.samples = PREFERRED_SAMPLES;
        batch.push(&mut paint, stroke(7, 4))?;
        assert!(batch.strokes.is_empty());
        batch.push(&mut paint, stroke(8, 4))?;
        assert_eq!(batch.strokes.len(), 1);
        assert_eq!(batch.samples, 4);
        batch.samples = MAX_SAMPLES - 1;
        batch.push(&mut paint, stroke(9, 4))?;
        assert_eq!(batch.samples, 4);
        batch.samples = MAX_SAMPLES - 4;
        batch.push(&mut paint, stroke(10, 4))?;
        assert!(batch.strokes.is_empty());
        assert_eq!(batch.samples, 0);
        Ok(())
    }
}
