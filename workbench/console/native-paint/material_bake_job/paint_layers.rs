//! Replay material brush histories and mix their premultiplied channels.

use super::mask_strokes::StrokeGeometry;
use crate::stroke_blocks::decode_strokes;
use crate::uv_selection::SelectionShape;
use super::mask_surface::MaskSurfaces;
use super::{channel_value, srgb, Layer, Result, TileCoordinates, ValueInput};
use crate::material_atlas::MaterialAtlas;
use crate::material_bake_output::CHANNELS;
use crate::material_mix::{PaintAnchors, WorkingPixel};
use crate::paint_batch::{Ink, PaintSamples, SparsePaint};
use crate::paint_sample::{transform_sparse_paint, PaintTransform};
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

#[derive(Default, Deserialize)]
#[serde(rename_all = "lowercase")]
enum Interpolation {
    Linear,
    #[default]
    Nearest,
}

#[derive(Deserialize)]
pub(super) struct Transform {
    #[serde(rename = "transformUV")]
    uv: UvTransform,
}

#[derive(Deserialize)]
struct UvTransform {
    rect: [f64; 4],
    offset: [f64; 2],
    scale: [f64; 2],
    angle: f64,
    pivot: Option<[f64; 2]>,
    #[serde(default)]
    copy: bool,
    #[serde(default)]
    interpolation: Interpolation,
    #[serde(flatten)]
    shape: SelectionShape,
}

impl UvTransform {
    fn apply(&self, paint: &mut SparsePaint, atlas: &MaterialAtlas) -> Result<()> {
        if self
            .scale
            .iter()
            .any(|axis| !(0.05..=8.0).contains(&axis.abs()))
        {
            return Err("选区变换缩放无效".into());
        }
        let side = atlas.side;
        let selection = self.shape.selection([side, side, side, side, 0, 0], self.rect, None)?;
        let [left, bottom, right, top] = self.rect;
        let pivot = self
            .pivot
            .unwrap_or([(left + right) / 2.0, (bottom + top) / 2.0]);
        let bounds = if selection.weighted() {
            [0.0, 0.0, 1.0, 1.0]
        } else {
            self.rect
        };
        let transform = PaintTransform::new(pivot, self.offset, self.scale, self.angle, bounds);
        transform_sparse_paint(
            paint,
            atlas.side,
            &atlas.allowed,
            &transform,
            selection.mask().as_ref(),
            selection.weighted(),
            matches!(self.interpolation, Interpolation::Linear),
            self.copy,
        );
        Ok(())
    }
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
        defaults: &Value,
    ) -> Result<Self> {
        let Self::Authored(strokes) = self else {
            unreachable!("paint is prepared once")
        };
        let mut paint = SparsePaint::default();
        let mut batch = Vec::with_capacity(8);
        for edit in strokes {
            let stroke = match edit {
                Edit::Stroke(stroke) => stroke,
                Edit::Clear(clear) => {
                    paint.replay(atlas.allowed.len(), &batch)?;
                    batch.clear();
                    let side = atlas.side;
                    let selection = clear.shape.selection([side, side, side, side, 0, 0], clear.clear_uv, None)?;
                    paint.clear(|id| selection.coverage(id as usize % side, id as usize / side));
                    continue;
                }
                Edit::Transform(transform) => {
                    paint.replay(atlas.allowed.len(), &batch)?;
                    batch.clear();
                    transform.uv.apply(&mut paint, atlas)?;
                    continue;
                }
            };
            let (ids, weights) = match stroke.geometry {
                StrokeGeometry::Uv(uv) => uv.samples(atlas)?,
                StrokeGeometry::Brush(brush) => surfaces.brush_samples(&brush, atlas)?,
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
                        .unwrap_or(&defaults[channel.name]["value"]);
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
            batch.push(PaintSamples {
                ids,
                weights,
                ink,
                erase: stroke.erase,
            });
            if batch.len() == 8 {
                paint.replay(atlas.allowed.len(), &batch)?;
                batch.clear();
            }
        }
        paint.replay(atlas.allowed.len(), &batch)?;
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
        let uv: Vec<_> = ids.iter().map(|&id| tile.uv[id as usize]).collect();
        let weights = layer.weights(tile, &ids, &uv)?;
        let mut anchors = PaintAnchors {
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
            if channel.samples == 3 {
                fill.blend.apply_stroke::<3>(
                    result,
                    written,
                    &ids,
                    &weights,
                    alpha,
                    values,
                    &mut anchors,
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
                );
            }
        }
        if layer.anchor_channels != 0 {
            tile.anchors.borrow_mut().insert(layer.id.clone(), anchors);
        }
        Ok(())
    }
}
