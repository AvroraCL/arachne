//! Replay authored UV strokes and surface region fills on the registered atlas.

use super::mask_brush::BrushStroke;
use super::mask_surface::{MaskSurfaces, RegionStroke};
use super::uv_transfer::Lookup;
use super::Result;
use crate::brush::{arachne_emit_uv_brush_v1, rasterize_material_uv_brush};
use crate::mask_replay::{MaskHistory, MaskPixels};
use crate::material_atlas::MaterialAtlas;
use crate::uv_selection::{arachne_fill_uv_selection_v1, collect_samples, SelectionShape};
use serde::Deserialize;
use std::sync::Arc;

// A single, unfeathered UV fill has constant opacity and ink. Keep its original
// bounds instead of allocating several full-atlas buffers for each layer.
pub(super) struct Rectangle {
    bounds: [usize; 4],
    opacity: f32,
    ink: f32,
}

impl Rectangle {
    pub(super) fn single(strokes: &[MaskStroke], side: usize) -> Result<Option<Self>> {
        let [MaskStroke {
            value,
            geometry: StrokeGeometry::Uv(stroke),
        }] = strokes
        else {
            return Ok(None);
        };
        let Some(rect) = stroke.rect else {
            return Ok(None);
        };
        if !stroke.uv || stroke.shape != SelectionShape::default() {
            return Ok(None);
        }
        let selection = stroke
            .shape
            .selection([side, side, side, side, 0, 0], rect, None)?;
        let opacity = stroke.opacity as f32;
        Ok(Some(Self {
            bounds: selection.bounds,
            opacity,
            ink: *value * opacity,
        }))
    }

    pub(super) fn for_each_span(
        &self, side: usize, start: usize, count: usize,
        mut apply: impl FnMut(std::ops::Range<usize>, f32),
    ) {
        let [top, bottom, left, right] = self.bounds;
        let end = start + count;
        for row in top.max(start / side)..bottom.min(end.div_ceil(side)) {
            let from = (row * side + left).max(start);
            let to = (row * side + right).min(end);
            if from < to {
                apply(from - start..to - start, self.ink);
            }
        }
    }

    pub(super) fn coverage(&self, xy: &[[u16; 2]], ids: &[isize], base: f32) -> Vec<f32> {
        let [top, bottom, left, right] = self.bounds;
        let covered = base * (1. - self.opacity) + self.ink;
        ids.iter()
            .map(|&id| {
                let [x, y] = xy[id as usize];
                if (left..right).contains(&(x as usize)) && (top..bottom).contains(&(y as usize)) {
                    covered
                } else {
                    base
                }
            })
            .collect()
    }
}

// Layers usually share the same layout history. Resolve the original texel once
// per tile, preserving nearest-neighbour rounding at *every* edit boundary.
#[derive(Default)]
pub(super) struct TileCoordinates {
    maps: Vec<Arc<Lookup>>,
    cells: Vec<[u16; 2]>,
}

impl TileCoordinates {
    // Prepopulate the untransformed layout for a non-contiguous batch.
    pub(super) fn selected(side: usize, indices: &[usize], allowed: &[u8]) -> Self {
        let cells = indices.iter().zip(allowed).map(|(&i, &ok)| {
            if ok == 0 { [u16::MAX; 2] } else { [(i % side) as u16, (i / side) as u16] }
        }).collect();
        Self { maps: Vec::new(), cells }
    }

    pub(super) fn coordinates(
        &mut self,
        side: usize,
        start: usize,
        allowed: &[u8],
        changes: &[(usize, Arc<Lookup>)],
    ) -> &[[u16; 2]] {
        if !self.cells.is_empty()
            && self.maps.len() == changes.len()
            && self
                .maps
                .iter()
                .zip(changes)
                .all(|(old, (_, map))| Arc::ptr_eq(old, map))
        {
            return &self.cells;
        }
        self.maps.clear();
        self.maps
            .extend(changes.iter().map(|(_, map)| Arc::clone(map)));
        self.cells.clear();
        self.cells
            .extend(allowed.iter().enumerate().map(|(offset, &ok)| {
                if ok == 0 {
                    return [u16::MAX; 2];
                }
                let mut source = start + offset;
                for map in self.maps.iter().rev() {
                    let Some(id) = map.source(source) else {
                        return [u16::MAX; 2];
                    };
                    source = id;
                }
                [(source % side) as u16, (source / side) as u16]
            }));
        &self.cells
    }
}

#[derive(Deserialize)]
pub(super) struct MaskStroke {
    value: f32,
    #[serde(flatten)]
    geometry: StrokeGeometry,
}

#[derive(Deserialize)]
#[serde(untagged)]
pub(super) enum StrokeGeometry {
    Region(RegionStroke),
    Uv(Stroke),
    Brush(BrushStroke),
}

#[derive(Deserialize)]
pub(super) struct Stroke {
    uv: bool,
    opacity: f64,
    rect: Option<[f64; 4]>,
    clip: Option<[f64; 4]>,
    radius: Option<f64>,
    hardness: Option<f64>,
    #[serde(default)]
    stamps: Vec<Vec<f64>>,
    #[serde(flatten)]
    shape: SelectionShape,
}

