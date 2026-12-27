//! Sample authored drawing strokes on a full or cropped editing grid.

use super::Result;
use crate::brush::{
    arachne_emit_uv_brush_v1, rasterize_uv_brush, DabOptions, Image, ImageView, Stroke,
};
use crate::document_dimensions::EDITING_SIDE;
use crate::document_png::{arachne_decode_brush_png_v1, decode_selection_grid, open_raster};
use crate::uv_selection::{
    arachne_fill_uv_selection_v1, collect_samples, Selection, SelectionShape,
};
use indexmap::IndexMap;
use serde::{Deserialize, Deserializer};
use std::path::{Path, PathBuf};
use std::ptr::null;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct UvStroke {
    pub(super) opacity: f64,
    pub(super) rect: Option<[f64; 4]>,
    pub(super) clip: Option<[f64; 4]>,
    #[serde(flatten)]
    pub(super) selection: SelectionShape,
    #[serde(flatten)]
    path: Option<BrushPath>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct BrushPath {
    pub(super) radius: f64,
    hardness: f64,
    flow: Option<f64>,
    spacing: Option<f64>,
    pressure_mode: Option<PressureMode>,
    symmetry: Option<Symmetry>,
    #[serde(deserialize_with = "points")]
    pub(super) stamps: Vec<[f64; 3]>,
    #[serde(default)]
    breaks: Vec<usize>,
    #[serde(default)]
    tip: BrushTip,
}

#[derive(Deserialize)]
struct Symmetry {
    mode: String,
    center: [f64; 2],
    count: usize,
}

impl Symmetry {
    // Each reflected path starts a new subpath. This keeps pen pressure and
    // pen-up breaks intact and never draws a line between copies.
    fn expand(&self, path: &BrushPath) -> Result<(Vec<[f64; 3]>, Vec<usize>)> {
        let mut stamps = path.stamps.clone();
        let mut breaks = path.breaks.clone();
        let copies = match self.mode.as_str() {
            "x" | "y" => 2,
            "dual" => 4,
            "radial" if (2..=12).contains(&self.count) => self.count,
            _ => return Err("绘制对称轴无效".into()),
        };
        let [cx, cy] = self.center;
        for i in 1..copies {
            let (s, c) = (std::f64::consts::TAU * i as f64 / copies as f64).sin_cos();
            let start = stamps.len();
            breaks.push(start);
            breaks.extend(path.breaks.iter().map(|b| start + b));
            for &[x, y, p] in &path.stamps {
                let (x, y) = (x - cx, y - cy);
                let (dx, dy) = match self.mode.as_str() {
                    "radial" => (c * x - s * y, s * x + c * y),
                    "y" => (x, -y),
                    _ => (
                        if i & 1 != 0 { -x } else { x },
                        if i & 2 != 0 { -y } else { y },
                    ),
                };
                stamps.push([cx + dx, cy + dy, p]);
            }
        }
        Ok((stamps, breaks))
    }
}

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "lowercase")]
enum PressureMode {
    Size,
    Both,
}

