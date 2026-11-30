//! Replay authored UV strokes and surface region fills on the registered atlas.

use super::mask_brush::BrushStroke;
use super::mask_surface::{MaskSurfaces, RegionStroke};
use super::Result;
use crate::brush::{arachne_emit_uv_brush_v1, rasterize_material_uv_brush};
use crate::mask_replay::{MaskHistory, MaskPixels};
use crate::material_atlas::MaterialAtlas;
use crate::stroke_blocks::decode;
use crate::uv_selection::{
    arachne_fill_uv_selection_v1, arachne_prepare_uv_selection_v1, arachne_uv_selection_bounds_v1,
    UvMask,
};
use serde::Deserialize;
use serde_json::Value;
use std::mem::MaybeUninit;
use std::ptr::{null, null_mut};

type Point = [f64; 2];

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Block {
    stroke_block: String,
    count: usize,
    #[serde(default)]
    inverted: bool,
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

#[derive(Deserialize)]
pub(super) struct SelectionShape {
    polygon: Option<Vec<Point>>,
    #[serde(default)]
    regions: Vec<Vec<Vec<Point>>>,
    #[serde(default)]
    feather: f64,
}

pub(super) struct Selection {
    bounds: [usize; 4],
    pixels: Option<Vec<u8>>,
    weighted: bool,
}

impl Selection {
    pub(super) fn mask(&self) -> Option<UvMask<'_>> {
        self.pixels
            .as_deref()
            .map(|bytes| UvMask::new(bytes, self.window()))
    }

    pub(super) fn weighted(&self) -> bool {
        self.weighted
    }

    pub(super) fn coverage(&self, x: usize, y: usize) -> f32 {
        let [top, bottom, left, right] = self.bounds;
        if !(left..right).contains(&x) || !(top..bottom).contains(&y) {
            return 0.0;
        }
        let pixel = self
            .pixels
            .as_ref()
            .map_or(255, |pixels| pixels[(y - top) * (right - left) + x - left]);
        if self.weighted {
            (f64::from(pixel) / 255.0) as f32
        } else if pixel != 0 {
            1.0
        } else {
            0.0
        }
    }

    fn window(&self) -> [usize; 4] {
        let [y0, y1, x0, x1] = self.bounds;
        [x0, x1, y0, y1]
    }

    fn pixels(&self) -> *const u8 {
        self.pixels
            .as_ref()
            .map_or(null(), |pixels| pixels.as_ptr())
    }
}

impl SelectionShape {
    pub(super) fn selection(&self, side: usize, rect: [f64; 4]) -> Result<Selection> {
        if rect[0] > rect[2] || rect[1] > rect[3] || !(0.0..=256.0).contains(&self.feather) {
            return Err("选区边界或羽化半径无效".into());
        }
        let frame = [side, side, side, side, 0, 0];
        let mut bounds = [[0; 4]; 2];
        arachne_uv_selection_bounds_v1(&frame, &rect, self.feather, &mut bounds);
        let weighted = self.feather > 0.0;
        let shaped = weighted || self.polygon.is_some() || !self.regions.is_empty();
        let pixels = if shaped {
            let mut points = Vec::new();
            let mut rings = vec![0];
            let mut groups = vec![0];
            if let Some(polygon) = &self.polygon {
                if polygon.len() < 3 || !self.regions.is_empty() {
                    return Err("选区轮廓无效".into());
                }
                points.extend_from_slice(polygon);
                rings.push(points.len());
                groups.push(1);
            } else {
                for region in &self.regions {
                    if region.is_empty() || region.iter().any(|ring| ring.len() < 3) {
                        return Err("选区轮廓无效".into());
                    }
                    for ring in region {
                        points.extend_from_slice(ring);
                        rings.push(points.len());
                    }
                    groups.push(rings.len() - 1);
                }
            }
            let [top, bottom, left, right] = bounds[1];
            let mut pixels = vec![0; (bottom - top) * (right - left)];
            // The coordinates, offsets and output tile are owned by this call.
            unsafe {
                arachne_prepare_uv_selection_v1(
                    &frame,
                    &bounds,
                    self.feather,
                    null(),
                    0,
                    if weighted { 255 } else { 1 },
                    points.as_ptr(),
                    points.len(),
                    rings.as_ptr(),
                    rings.len() - 1,
                    groups.as_ptr(),
                    groups.len() - 1,
                    pixels.as_mut_ptr(),
                );
            }
            Some(pixels)
        } else {
            None
        };
        Ok(Selection {
            bounds: bounds[1],
            pixels,
            weighted,
        })
    }
}

