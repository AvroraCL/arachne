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

type BrushBand = ([usize; 4], std::ops::Range<usize>);

// A thin diagonal path can span most of the atlas while touching few pixels.
// Bound each row band by the dabs that reach it. Material dabs are authored
// explicitly (no interpolated spacing or scatter), so disjoint bands can use
// slices of the original sequence and emit directly in ascending pixel order.
fn brush_bands(
    side: usize,
    bounds: [usize; 4],
    points: &[[f64; 3]],
    radius: f64,
) -> Option<Vec<BrushBand>> {
    const ROWS: usize = 64;
    let [top, bottom, left, right] = bounds;
    let grid = side as f64;
    // Leave larger dabs on the original, potentially GPU-backed path.
    if radius * grid >= 16. || points.len() < 2 || bottom.saturating_sub(top) <= ROWS || right <= left
        || (bottom - top) * (right - left) < 128 * 1024
    {
        return None;
    }
    let mut bands = Vec::with_capacity((bottom - top).div_ceil(ROWS));
    for y in (top..bottom).step_by(ROWS) {
        bands.push(([y, (y + ROWS).min(bottom), right, left], 0..0));
    }
    for (i, &[u, v, pressure]) in points.iter().enumerate() {
        if pressure == 0. { continue; }
        let y0 = (((1. - v - radius) * grid).floor() as usize).max(top);
        let y1 = (((1. - v + radius) * grid).ceil() as usize).min(bottom);
        let x0 = (((u - radius) * grid).floor() as usize).max(left);
        let x1 = (((u + radius) * grid).ceil() as usize).min(right);
        if x0 >= x1 || y0 >= y1 { continue; }
        let range = (y0 - top) / ROWS..(y1 - top).div_ceil(ROWS);
        for (rect, indices) in &mut bands[range] {
            rect[2] = rect[2].min(x0);
            rect[3] = rect[3].max(x1);
            if indices.end == 0 { indices.start = i; }
            indices.end = i + 1;
        }
    }
    bands.retain(|(_, points)| !points.is_empty());
    if bands.len() < 2 { return None; }
    let mut area = 0;
    let (mut x0, mut x1) = (right, left);
    for &([y0, y1, l, r], ref points) in &bands {
        x0 = x0.min(l);
        x1 = x1.max(r);
        // Penalize repeated scans of paths that double back many times.
        area += (r - l) * (y1 - y0) + points.len() * 16;
    }
    let height = bands.last()?.0[1] - bands.first()?.0[0];
    (area * 2 < height * (x1 - x0)).then_some(bands)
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
            let samples = |bounds, points: &[[f64; 3]]| {
                let Some((frame, tile)) = rasterize_material_uv_brush(
                    side,
                    bounds,
                    points,
                    radius,
                    hardness,
                    self.opacity,
                ) else {
                    return (Vec::new(), Vec::new());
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
            if let Some(bands) = brush_bands(side, selection.bounds, &points, radius) {
                let (mut ids, mut weights) = (Vec::new(), Vec::new());
                for (bounds, range) in bands {
                    let (rows, alpha) = samples(bounds, &points[range]);
                    ids.extend(rows);
                    weights.extend(alpha);
                }
                (ids, weights)
            } else {
                samples(selection.bounds, &points)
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
    if changes.is_empty() {
        let regions = strokes.iter().map(|stroke| match &stroke.geometry {
            StrokeGeometry::Region(region) => Some((region, stroke.value)),
            _ => None,
        });
        if let Some(pixels) = surfaces.local_regions(regions, atlas)? {
            return Ok(pixels);
        }
    }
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
    fn banded_brush_matches_full_tile_through_reversed_and_repeated_dabs() {
        let side = 1024;
        let bounds = [13, 917, 35, 997];
        let mut points: Vec<_> = (0..113).map(|i| {
            let t = i as f64 / 112.;
            [t, t + (t * 20.).cos() / 35., (i % 10) as f64 * 0.1]
        }).collect();
        points.extend_from_within(40..90);
        points.reverse();
        points.push([0.95, 0.01, 0.]);
        let radius = 7.5 / side as f64;
        let bands = brush_bands(side, bounds, &points, radius).unwrap();
        let render = |bounds, points: &[[f64; 3]]| {
            rasterize_material_uv_brush(side, bounds, points, radius, 0.4, 0.72).unwrap()
        };
        let mut expected = vec![0.; side * side];
        let mut actual = expected.clone();
        let copy = |out: &mut [f32], ([_, _, x, y, w, _], tile): ([usize; 6], Vec<f32>)| {
            for (i, row) in tile.chunks_exact(w).enumerate() {
                let start = (y + i) * side + x;
                out[start..start + w].copy_from_slice(row);
            }
        };
        copy(&mut expected, render(bounds, &points));
        for (rect, range) in bands {
            copy(&mut actual, render(rect, &points[range]));
        }
        assert_eq!(actual, expected);
        assert!(brush_bands(side, bounds, &points, 0.02).is_none());
        assert!(brush_bands(side, bounds, &points[..1], radius).is_none());
    }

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