fn points<'de, D: Deserializer<'de>>(data: D) -> std::result::Result<Vec<[f64; 3]>, D::Error> {
    // Most mouse samples omit pressure. Avoid buffering every point and
    // failing a three-item deserialization before trying the two-item case.
    fn unit() -> f64 {
        1.0
    }
    #[derive(Deserialize)]
    struct Point(f64, f64, #[serde(default = "unit")] f64);

    Ok(Vec::<Point>::deserialize(data)?
        .into_iter()
        .map(|Point(x, y, p)| [x, y, p])
        .collect())
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct BrushTip {
    angle: f64,
    roundness: f64,
    scatter: f64,
    grain: f64,
    seed: u32,
    tip_asset: Option<String>,
    texture_asset: Option<String>,
}

impl Default for BrushTip {
    fn default() -> Self {
        Self {
            angle: 0.0,
            roundness: 1.0,
            scatter: 0.0,
            grain: 0.0,
            seed: 0,
            tip_asset: None,
            texture_asset: None,
        }
    }
}

struct BrushImage {
    view: ImageView,
    pixels: Vec<f32>,
}

impl BrushImage {
    fn load(path: &Path, tip: bool) -> Result<Self> {
        let mut png = open_raster(path)?;
        let (width, height) = (png.info().width as usize, png.info().height as usize);
        if !(1..=1024).contains(&width) || !(1..=1024).contains(&height) {
            return Err("请选择不超过 1024 × 1024 的笔刷图片".into());
        }
        let count = width * height;
        let mut pixels = Vec::with_capacity(count);
        // The decoder writes exactly one coverage value for each verified PNG texel.
        unsafe {
            if arachne_decode_brush_png_v1(&mut png, tip, pixels.spare_capacity_mut().as_mut_ptr())
                != 1
            {
                return Err("笔刷 PNG 数据损坏，请重新导入图片".into());
            }
            pixels.set_len(count);
        }
        Ok(Self {
            view: ImageView { width, height },
            pixels,
        })
    }
}

pub(super) struct StrokeSources<'a> {
    assets: &'a IndexMap<String, PathBuf>,
    brushes: IndexMap<(String, bool), BrushImage>,
    coverage: Option<(String, [usize; 4], Vec<u8>)>,
    selection: Option<([usize; 4], [f64; 4], SelectionShape, Selection)>,
}

impl<'a> StrokeSources<'a> {
    pub(super) fn new(assets: &'a IndexMap<String, PathBuf>) -> Self {
        Self {
            assets,
            brushes: IndexMap::new(),
            coverage: None,
            selection: None,
        }
    }

    fn asset(&self, id: &str) -> Result<&'a Path> {
        self.assets
            .get(id)
            .map(PathBuf::as_path)
            .ok_or_else(|| format!("绘制图层缺少素材：{id}").into())
    }

    fn prepare_brush(&mut self, key: Option<&str>, tip: bool) -> Result<()> {
        if let Some(key) = key {
            let entry = (key.to_owned(), tip);
            if let Some(index) = self.brushes.get_index_of(&entry) {
                self.brushes.move_index(index, self.brushes.len() - 1);
            } else {
                // Keep the same bound as the document worker's brush image cache.
                if self.brushes.len() == 8 {
                    self.brushes.shift_remove_index(0);
                }
                self.brushes
                    .insert(entry, BrushImage::load(self.asset(key)?, tip)?);
            }
        }
        Ok(())
    }

    fn brush(&self, key: Option<&str>, tip: bool) -> Image<'_> {
        let empty = &ImageView {
            width: 0,
            height: 0,
        };
        key.and_then(|key| self.brushes.get(&(key.to_owned(), tip)))
            .map(|image| Image {
                view: &image.view,
                pixels: &image.pixels,
            })
            .unwrap_or(Image {
                view: empty,
                pixels: &[],
            })
    }

    pub(super) fn take_selection(
        &mut self,
        grid: [usize; 4],
        rect: [f64; 4],
        shape: &SelectionShape,
    ) -> Result<Selection> {
        self.selection(grid, rect, shape)?;
        Ok(self.selection.take().unwrap().3)
    }

    pub(super) fn selection(
        &mut self,
        grid: [usize; 4],
        rect: [f64; 4],
        shape: &SelectionShape,
    ) -> Result<&Selection> {
        if self
            .selection
            .as_ref()
            .is_none_or(|(g, r, cached, _)| *g != grid || *r != rect || cached != shape)
        {
            let [side, raster, ox, oy] = grid;
            let coverage = if let Some(key) = &shape.coverage {
                if self
                    .coverage
                    .as_ref()
                    .is_none_or(|(id, frame, _)| key != id || *frame != grid)
                {
                    let size = EDITING_SIDE as u32;
                    let crop = [
                        ox as u32,
                        (raster - oy - side) as u32,
                        side as u32,
                        side as u32,
                    ];
                    let mut bytes = vec![0; side * side];
                    if !decode_selection_grid(
                        &std::fs::read(self.asset(key)?)?,
                        size,
                        crop,
                        raster as u32,
                        &mut bytes,
                    )? {
                        return Err("选区覆盖图必须为 4K 灰度 PNG".into());
                    }
                    // Persisted selections are top-down PNGs. Stroke IDs count
                    // from the bottom of the authored document.
                    let (lower, upper) = bytes.split_at_mut(side * (side / 2));
                    for (row, opposite) in lower
                        .chunks_exact_mut(side)
                        .zip(upper.rchunks_exact_mut(side))
                    {
                        row.swap_with_slice(opposite);
                    }
                    self.coverage = Some((key.to_owned(), grid, bytes));
                }
                self.coverage.as_ref().map(|(_, _, bytes)| bytes.as_slice())
            } else {
                None
            };
            let selection =
                shape.selection([side, side, raster, raster, ox, oy], rect, coverage)?;
            self.selection = Some((grid, rect, shape.clone(), selection));
        }
        Ok(&self.selection.as_ref().unwrap().3)
    }
}