impl Stroke {
    pub(super) fn samples(
        &self,
        atlas: &MaterialAtlas,
        allowed: &[u8],
    ) -> Result<(Vec<i32>, Vec<f32>)> {
        if !self.uv {
            return Err("原生蒙版烘焙暂不支持三维表面笔触".into());
        }
        let side = atlas.side;
        let rect = self.rect.or(self.clip).unwrap_or([0.0, 0.0, 1.0, 1.0]);
        let selection = self
            .shape
            .selection([side, side, side, side, 0, 0], rect, None)?;
        let result = if self.rect.is_some() {
            // The emitter reads immutable coverage in both passes.
            unsafe {
                collect_samples(|ids, weights, count| {
                    arachne_fill_uv_selection_v1(
                        side,
                        side,
                        &selection.window(),
                        allowed.as_ptr(),
                        selection.pixels(),
                        selection.weighted(),
                        self.opacity as f32,
                        ids,
                        weights,
                        count,
                    )
                })
            }
        } else {
            let points: Vec<_> = self
                .stamps
                .iter()
                .map(|stamp| match stamp.as_slice() {
                    &[u, v] => Ok([u, v, 1.0]),
                    &[u, v, pressure] => Ok([u, v, pressure]),
                    _ => Err("UV 笔触坐标无效"),
                })
                .collect::<std::result::Result<_, _>>()?;
            let radius = self.radius.ok_or("UV 笔触缺少半径")?;
            let hardness = self.hardness.ok_or("UV 笔触缺少硬度")?;
            if points.is_empty() || !(1.0 / 4096.0..=0.125).contains(&radius) {
                return Err("UV 笔触尺寸无效".into());
            }
            let Some((frame, tile)) = rasterize_material_uv_brush(
                side,
                selection.bounds,
                &points,
                radius,
                hardness,
                self.opacity,
            ) else {
                return Ok((Vec::new(), Vec::new()));
            };
            // The emitter reads immutable coverage in both passes.
            unsafe {
                collect_samples(|ids, weights, count| {
                    arachne_emit_uv_brush_v1(
                        &frame,
                        tile.as_ptr(),
                        allowed.as_ptr(),
                        selection.pixels(),
                        &selection.window(),
                        selection.weighted(),
                        1.0,
                        ids,
                        weights,
                        count,
                    )
                })
            }
        };
        Ok(result)
    }
}

impl MaskStroke {
    pub(super) fn needs_mesh(&self, current: &str) -> bool {
        self.geometry.needs_mesh(current)
    }
}

impl StrokeGeometry {
    pub(super) fn needs_mesh(&self, current: &str) -> bool {
        let binding = match self {
            Self::Region(stroke) => &stroke.surface_binding,
            Self::Brush(stroke) => &stroke.surface_binding,
            Self::Uv(_) => return false,
        };
        binding.as_deref().is_none_or(|key| key == current)
    }
}

pub(super) fn replay(
    strokes: Vec<MaskStroke>,
    atlas: &MaterialAtlas,
    surfaces: &mut MaskSurfaces<'_>,
    changes: &[(usize, Arc<Lookup>)],
) -> Result<MaskPixels> {
    let mut history = MaskHistory::new(atlas.allowed.len());
    let full = if changes.is_empty() {
        Vec::new()
    } else {
        vec![1; atlas.allowed.len()]
    };
    let count = strokes.len();
    let mut moves = changes.iter().filter(|(n, _)| *n <= count).peekable();
    for (index, stroke) in strokes.into_iter().map(Some).chain([None]).enumerate() {
        if moves.peek().is_some_and(|(n, _)| *n == index) {
            let mut pixels = history.finish().ok_or("无法转移蒙版笔触")?;
            while let Some((_, map)) = moves.next_if(|(n, _)| *n == index) {
                let target = if moves.peek().is_some() {
                    &full
                } else {
                    &atlas.allowed
                };
                pixels = pixels.transfer(|ids| map.sparse(ids, target));
            }
            if stroke.is_none() {
                return Ok(pixels);
            }
            history = MaskHistory::resume(atlas.allowed.len(), pixels);
        }
        let Some(stroke) = stroke else { break };
        let allowed = if moves.peek().is_some() {
            &full
        } else {
            &atlas.allowed
        };
        let samples = match stroke.geometry {
            StrokeGeometry::Region(region) => {
                surfaces.append_region(&region, stroke.value, atlas, &mut history, allowed)?;
                continue;
            }
            StrokeGeometry::Uv(uv) => uv.samples(atlas, allowed)?,
            StrokeGeometry::Brush(brush) => surfaces.brush_samples(&brush, atlas, allowed)?,
        };
        history.append(samples.0, samples.1, stroke.value);
    }
    history
        .finish()
        .ok_or_else(|| "蒙版笔触像素超出画布".into())
}

#[cfg(test)]
mod span_tests {
    use super::*;

    #[test]
    fn clipped_rectangle_matches_full_coverage_in_partial_rows() {
        let rect = Rectangle { bounds: [1, 5, 2, 6], opacity: 0.25, ink: 0.125 };
        let side = 7;
        for start in 0..side * side {
            let n = (side * side - start).min(19);
            let allowed: Vec<_> = (start..start+n).map(|i| u8::from(i % 3 != 1)).collect();
            let ids: Vec<_> = (0..n as isize).collect();
            let mut cache = TileCoordinates::default();
            let xy = cache.coordinates(side, start, &allowed, &[]);
            let mut actual = vec![0.; n];
            rect.for_each_span(side, start, n, |span, ink| {
                for i in span {
                    if allowed[i] != 0 { actual[i] = ink; }
                }
            });
            assert_eq!(actual, rect.coverage(xy, &ids, 0.));
        }
    }
}