impl Stroke {
    pub(super) fn samples(&self, atlas: &MaterialAtlas) -> Result<(Vec<i32>, Vec<f32>)> {
        if !self.uv {
            return Err("原生蒙版烘焙暂不支持三维表面笔触".into());
        }
        let side = atlas.side;
        let rect = self.rect.or(self.clip).unwrap_or([0.0, 0.0, 1.0, 1.0]);
        let selection = self.shape.selection(side, rect)?;
        let result = if self.rect.is_some() {
            samples(|ids, weights, count| unsafe {
                arachne_fill_uv_selection_v1(
                    side,
                    side,
                    &selection.window(),
                    atlas.allowed.as_ptr(),
                    selection.pixels(),
                    selection.weighted,
                    self.opacity as f32,
                    ids,
                    weights,
                    count,
                )
            })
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
            samples(|ids, weights, count| unsafe {
                arachne_emit_uv_brush_v1(
                    &frame,
                    tile.as_ptr(),
                    atlas.allowed.as_ptr(),
                    selection.pixels(),
                    &selection.window(),
                    selection.weighted,
                    1.0,
                    ids,
                    weights,
                    count,
                )
            })
        };
        Ok(result)
    }
}

fn samples(
    emit: impl Fn(*mut MaybeUninit<i32>, *mut MaybeUninit<f32>, usize) -> usize,
) -> (Vec<i32>, Vec<f32>) {
    let count = emit(null_mut(), null_mut(), 0);
    let mut ids = Vec::with_capacity(count);
    let mut weights = Vec::with_capacity(count);
    if count != 0 {
        let written = emit(
            ids.spare_capacity_mut().as_mut_ptr(),
            weights.spare_capacity_mut().as_mut_ptr(),
            count,
        );
        assert_eq!(written, count);
        // The count and write pass see identical immutable pixels.
        unsafe {
            ids.set_len(written);
            weights.set_len(written);
        }
    }
    (ids, weights)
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

pub(super) fn decode_strokes<T: serde::de::DeserializeOwned>(
    strokes: Vec<Value>,
) -> Result<Vec<T>> {
    let mut result = Vec::new();
    for item in strokes {
        if item.get("strokeBlock").is_some() {
            let block: Block = serde_json::from_value(item)?;
            let json = decode(block.stroke_block.as_bytes(), block.count, block.inverted)
                .ok_or("无法读取压实蒙版笔触")?;
            result.extend(serde_json::from_slice::<Vec<T>>(&json)?);
        } else {
            result.push(serde_json::from_value(item)?);
        }
    }
    Ok(result)
}

pub(super) fn replay(
    strokes: Vec<MaskStroke>,
    atlas: &MaterialAtlas,
    surfaces: &mut MaskSurfaces<'_>,
) -> Result<MaskPixels> {
    let mut history = MaskHistory::new(atlas.allowed.len());
    for stroke in strokes {
        let samples = match stroke.geometry {
            StrokeGeometry::Region(region) => {
                surfaces.append_region(&region, stroke.value, atlas, &mut history)?;
                continue;
            }
            StrokeGeometry::Uv(uv) => uv.samples(atlas)?,
            StrokeGeometry::Brush(brush) => surfaces.brush_samples(&brush, atlas)?,
        };
        history.append(samples.0, samples.1, stroke.value);
    }
    history
        .finish()
        .ok_or_else(|| "蒙版笔触像素超出画布".into())
}