impl UvStroke {
    // Cache immutable point data only. Complex selection payloads have their
    // own lifetimes and can be larger than the stroke itself.
    pub(super) fn brush_bytes(&self) -> Option<usize> {
        let path = self.path.as_ref()?;
        if self.selection != SelectionShape::default() {
            return None;
        }
        Some(path.stamps.capacity() * size_of::<[f64; 3]>()
            + path.breaks.capacity() * size_of::<usize>()
            + path.tip.tip_asset.as_ref().map_or(0, String::capacity)
            + path.tip.texture_asset.as_ref().map_or(0, String::capacity)
            + path.symmetry.as_ref().map_or(0, |s| s.mode.capacity()))
    }

    pub(super) fn plain_rectangle(&self) -> Option<[f64; 4]> {
        self.rect
            .filter(|_| self.selection == SelectionShape::default())
    }

    pub(super) fn samples(
        &self,
        grid: [usize; 4],
        sources: &mut StrokeSources<'_>,
    ) -> Result<(Vec<i32>, Vec<f32>)> {
        self.sample(grid, sources, self.clip, &self.selection)
    }

    // Conservative bounds for rotated clone sources. The tip may be square
    // and scattered, and dabs interpolate between authored points. Symmetry
    // may place copies anywhere on the grid.
    pub(super) fn brush_bounds(&self) -> [f64; 4] {
        let full = [0., 0., 1., 1.];
        let Some(path) = &self.path else { return full };
        if self.rect.is_some() || path.symmetry.is_some() || path.stamps.is_empty() {
            return full;
        }
        let mut bounds = [1_f64, 1_f64, 0_f64, 0_f64];
        let r = path.radius * (std::f64::consts::SQRT_2 + path.tip.scatter) + 1. / EDITING_SIDE as f64;
        for &[x, y, _] in &path.stamps {
            bounds[0] = bounds[0].min(x - r);
            bounds[1] = bounds[1].min(y - r);
            bounds[2] = bounds[2].max(x + r);
            bounds[3] = bounds[3].max(y + r);
        }
        bounds
    }

    pub(super) fn brush_path(&self) -> Result<&BrushPath> {
        self.path
            .as_ref()
            .ok_or_else(|| "笔触缺少印章或半径".into())
    }

    pub(super) fn unclipped_samples(
        &self,
        grid: [usize; 4],
        sources: &mut StrokeSources<'_>,
    ) -> Result<(Vec<i32>, Vec<f32>)> {
        self.sample(grid, sources, None, &SelectionShape::default())
    }

    pub(super) fn clipped(&self) -> bool {
        self.clip.is_some() || self.selection != SelectionShape::default()
    }

    fn sample(
        &self,
        grid: [usize; 4],
        sources: &mut StrokeSources<'_>,
        clip: Option<[f64; 4]>,
        shape: &SelectionShape,
    ) -> Result<(Vec<i32>, Vec<f32>)> {
        let rect = self.rect.or(clip).unwrap_or([0.0, 0.0, 1.0, 1.0]);
        let [side, ..] = grid;
        if self.rect.is_some() {
            let selection = sources.selection(grid, rect, shape)?;
            return Ok(unsafe {
                collect_samples(|ids, weights, count| {
                    arachne_fill_uv_selection_v1(
                        side,
                        side,
                        &selection.window(),
                        null(),
                        selection.pixels(),
                        selection.weighted(),
                        self.opacity as f32,
                        ids,
                        weights,
                        count,
                    )
                })
            });
        }
        let path = self.brush_path()?;
        let tip = path.tip.tip_asset.as_deref();
        let texture = path
            .tip
            .texture_asset
            .as_deref()
            .filter(|_| path.tip.grain != 0.0);
        sources.prepare_brush(tip, true)?;
        sources.prepare_brush(texture, false)?;
        let path_options = Stroke {
            radius: path.radius,
            spacing: path.spacing.unwrap_or(0.0),
            scatter: path.tip.scatter,
            seed: path.tip.seed,
            pressure_mode: match path.pressure_mode {
                Some(PressureMode::Size) => 1,
                Some(PressureMode::Both) => 2,
                None => 0,
            },
        };
        if path.stamps.is_empty()
            || !(0.5 / 8192.0..=0.5).contains(&path.radius)
            || path.breaks.first() == Some(&0)
            || path
                .breaks
                .last()
                .is_some_and(|&last| last >= path.stamps.len())
            || path.breaks.windows(2).any(|pair| pair[0] >= pair[1])
            || path.flow.is_some() != path.spacing.is_some()
        {
            return Err("UV 笔触尺寸或断点无效".into());
        }
        let options = DabOptions {
            hardness: path.hardness,
            gain: path.flow.unwrap_or(self.opacity),
            angle: path.tip.angle,
            roundness: path.tip.roundness,
            grain: path.tip.grain,
        };
        let bounds = sources.selection(grid, rect, shape)?.bounds;
        let expanded = path
            .symmetry
            .as_ref()
            .map(|sym| sym.expand(path))
            .transpose()?;
        let (points, breaks) = expanded
            .as_ref()
            .map_or((&path.stamps, &path.breaks), |(p, b)| (p, b));
        let Some((frame, tile)) = rasterize_uv_brush(
            grid,
            bounds,
            points,
            &path_options,
            breaks,
            &options,
            &sources.brush(tip, true),
            &sources.brush(texture, false),
        ) else {
            return Ok((Vec::new(), Vec::new()));
        };
        let selection = sources.selection(grid, rect, shape)?;
        let opacity = path.flow.map_or(1.0, |_| self.opacity) as f32;
        Ok(unsafe {
            collect_samples(|ids, weights, count| {
                arachne_emit_uv_brush_v1(
                    &frame,
                    tile.as_ptr(),
                    null(),
                    selection.pixels(),
                    &selection.window(),
                    selection.weighted(),
                    opacity,
                    ids,
                    weights,
                    count,
                )
            })
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn mixed_pressure_mouse_and_tablet_points_share_one_decoder() {
        #[derive(Deserialize)]
        struct Trail {
            #[serde(deserialize_with = "points")]
            stamps: Vec<[f64; 3]>,
        }

        let json = r#"{"stamps":[[0.5,0.1],[0.2,0.9,0],[0.8,0.4,0.75]]}"#;
        let expected = [[0.5, 0.1, 1.0], [0.2, 0.9, 0.0], [0.8, 0.4, 0.75]];
        let parsed: Trail = serde_json::from_str(json).unwrap();
        assert_eq!(parsed.stamps, expected);
        let raw = serde_json::from_str::<serde_json::Value>(json).unwrap();
        assert_eq!(Trail::deserialize(&raw).unwrap().stamps, expected);
        for invalid in ["[1]", "[0,1,null]", "[0,1,0.7,1]", "[false,0]"] {
            let json = format!(r#"{{"stamps":[{invalid}]}}"#);
            assert!(serde_json::from_str::<Trail>(&json).is_err());
        }
    }
}
