//! Bake material fills, decals and their masked folders in Rust.
mod decal;
mod documents;
mod mask_brush;
mod mask_strokes;
mod mask_surface;
mod paint_layers;
mod uv_transfer;

use self::decal::Decal;
use self::documents::{DocumentImage, DocumentRasters, PreviewDocument};
use self::mask_strokes::MaskStroke;
use self::mask_surface::MaskSurfaces;
use self::paint_layers::PaintLayer;
use crate::fill_frames::{RegisteredFillFrames, Request as FillFramesRequest};
use crate::fill_projection::{finish_coverage, finish_normals, Samples};
use crate::fill_tile::{AxisSamples, ProjectedTile, ProjectionSettings};
use crate::mask_replay::MaskPixels;
use crate::material_atlas::{AtlasDetail, FixedTop, MaterialAtlas};
use crate::material_bake_output::{write_bake, Channel, Config, Inputs, Pixel, CHANNELS};
use crate::material_cache::{MaterialImage, MaterialImageCache};
use crate::material_eval::BakeGraph;
use crate::material_mask_stack::{bake_creases, MaskPlan, PreviewMasks};
use crate::material_mesh::MaterialMesh;
use crate::material_mix::{finish_live, pack_bake_pixels, pack_material_pixels, FillBlend, FillSamples, PaintAnchors, WorkingPixel};
use crate::material_stack::{plan_material, ANCHOR_INPUT, GROUP, INSPECT_GROUP, INSPECT_MASK, SKIP};
use crate::live_inputs::{LiveFiles, PreviewJob};
use crate::preview_wire::write_live_reply;
use crate::sampling::{sample_material_decal, sample_material_fill, DocumentSamples, MaterialUv};
use crate::transfer::decode_srgb64;
use crate::uv_gutter::extend_bake_gutter;
use indexmap::IndexMap;
use serde::Deserialize;
use serde_json::Value;
use std::cell::RefCell;
use std::collections::HashMap;
use std::fs::File;
use std::io::{BufRead, BufReader, Read, Write};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;

mod direct_coverage;
mod offline_preview;
pub use offline_preview::{preview_cached_material, OfflinePreviews};

#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Source {
    cache_run: PathBuf,
    bundle: PathBuf,
    material: String,
    format: Option<String>,
    review_source: Option<PathBuf>,
    #[serde(default)]
    preserved_surface: bool,
}

#[derive(Deserialize)]
struct SurfaceSource {
    source: Source,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Paint {
    #[serde(default)]
    uv_transfers: Vec<uv_transfer::LayoutChange>,
    base: Value,
    #[serde(default)]
    base_channels: Value,
    layers: Vec<Value>,
    #[serde(default)]
    image_documents: HashMap<String, Value>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Job {
    source: Source,
    paint: Paint,
    assets: IndexMap<String, PathBuf>,
    material_plan: Option<Value>,
    #[serde(default)]
    fill_material_plans: HashMap<String, Value>,
    #[serde(default)]
    surface_sources: HashMap<String, SurfaceSource>,
    #[serde(default)]
    render_view: bool,
    out: PathBuf,
    #[serde(flatten)]
    inputs: Inputs,
}

#[derive(Clone, Copy)]
enum ValueInput {
    Srgb([u8; 3]),
    Normal([u8; 3]),
    Scalar(f64),
}

fn channel_value(channel: &Channel, value: &Value) -> Result<ValueInput> {
    if channel.samples == 1 {
        return Ok(ValueInput::Scalar(
            value.as_f64().ok_or("材质通道数值无效")?,
        ));
    }
    let rgb = value
        .as_str()
        .and_then(|value| value.strip_prefix('#'))
        .filter(|rgb| rgb.len() == 6 && rgb.is_ascii())
        .ok_or("材质通道颜色无效")?;
    let pixel = [
        u8::from_str_radix(&rgb[..2], 16)?,
        u8::from_str_radix(&rgb[2..4], 16)?,
        u8::from_str_radix(&rgb[4..], 16)?,
    ];
    Ok(if channel.name == "normal" {
        ValueInput::Normal(pixel)
    } else {
        ValueInput::Srgb(pixel)
    })
}

fn srgb(pixel: [u8; 3]) -> [f64; 3] {
    pixel.map(|byte| decode_srgb64(f64::from(byte) / 255.0))
}

impl ValueInput {
    fn store_base(self, linear: &mut [f32], encoded: &mut [u8]) {
        match self {
            Self::Srgb(pixel) => {
                encoded.copy_from_slice(&pixel);
                linear.copy_from_slice(&srgb(pixel).map(|v| v as f32));
            }
            Self::Normal(pixel) => {
                encoded.copy_from_slice(&pixel);
                linear.copy_from_slice(&pixel.map(|v| f32::from(v) / 255.0));
            }
            Self::Scalar(value) => {
                encoded[0] = (value * 255.0).round_ties_even() as u8;
                linear[0] = value as f32;
            }
        }
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Tiling {
    #[serde(rename = "repeat")]
    repeat_x: f64,
    repeat_y: Option<f64>,
    offset_x: f64,
    offset_y: f64,
    rotation: f64,
}

impl Tiling {
    fn transform(&self, [u, v]: [f64; 2], [cos, sin]: [f64; 2]) -> [f64; 2] {
        let x = u - 0.5;
        let y = v - 0.5;
        [
            (x * cos + y * sin) * self.repeat_x + 0.5 + self.offset_x,
            (-x * sin + y * cos) * self.repeat_y.unwrap_or(self.repeat_x) + 0.5 + self.offset_y,
        ]
    }

    fn rotation(&self) -> [f64; 2] {
        let (sin, cos) = self.rotation.to_radians().sin_cos();
        [cos, sin]
    }
}

struct Layer {
    layout: uv_transfer::Binding,
    id: String,
    anchor_channels: u8,
    input_only: bool,
    inspection: bool,
    groups: Vec<usize>,
    opacity: f64,
    mask: Option<Arc<MaterialImage>>,
    mask_plan: MaskPlan,
    mask_strokes: Option<MaskStrokes>,
    paint: Option<PaintLayer>,
    tiling: Option<Tiling>,
    graph: Option<Arc<BakeGraph>>,
    projection: Option<ProjectionSettings>,
    decal: Option<Decal>,
    channels: Vec<Fill>,
}

enum MaskStrokes {
    Authored(Vec<MaskStroke>),
    Rectangle(mask_strokes::Rectangle),
    Sampled(MaskPixels),
}

struct Fill {
    index: usize,
    constant: ValueInput,
    texture: Option<Arc<MaterialImage>>,
    document: Option<DocumentImage>,
    blend: FillBlend,
}

fn sample<const C: usize>(
    image: &MaterialImage,
    uv: &[[f64; 2]],
    repeat: bool,
    srgb: bool,
) -> Result<Vec<[f64; C]>> {
    let (bytes, size) = image.bytes();
    sample_material_fill(bytes, size, uv, repeat, srgb).ok_or_else(|| "材质贴图坐标无效".into())
}

struct TileCoordinates<'a> {
    side: usize,
    uv: &'a [[f64; 2]],
    ids: &'a [isize],
    texels: &'a [i64],
    surface: Option<&'a ProjectionScene>,
    start: usize,
    mask_coordinates: RefCell<mask_strokes::TileCoordinates>,
    anchors: RefCell<HashMap<String, PaintAnchors>>,
}

struct ProjectionScene {
    atlas: Arc<MaterialAtlas>,
    mesh: Option<Arc<MaterialMesh>>,
    frames: Option<RegisteredFillFrames>,
    mask_angles: Vec<[f32; 3]>,
    mask_cache: Mutex<PreviewMasks>,
    references: HashMap<String, FixedTop>,
}

#[derive(PartialEq, Eq, Hash)]
struct AtlasKey {
    cache: PathBuf,
    bundle: PathBuf,
    material: String,
    step: usize,
    detail: AtlasDetail,
}

struct PreviewResources {
    atlases: IndexMap<AtlasKey, Arc<MaterialAtlas>>,
    meshes: IndexMap<(PathBuf, PathBuf), Arc<MaterialMesh>>,
    images: MaterialImageCache,
    document: Option<PreviewDocument>,
}

impl PreviewResources {
    fn new() -> Self {
        Self {
            atlases: IndexMap::new(), meshes: IndexMap::new(),
            images: MaterialImageCache::preview_cache(), document: None,
        }
    }

    fn atlas(&mut self, source: &Source, step: usize, detail: AtlasDetail) -> Result<Arc<MaterialAtlas>> {
        let key = AtlasKey { cache: source.cache_run.clone(), bundle: source.bundle.clone(),
            material: source.material.clone(), step, detail };
        if let Some(atlas) = self.atlases.shift_remove(&key) {
            self.atlases.insert(key, Arc::clone(&atlas));
            return Ok(atlas);
        }
        let atlas = Arc::new(MaterialAtlas::bake_surface(
            key.cache.clone(), key.bundle.clone(), key.material.clone(), step, detail,
        )?);
        if self.atlases.len() == 2 {
            self.atlases.shift_remove_index(0);
        }
        self.atlases.insert(key, Arc::clone(&atlas));
        Ok(atlas)
    }

    fn mesh(&mut self, source: &Source) -> Result<Arc<MaterialMesh>> {
        let key = (source.bundle.clone(), source.cache_run.join("mapping/faces.npz"));
        if let Some(mesh) = self.meshes.shift_remove(&key) {
            self.meshes.insert(key, Arc::clone(&mesh));
            return Ok(mesh);
        }
        let mesh = Arc::new(MaterialMesh::load(&key.0, &key.1)?);
        if self.meshes.len() == 2 {
            self.meshes.shift_remove_index(0);
        }
        self.meshes.insert(key, Arc::clone(&mesh));
        Ok(mesh)
    }
}

enum MaskCoverage {
    Constant(f32),
    Narrow(Vec<f32>),
    Wide(Vec<[f64; 1]>),
}

impl MaskCoverage {
    fn at(&self, index: usize) -> f64 {
        match self {
            Self::Constant(value) => f64::from(*value),
            Self::Narrow(rows) => f64::from(rows[index]),
            Self::Wide(rows) => rows[index][0],
        }
    }
}

enum ProjectedChannel {
    Scalar(ProjectedSamples<1>),
    Color(ProjectedSamples<3>),
}

struct ProjectedSamples<const C: usize> {
    values: Vec<[f32; C]>,
    coverage: Option<Vec<f32>>,
}

impl<const C: usize> ProjectedSamples<C> {
    fn new(rows: usize, document_alpha: bool) -> Self {
        Self {
            values: vec![[0.0; C]; rows],
            coverage: document_alpha.then(|| vec![0.0; rows]),
        }
    }

    fn add(
        &mut self,
        fill: &Fill,
        tile: &ProjectedTile,
        axis: usize,
        samples: &AxisSamples,
        graph: Option<&[WorkingPixel]>,
        image_uv: &[[f64; 2]],
    ) -> Result<()> {
        let normal = matches!(fill.constant, ValueInput::Normal(_));
        if let Some(graph) = graph {
            let column = fill.blend.column;
            let field: Vec<_> = graph.iter().flat_map(|pixel| pixel[column..column + C].iter().copied()).collect();
            tile.accumulate(&mut self.values, axis, Samples::Single(&field), samples, None, normal);
        } else if let Some(document) = &fill.document {
            let ink = document.sample::<C>(&samples.uv, true, true)?;
            let opacity = self.coverage.as_deref_mut().expect("projected document has coverage");
            tile.accumulate(
                &mut self.values, axis, Samples::Single(ink.values.as_flattened()), samples,
                Some((opacity, Samples::Single(&ink.alpha))), normal,
            );
        } else {
            let field = sample::<C>(
                fill.texture.as_ref().expect("projected fill has a map"),
                image_uv, true, matches!(fill.constant, ValueInput::Srgb(_)),
            )?;
            tile.accumulate(
                &mut self.values, axis, Samples::Double(field.as_flattened()), samples, None, normal,
            );
        }
        Ok(())
    }

    fn apply(
        self,
        fill: &Fill,
        result: &mut [WorkingPixel],
        ids: &[isize],
        weights: &[f64],
        uv: &[[f64; 2]],
    ) -> Result<()> {
        if let Some(alpha) = self.coverage {
            fill.blend.apply_document(result, ids, weights, &DocumentSamples { values: self.values, alpha });
        } else {
            fill.apply_ink_with_overlay(result, ids, weights, uv, FillSamples::Narrow(&self.values))?;
        }
        Ok(())
    }

    fn finalize_coverage(&mut self) {
        if let Some(coverage) = self.coverage.as_deref() {
            finish_coverage(&mut self.values, coverage);
        }
    }
}

impl ProjectedChannel {
    fn new(fill: &Fill, rows: usize, graph: bool) -> Self {
        let document_alpha = fill.document.is_some() && !graph;
        if matches!(fill.constant, ValueInput::Scalar(_)) {
            Self::Scalar(ProjectedSamples::new(rows, document_alpha))
        } else {
            Self::Color(ProjectedSamples::new(rows, document_alpha))
        }
    }

    fn add(
        &mut self, fill: &Fill, tile: &ProjectedTile, axis: usize,
        samples: &AxisSamples, graph: Option<&[WorkingPixel]>, image_uv: &[[f64; 2]],
    ) -> Result<()> {
        match self {
            Self::Scalar(field) => field.add(fill, tile, axis, samples, graph, image_uv),
            Self::Color(field) => field.add(fill, tile, axis, samples, graph, image_uv),
        }
    }

    fn apply(
        self, fill: &Fill, result: &mut [WorkingPixel], ids: &[isize], weights: &[f64], uv: &[[f64; 2]],
    ) -> Result<()> {
        match self {
            Self::Scalar(mut field) => {
                field.finalize_coverage();
                field.apply(fill, result, ids, weights, uv)
            }
            Self::Color(mut field) => {
                field.finalize_coverage();
                if matches!(fill.constant, ValueInput::Normal(_)) {
                    finish_normals(&mut field.values);
                }
                field.apply(fill, result, ids, weights, uv)
            }
        }
    }
}

impl TileCoordinates<'_> {
    fn tiled_graph_coordinates(&self, tiling: &Tiling) -> Vec<[f64; 2]> {
        let scale = self.side as f64;
        let rotation = tiling.rotation();
        self.texels
            .iter()
            .map(|&texel| {
                let index = texel as usize;
                let u = ((index % self.side) as f64 + 0.5) / scale;
                let v = 1.0 - ((index / self.side) as f64 + 0.5) / scale;
                let [u, v] = tiling.transform([u, v], rotation);
                [u, 1.0 - v]
            })
            .collect()
    }
}

impl Layer {
    fn inspect(
        &self, tile: &TileCoordinates<'_>, ids: &[isize], uv: Option<MaterialUv<'_>>,
        result: &mut [WorkingPixel],
    ) -> Result<()> {
        let coverage = self.coverage(tile, ids, uv)?;
        let narrow = crate::transfer::WorkingTransfer::new("srgb");
        for (index, &id) in ids.iter().enumerate() {
            let shade = match &coverage {
                MaskCoverage::Wide(values) => decode_srgb64(values[index][0]) as f32,
                _ => narrow.decode([coverage.at(index) as f32; 3])[0],
            };
            result[id as usize][..3].fill(shade);
        }
        Ok(())
    }

    fn has_mask_operations(&self) -> bool {
        self.mask_plan.active() || self.mask_strokes.is_some()
    }

    fn coverage(
        &self,
        tile: &TileCoordinates<'_>,
        ids: &[isize],
        local_uv: Option<MaterialUv<'_>>,
    ) -> Result<MaskCoverage> {
        let base = self.mask_plan.base();
        if let Some(MaskStrokes::Rectangle(rect)) = &self.mask_strokes {
            let scene = tile.surface.expect("stroke masks have a registered atlas");
            let allowed = &scene.atlas.allowed[tile.start..tile.start + tile.ids.len()];
            let mut cache = tile.mask_coordinates.borrow_mut();
            let xy = cache.coordinates(tile.side, tile.start, allowed, &self.layout.strokes);
            return Ok(MaskCoverage::Narrow(rect.coverage(xy, ids, base)));
        }
        let active = self.has_mask_operations();
        let mut coverage = if let Some(bytes) = self.mask.as_ref().and_then(|mask| mask.atlas_mask()) {
            MaskCoverage::Wide(ids.iter().map(|&id| {
                let value = bytes[tile.start + id as usize];
                [f64::from(crate::color_pixels::LINEAR_BYTES[value as usize])]
            }).collect())
        } else if let Some(mask) = &self.mask {
            // Flat decals carry local UVs. Other masks follow the registered
            // surface, including the exact source texel sampled by a preview.
            let mapped: Vec<_>;
            let uv = if let Some(map) = &self.layout.mask {
                mapped = ids.iter().map(|&i| map.uv(tile.start + i as usize).unwrap_or([0.; 2])).collect();
                MaterialUv::Wide(&mapped)
            } else if let Some(uv) = local_uv {
                uv
            } else if matches!(tile.side, 256 | 512) {
                mapped = ids.iter().map(|&id| crate::surface_levels::mask_uv(
                    tile.start + id as usize, tile.side,
                )).collect();
                MaterialUv::Wide(&mapped)
            } else if ids.len() == tile.ids.len() {
                MaterialUv::Wide(tile.uv)
            } else {
                mapped = ids.iter().map(|&id| tile.uv[id as usize]).collect();
                MaterialUv::Wide(&mapped)
            };
            let (bytes, size) = mask.bytes();
            MaskCoverage::Wide(
                sample_material_decal::<1, false>(bytes, size, uv, false)
                    .ok_or("材质蒙版 UV 坐标无效")?,
            )
        } else if active {
            MaskCoverage::Narrow(vec![base; ids.len()])
        } else {
            MaskCoverage::Constant(base)
        };
        if active {
            let scene = tile
                .surface
                .expect("mask operations have a registered atlas");
            let strokes = self.mask_strokes.as_ref().map(|strokes| match strokes {
                MaskStrokes::Sampled(pixels) => pixels.samples(),
                MaskStrokes::Rectangle(_) => unreachable!("rectangle masks are evaluated above"),
                MaskStrokes::Authored(_) => unreachable!("stroke masks are sampled before baking"),
            });
            let absolute_ids: Vec<_> = ids.iter().map(|&id| tile.start as isize + id).collect();
            let mut cache = scene.mask_cache.lock().expect("mask cache poisoned");
            let atlas = &scene.atlas;
            let mesh = scene.mesh.as_deref();
            let angles = &scene.mask_angles;
            let anchors = tile.anchors.borrow();
            let evaluated = match &mut coverage {
                MaskCoverage::Constant(_) => unreachable!("effect stacks have tile coverage"),
                MaskCoverage::Narrow(values) => self.mask_plan.apply_bake(
                    atlas,
                    mesh,
                    angles,
                    &mut cache,
                    &absolute_ids,
                    strokes.as_ref(),
                    &anchors,
                    tile.start,
                    values,
                ),
                MaskCoverage::Wide(values) => self.mask_plan.apply_bake(
                    atlas,
                    mesh,
                    angles,
                    &mut cache,
                    &absolute_ids,
                    strokes.as_ref(),
                    &anchors,
                    tile.start,
                    values.as_flattened_mut(),
                ),
            };
            if !evaluated {
                return Err("材质蒙版像素计算失败".into());
            }
        }
        Ok(coverage)
    }

    fn weights(
        &self,
        tile: &TileCoordinates<'_>,
        ids: &[isize],
    ) -> Result<Vec<f64>> {
        let coverage = self.coverage(tile, ids, None)?;
        Ok((0..ids.len())
            .map(|row| self.opacity * coverage.at(row))
            .collect())
    }

    fn apply_projected(
        &self,
        result: &mut [WorkingPixel],
        tile: &TileCoordinates<'_>,
        graph_work: &mut [WorkingPixel],
        written: &mut [u8],
        settings: &ProjectionSettings,
        scene: &ProjectionScene,
    ) -> Result<()> {
        let allowed = &scene.atlas.allowed[tile.start..tile.start + tile.ids.len()];
        let ids: Vec<_> = tile
            .ids
            .iter()
            .zip(allowed)
            .filter_map(|(&id, &eligible)| (eligible != 0).then_some(id))
            .collect();
        if ids.is_empty() {
            return Ok(());
        }
        let uv: Vec<_> = ids.iter().map(|&id| tile.uv[id as usize]).collect();
        let texels: Vec<_> = ids.iter().map(|&id| tile.start + id as usize).collect();
        let absolute_ids: Vec<_> = texels.iter().map(|&texel| texel as isize).collect();
        let weights = self.weights(tile, &ids)?;
        for (&id, &weight) in ids.iter().zip(&weights) {
            written[id as usize] |= u8::from(weight > 0.0);
        }
        let include = |fill: &Fill| self.graph.is_some() || fill.has_map();
        let mut channels: Vec<_> = self
            .channels
            .iter()
            .map(|fill| include(fill).then(|| ProjectedChannel::new(fill, ids.len(), self.graph.is_some())))
            .collect();
        let normals = self
            .channels
            .iter()
            .any(|fill| include(fill) && matches!(fill.constant, ValueInput::Normal(_)));
        let mesh = scene.mesh.as_ref().expect("triplanar fills have a mesh");
        let frames = scene
            .frames
            .as_ref()
            .expect("triplanar fills have mesh frames");
        let projected =
            ProjectedTile::new(&scene.atlas, mesh, frames, &absolute_ids, settings, normals)?;
        let mut paint = Vec::new();
        let mut graph_texels = Vec::new();
        for axis in 0..3 {
            let samples = projected.axis(axis);
            if samples.rows.is_empty() {
                continue;
            }
            let (graph, image_uv) = if let Some(graph) = &self.graph {
                paint.clear();
                graph_texels.clear();
                for &row in &samples.rows {
                    paint.push(result[ids[row as usize] as usize]);
                    graph_texels.push(texels[row as usize] as i64);
                }
                let output = &mut graph_work[..samples.rows.len()];
                graph.evaluate(&paint, &graph_texels, tile.side, Some(&samples.uv),
                    scene.atlas.positions(), output)?;
                (Some(&*output), Vec::new())
            } else {
                (
                    None,
                    samples.uv.iter().map(|&[u, v]| [u, 1.0 - v]).collect(),
                )
            };
            for (channel, fill) in channels.iter_mut().zip(&self.channels) {
                if let Some(channel) = channel {
                    channel.add(fill, &projected, axis, &samples, graph, &image_uv)?;
                }
            }
        }
        for (channel, fill) in channels.into_iter().zip(&self.channels) {
            if let Some(channel) = channel {
                channel.apply(fill, result, &ids, &weights, &uv)?;
            } else {
                fill.apply_constant(result, &ids, &weights);
            }
        }
        Ok(())
    }

    fn apply(
        &self,
        result: &mut [WorkingPixel],
        tile: &TileCoordinates<'_>,
        graph_work: &mut [WorkingPixel],
        written: &mut [u8],
    ) -> Result<()> {
        if let Some(paint) = &self.paint {
            return paint.apply(self, result, tile, written);
        }
        if let Some(decal) = &self.decal {
            return decal.apply(
                self,
                tile,
                tile.surface.expect("decals have a registered surface"),
                result,
                written,
            );
        }
        if self.inspection {
            return self.inspect(tile, tile.ids, None, result);
        }
        if let Some(settings) = &self.projection {
            return self.apply_projected(
                result,
                tile,
                graph_work,
                written,
                settings,
                tile.surface
                    .expect("triplanar layer has a registered surface"),
            );
        }
        let transferred = self.layout.image.as_ref()
            .filter(|_| self.graph.is_some() || self.channels.iter().any(Fill::has_map))
            .map(|map| (0..tile.uv.len()).map(|i|map.uv(tile.start+i).unwrap_or([0.;2])).collect::<Vec<_>>());
        let uv = transferred.as_deref().unwrap_or(tile.uv);
        let ids = tile.ids;
        let weights = self.weights(tile, ids)?;
        if self.mask_plan.generated() {
            for (written, &weight) in written.iter_mut().zip(&weights) {
                *written |= u8::from(weight > 0.0);
            }
        }
        if let Some(graph) = &self.graph {
            let mapped = if transferred.is_some() {
                let rotation = self.tiling.as_ref().map(Tiling::rotation);
                Some(uv.iter().map(|&pair|{
                    let [u,v] = self.tiling.as_ref().zip(rotation).map_or(pair, |(t,r)| t.transform(pair,r));
                    [u,1.-v]
                }).collect())
            }else{self.tiling.as_ref().map(|tiling|tile.tiled_graph_coordinates(tiling))};
            graph.evaluate(
                result,
                tile.texels,
                tile.side,
                mapped.as_deref(),
                tile.surface.and_then(|scene| scene.atlas.positions()),
                graph_work,
            )?;
            for fill in &self.channels {
                match fill.constant {
                    ValueInput::Scalar(_) => fill.apply_ink_with_overlay::<1>(
                        result,
                        ids,
                        &weights,
                        uv,
                        FillSamples::Graph(graph_work),
                    )?,
                    _ => fill.apply_ink_with_overlay::<3>(
                        result,
                        ids,
                        &weights,
                        uv,
                        FillSamples::Graph(graph_work),
                    )?,
                }
            }
            return Ok(());
        }
        let mapped = self.tiling.as_ref().map(|tiling| {
            let rotation = tiling.rotation();
            uv.iter()
                .map(|&uv| tiling.transform(uv, rotation))
                .collect::<Vec<_>>()
        });
        let repeat = mapped.is_some();
        let uv = mapped.as_deref().unwrap_or(uv);
        for fill in &self.channels {
            let blend = &fill.blend;
            if let Some(document) = &fill.document {
                match fill.constant {
                    ValueInput::Scalar(_) => blend.apply_document(
                        result, ids, &weights, &document.sample::<1>(uv, repeat, false)?,
                    ),
                    _ => blend.apply_document(
                        result, ids, &weights, &document.sample::<3>(uv, repeat, false)?,
                    ),
                }
                continue;
            }
            if let Some(texture) = &fill.texture {
                match fill.constant {
                    ValueInput::Scalar(_) => blend.apply(
                        result,
                        ids,
                        &weights,
                        FillSamples::Wide(&sample::<1>(texture, uv, repeat, false)?),
                        None,
                    ),
                    ValueInput::Srgb(_) | ValueInput::Normal(_) => blend.apply(
                        result,
                        ids,
                        &weights,
                        FillSamples::Wide(&sample::<3>(
                            texture,
                            uv,
                            repeat,
                            matches!(fill.constant, ValueInput::Srgb(_)),
                        )?),
                        None,
                    ),
                }
                continue;
            }
            fill.apply_constant(result, ids, &weights);
        }
        Ok(())
    }

    fn finish_group(
        &self,
        result: &mut [WorkingPixel],
        backdrop: &[WorkingPixel],
        tile: &TileCoordinates<'_>,
        child: &[u8],
        parent: &mut [u8],
    ) -> Result<()> {
        let coverage = self.coverage(tile, tile.ids, None)?;
        let generated = self.mask_plan.generated();
        for (index, (pixel, back)) in result.iter_mut().zip(backdrop).enumerate() {
            let changed = generated && pixel != back;
            let visible = match &coverage {
                MaskCoverage::Wide(values) => {
                    let amount = self.opacity * values[index][0];
                    for (channel, &back) in pixel.iter_mut().zip(back) {
                        *channel = (f64::from(back) + f64::from(*channel - back) * amount) as f32;
                    }
                    amount > 0.0
                }
                MaskCoverage::Constant(_) | MaskCoverage::Narrow(_) => {
                    let amount = self.opacity as f32 * coverage.at(index) as f32;
                    for (channel, &back) in pixel.iter_mut().zip(back) {
                        *channel = back + (*channel - back) * amount;
                    }
                    amount > 0.0
                }
            };
            if visible && !parent.is_empty() {
                parent[index] |= child[index] | u8::from(changed);
            }
        }
        Ok(())
    }
}

impl Fill {
    fn has_map(&self) -> bool {
        self.texture.is_some() || self.document.is_some()
    }

    fn apply_ink_with_overlay<const C: usize>(
        &self, result: &mut [WorkingPixel], ids: &[isize], weights: &[f64],
        uv: &[[f64; 2]], ink: FillSamples<'_, C>,
    ) -> Result<()> {
        if let Some(document) = &self.document {
            let overlay = document.sample::<C>(uv, false, false)?;
            self.blend.apply_overlay(result, ids, weights, ink, &overlay);
        } else {
            self.blend.apply(result, ids, weights, ink, None);
        }
        Ok(())
    }

    fn apply_constant(&self, result: &mut [WorkingPixel], ids: &[isize], weights: &[f64]) {
        let blend = &self.blend;
        match self.constant {
            ValueInput::Scalar(value) if blend.plain_scalar() => {
                blend.apply(result, ids, weights, FillSamples::Wide(&[[value]]), None)
            }
            ValueInput::Scalar(value) => blend.apply(
                result,
                ids,
                weights,
                FillSamples::Narrow(&[[value as f32]]),
                Some(value),
            ),
            ValueInput::Normal(pixel) => blend.apply(
                result,
                ids,
                weights,
                FillSamples::Narrow(&[pixel.map(|v| f32::from(v) / 255.0)]),
                None,
            ),
            ValueInput::Srgb(pixel) => blend.apply(
                result,
                ids,
                weights,
                FillSamples::Wide(&[srgb(pixel)]),
                None,
            ),
        }
    }
}

struct Stack {
    layers: Vec<Option<Layer>>,
    fills: Vec<usize>,
    spatial: bool,
    graph: Option<BakeGraph>,
    linear_base: WorkingPixel,
    encoded_base: Pixel,
    inspect_group: Option<usize>,
}

struct StackOptions<'a> {
    side: usize,
    current: &'a str,
    inspect: Option<String>,
    isolated: Option<String>,
}

struct BakePixels<const STRIDE: usize> {
    maps: Vec<[u8; STRIDE]>,
    graph_source: Option<Vec<Pixel>>,
    written: Vec<u8>,
}

struct GroupFrame {
    index: usize,
    backdrop: Vec<WorkingPixel>,
    written: Vec<u8>,
}

impl Stack {
    fn surface_requirements(&self, current_binding: &str, export_top_mask: bool) -> (AtlasDetail, bool) {
        let triplanar_normals = self.projection_normals();
        let generated = self
            .layers
            .iter()
            .flatten()
            .any(|layer| layer.mask_plan.generated());
        let current_spatial = self.layers.iter().flatten().any(|layer| {
            matches!(&layer.mask_strokes, Some(MaskStrokes::Authored(strokes))
                if strokes.iter().any(|stroke| stroke.needs_mesh(current_binding)))
                || layer
                    .paint
                    .as_ref()
                    .is_some_and(|paint| paint.needs_mesh(current_binding))
        });
        let spatial_data = self.graph_needs_positions()
            || self.layers.iter().flatten().any(|layer| layer.mask_plan.active());
        let current = self.layers.iter().flatten().filter_map(|layer| layer.decal.as_ref())
            .filter(|decal| decal.binding.is_none());
        let needs_mesh = generated
            || current_spatial
            || triplanar_normals.is_some()
            || current.clone().any(|decal| decal.requires_mesh());
        let needs_top = export_top_mask || current.clone().any(|decal| decal.requires_top());
        let detail = if needs_top {
            AtlasDetail::Top
        } else if needs_mesh || spatial_data {
            AtlasDetail::Surface
        } else {
            AtlasDetail::Coverage
        };
        (detail, needs_mesh)
    }

    fn load_scene(
        &mut self,
        source: Source,
        step: usize,
        export_top_mask: bool,
        surface_sources: &HashMap<String, SurfaceSource>,
        current_binding: &str,
        mut preview: Option<&mut PreviewResources>,
        coverage: Option<Arc<MaterialAtlas>>,
    ) -> Result<ProjectionScene> {
        let triplanar_normals = self.projection_normals();
        let (detail, needs_mesh) = self.surface_requirements(current_binding, export_top_mask);
        let creases = self
            .layers
            .iter()
            .flatten()
            .any(|layer| layer.mask_plan.needs_creases());
        let mut by_binding: HashMap<Option<String>, Vec<&mut Decal>> = HashMap::new();
        for decal in self
            .layers
            .iter_mut()
            .flatten()
            .filter_map(|layer| layer.decal.as_mut())
        {
            by_binding
                .entry(decal.binding.clone())
                .or_default()
                .push(decal);
        }
        let current = by_binding.remove(&None).unwrap_or_default();
        let primary_mesh = if needs_mesh {
            Some(if let Some(resources) = preview.as_deref_mut() {
                resources.mesh(&source)?
            } else {
                Arc::new(MaterialMesh::load(&source.bundle, &source.cache_run.join("mapping/faces.npz"))?)
            })
        } else { None };
        let mut surfaces = MaskSurfaces::new(
            current_binding,
            primary_mesh.as_deref(),
            &source.cache_run,
            surface_sources,
            step,
        );
        let atlas = if let Some(atlas) = coverage {
            if detail != AtlasDetail::Coverage || atlas.side * step != crate::glb_surface_cache::ATLAS {
                return Err("预览表面与材质采样不匹配".into());
            }
            atlas
        } else if let Some(resources) = preview {
            resources.atlas(&source, step, detail)?
        } else {
            Arc::new(MaterialAtlas::bake_surface(
                source.cache_run, source.bundle, source.material, step, detail,
            )?)
        };
        for decal in current {
            decal.prepare(&atlas, primary_mesh.as_deref())?;
        }
        let mut references = HashMap::new();
        for (key, decals) in by_binding {
            let key = key.expect("current geometry was removed");
            let reference = &surface_sources
                .get(&key)
                .ok_or("绘制表面版本尚未准备")?
                .source;
            let top = decals.iter().any(|decal| decal.requires_top());
            let spatial = decals.iter().any(|decal| decal.requires_mesh());
            if !top && !spatial {
                continue;
            }
            let mesh = spatial
                .then(|| {
                    MaterialMesh::load(
                        &reference.bundle,
                        &reference.cache_run.join("mapping/faces.npz"),
                    )
                })
                .transpose()?;
            let mut bound = MaterialAtlas::bake_surface(
                reference.cache_run.clone(),
                reference.bundle.clone(),
                reference.material.clone(),
                step,
                if top { AtlasDetail::Top } else { AtlasDetail::Surface },
            )?;
            for decal in decals {
                decal.prepare(&bound, mesh.as_ref())?;
            }
            if let Some(view) = bound.top.take() {
                references.insert(key, view);
            }
        }
        let catalog = material_catalog()?;
        for layer in self.layers.iter_mut().flatten() {
            if let (Some(decal),Some(map))=(&mut layer.decal,&layer.layout.image){
                decal.transfer(map,&atlas.allowed);
            }
            if let Some(MaskStrokes::Authored(strokes)) = layer.mask_strokes.take() {
                let rectangle = if layer.mask.is_none() && !layer.mask_plan.active() {
                    mask_strokes::Rectangle::single(&strokes, atlas.side)?
                } else {
                    None
                };
                layer.mask_strokes = Some(if let Some(rectangle) = rectangle {
                    layer.layout.strokes.retain(|(count, _)| *count == 1);
                    MaskStrokes::Rectangle(rectangle)
                } else {
                    MaskStrokes::Sampled(mask_strokes::replay(
                        strokes, &atlas, &mut surfaces, &layer.layout.strokes,
                    )?)
                });
            }
            if !matches!(layer.mask_strokes, Some(MaskStrokes::Rectangle(_))) {
                layer.layout.strokes.clear();
            }
            if let Some(paint) = layer.paint.take() {
                let mut channels = [0.0; 8];
                for fill in &layer.channels {
                    channels[fill.index] = fill.blend.opacity;
                }
                layer.paint =
                    Some(paint.prepare(&atlas, &mut surfaces, &channels, &catalog["channels"], &layer.layout.paint)?);
            }
            layer.layout.paint.clear();
        }
        drop(surfaces);
        let mask_angles = if creases {
            bake_creases(primary_mesh.as_deref().expect("edge masks have a mesh"))?
        } else {
            Vec::new()
        };
        let frames = triplanar_normals
            .map(|normals| {
                RegisteredFillFrames::load(
                    primary_mesh.as_deref().expect("triplanar fills have a mesh"),
                    FillFramesRequest {
                        normals,
                        format: source.format,
                        review_source: source.review_source,
                        preserved_surface: source.preserved_surface,
                    },
                )
            })
            .transpose()?;
        Ok(ProjectionScene {
            atlas,
            mesh: primary_mesh,
            frames,
            mask_angles,
            mask_cache: Mutex::default(),
            references,
        })
    }

    fn graph_needs_positions(&self) -> bool {
        self.graph.as_ref().is_some_and(BakeGraph::needs_positions)
            || self.layers.iter().flatten().any(|layer|
                layer.graph.as_ref().is_some_and(|graph| graph.needs_positions()))
    }

    fn projection_normals(&self) -> Option<bool> {
        self.layers
            .iter()
            .flatten()
            .filter(|layer| layer.projection.is_some())
            .map(|layer| {
                layer.channels.iter().any(|fill| {
                    matches!(fill.constant, ValueInput::Normal(_))
                        && (layer.graph.is_some() || fill.has_map())
                })
            })
            .reduce(|a, b| a || b)
    }

    fn prepare(
        paint: Paint,
        assets: &IndexMap<String, PathBuf>,
        material_plan: Option<Value>,
        mut fill_plans: HashMap<String, Value>,
        mut documents: DocumentRasters,
        options: StackOptions<'_>,
        resources: Option<&mut PreviewResources>,
    ) -> Result<Self> {
        let StackOptions { side, current, inspect, isolated } = options;
        let (mut preview, mut preview_document) = resources.map_or((None, None), |resources| {
            (Some(&mut resources.images), Some(&mut resources.document))
        });
        let defaults = material_catalog()?;
        let defaults = &defaults["channels"];
        let inspecting = inspect.is_some();
        let mask_base = serde_json::json!({ "color": "#000000", "metallic": 0, "roughness": 0.5 });
        let mut linear_base = [0.0; 14];
        let mut encoded_base = [0; 14];
        for c in &CHANNELS {
            let fallback = &defaults[c.name]["value"];
            let value = if inspecting {
                mask_base.get(c.name).unwrap_or(fallback)
            } else {
                paint.base.get(c.name).filter(|_| paint.base_channels[c.name] != false).unwrap_or(fallback)
            };
            let offsets = c.start..c.start + c.samples;
            channel_value(c, value)?.store_base(
                &mut linear_base[offsets.clone()],
                &mut encoded_base[offsets],
            );
        }
        let planned = plan_material(&paint.layers, inspect, isolated)?;
        let mut layers: Vec<Option<Layer>> = Vec::with_capacity(planned.len());
        let mut scopes: Vec<Vec<usize>> = Vec::with_capacity(planned.len());
        let mut fills = Vec::new();
        let mut spatial = material_plan.is_some() || inspecting;
        let mut inspect_group = None;
        let mut cache = MaterialImageCache::bake_cache();
        let graph = material_plan.filter(|_| !inspecting)
            .map(|plan| BakeGraph::new(plan, assets, &mut cache, preview.as_deref_mut()))
            .transpose()?;
        let mut fill_graphs: HashMap<String, Arc<BakeGraph>> = HashMap::new();
        let image = |id: &Value,
                     channels,
                     cache: &mut MaterialImageCache,
                     preview: Option<&mut MaterialImageCache>,
                     spatial: &mut bool|
         -> Result<_> {
            if id.is_null() {
                return Ok(None);
            }
            let file = id
                .as_str()
                .and_then(|id| assets.get(id))
                .ok_or("材质图片依赖不存在")?;
            *spatial = true;
            Ok(Some(if let Some(preview) = preview {
                preview.preview_image(file.clone(), channels)?
            } else {
                cache.bake_image(file.clone(), channels)?
            }))
        };
        let mut transfers = HashMap::new();
        for (index, (mut entry, plan)) in paint.layers.into_iter().zip(planned).enumerate() {
            if plan.action == SKIP {
                layers.push(None);
                scopes.push(Vec::new());
                continue;
            }
            if !matches!(
                entry["kind"].as_str(),
                Some("fill" | "group" | "decal" | "paint")
            ) {
                return Err("原生填充烘焙不支持此图层".into());
            }
            let group = matches!(plan.action, GROUP | INSPECT_GROUP);
            let inspection = matches!(plan.action, INSPECT_MASK | INSPECT_GROUP);
            let input_only = plan.action == ANCHOR_INPUT;
            let paint_layer = if entry["kind"] == "paint" && !inspection {
                let strokes = entry
                    .get_mut("strokes")
                    .and_then(Value::as_array_mut)
                    .map(std::mem::take)
                    .unwrap_or_default();
                Some(PaintLayer::authored(&strokes)?)
            } else {
                None
            };
            let mut groups = scopes
                .get(plan.scope_from as usize)
                .cloned()
                .unwrap_or_default();
            let opacity = entry["opacity"].as_f64().unwrap_or(1.0);
            let planar = entry["kind"] == "decal" && entry["projector"].is_null();
            let mask = if !plan.mask_enabled || entry["mask"].is_null() {
                None
            } else if let Some(preview) = preview.as_deref_mut().filter(|_| !planar && paint.uv_transfers.is_empty()) {
                // Only untransformed atlas masks can be decoded directly into preview cells.
                spatial = true;
                let file = entry["mask"].as_str().and_then(|id| assets.get(id)).ok_or("材质蒙版依赖不存在")?;
                Some(preview.preview_mask(file.clone(), side)?)
            } else {
                image(&entry["mask"], 1, &mut cache, preview.as_deref_mut(), &mut spatial)?
            };
            let mask_base = if plan.mask_enabled {
                entry["maskBase"].as_f64().unwrap_or(1.0)
            } else {
                1.0
            };
            let mask_strokes = match entry.get_mut("maskStrokes") {
                Some(Value::Array(strokes)) if plan.mask_enabled && !strokes.is_empty() => Some(
                    MaskStrokes::Authored(crate::stroke_blocks::decode_strokes(&std::mem::take(strokes))?),
                ),
                _ => None,
            };
            let mask_plan = MaskPlan::bake(
                mask_base as f32,
                &entry["maskEffects"],
                plan.effects,
                entry["maskStrokeOrder"] == "after",
            )?;
            let has_mask_operations = mask_plan.active() || mask_strokes.is_some();
            spatial |= has_mask_operations || paint_layer.is_some();
            if group {
                if inspection {
                    inspect_group = Some(index);
                }
                if opacity != 1.0 || mask_base != 1.0 || mask.is_some() || has_mask_operations {
                    groups.push(index);
                }
                scopes.push(groups.clone());
            } else {
                scopes.push(Vec::new());
                fills.push(index);
            }
            let tiling: Option<Tiling> = serde_json::from_value(entry["tiling"].clone())?;
            let rotation = tiling
                .as_ref()
                .filter(|tile| tile.rotation != 0.0)
                .map(Tiling::rotation);
            let layer_graph = if let Some(id) = entry["materialId"].as_str().filter(|_| !inspection) {
                spatial = true;
                if let Some(graph) = fill_graphs.get(id) {
                    Some(Arc::clone(graph))
                } else {
                    let plan = fill_plans.remove(id).ok_or("填充层引用的材质不存在")?;
                    let graph = Arc::new(BakeGraph::new(plan, assets, &mut cache, preview.as_deref_mut())?);
                    fill_graphs.insert(id.to_owned(), Arc::clone(&graph));
                    Some(graph)
                }
            } else {
                None
            };
            let wants_projection = !inspection && entry["fillProjection"]["mode"] == "triplanar";
            let decal = if entry["kind"] == "decal" {
                let art =
                    image(&entry["image"], 4, &mut cache, preview.as_deref_mut(), &mut spatial)?.ok_or("缺少贴花图片")?;
                Some(Decal::new(&entry, art, side, current)?)
            } else {
                None
            };
            let mut channels = Vec::new();
            for (channel_index, (channel, &amount)) in
                CHANNELS.iter().zip(&plan.channels).enumerate()
            {
                if group || inspection || amount <= 0.0 || input_only && channel_index != 0 {
                    continue;
                }
                let document = entry["documentMaps"][channel.name].as_str()
                    .map(|id| {
                        documents.prepare(id, &paint.image_documents, assets, side, preview_document.as_deref_mut())?;
                        documents.image(id, matches!(channel.name, "color" | "emission"))
                    })
                    .transpose()?;
                spatial |= document.is_some();
                let texture = if layer_graph.is_some() || document.is_some() {
                    None
                } else {
                    image(
                        &entry["maps"][channel.name],
                        channel.samples as u8,
                        &mut cache,
                        preview.as_deref_mut(),
                        &mut spatial,
                    )?
                };
                let value = entry["values"]
                    .get(channel.name)
                    .unwrap_or(&defaults[channel.name]["value"]);
                let mode = if channel.name == "color" {
                    &entry["blend"]
                } else {
                    &entry["channelBlend"][channel.name]
                };
                let blend = FillBlend::new(
                    channel.start,
                    amount,
                    mode.as_str().unwrap_or("normal"),
                    if !wants_projection
                        && (texture.is_some() || layer_graph.is_some() || document.is_some())
                        && channel.name == "normal"
                    {
                        rotation
                    } else {
                        None
                    },
                )?;
                channels.push(Fill {
                    index: channel_index,
                    constant: channel_value(channel, value)?,
                    texture,
                    document,
                    blend,
                });
            }
            let projection = (wants_projection
                && channels
                    .iter()
                    .any(|fill| layer_graph.is_some() || fill.has_map()))
            .then(|| serde_json::from_value(entry["fillProjection"].clone()))
            .transpose()?;
            let id = entry["id"].as_str().ok_or("图层编号无效")?.to_owned();
            if !paint.uv_transfers.is_empty() {
                // Planar decals sample their mask in decal-local coordinates.
                transfers.insert(id.clone(), uv_transfer::Usage {
                    image: decal.is_some() || layer_graph.is_some() || channels.iter().any(Fill::has_map),
                    mask: if mask.is_some() && !planar {
                        entry["mask"].as_str().map(str::to_owned)
                    } else { None },
                    strokes: mask_strokes.is_some(),
                    paint: paint_layer.is_some(),
                });
            }
            layers.push(Some(Layer {
                layout: uv_transfer::Binding::default(),
                id,
                anchor_channels: plan.anchors,
                input_only,
                inspection,
                groups,
                opacity,
                mask,
                mask_plan,
                mask_strokes,
                paint: paint_layer,
                tiling,
                graph: layer_graph,
                projection,
                decal,
                channels,
            }));
        }
        if !paint.uv_transfers.is_empty() {
            let mut layouts = uv_transfer::bindings(paint.uv_transfers, side, transfers)?;
            for layer in layers.iter_mut().flatten() {
                layer.layout = layouts.remove(&layer.id).unwrap_or_default();
            }
        }
        Ok(Self {
            layers,
            fills,
            spatial,
            graph,
            linear_base,
            encoded_base,
            inspect_group,
        })
    }

    fn tile(
        &self,
        tile: &TileCoordinates<'_>,
        result: &mut [WorkingPixel],
        graph_work: &mut [WorkingPixel],
        written: &mut [u8],
    ) -> Result<()> {
        result.fill(self.linear_base);
        let mut groups: Vec<GroupFrame> = Vec::new();
        let mut available: Vec<GroupFrame> = Vec::new();
        for target in self.fills.iter().map(Some).chain(std::iter::once(None)) {
            let layer = target.and_then(|index| self.layers[*index].as_ref());
            if let Some(layer) = layer.filter(|layer| layer.input_only) {
                layer.apply(result, tile, graph_work, written)?;
                continue;
            }
            let next = layer.map_or(&[][..], |layer| &layer.groups);
            let shared = groups
                .iter()
                .zip(next)
                .take_while(|(group, target)| group.index == **target)
                .count();
            while groups.len() > shared {
                let group = groups.pop().unwrap();
                let parent = groups
                    .last_mut()
                    .map_or(&mut *written, |parent| parent.written.as_mut_slice());
                self.layers[group.index].as_ref().unwrap().finish_group(
                    result,
                    &group.backdrop,
                    tile,
                    &group.written,
                    parent,
                )?;
                available.push(group);
            }
            for &group in &next[shared..] {
                let mut frame = available.pop().unwrap_or_else(|| GroupFrame {
                    index: group,
                    backdrop: Vec::new(),
                    written: Vec::new(),
                });
                frame.index = group;
                frame.backdrop.clear();
                frame.backdrop.extend_from_slice(result);
                frame.written.clear();
                frame.written.resize(written.len(), 0);
                groups.push(frame);
            }
            if let Some(layer) = layer {
                let layer_written = groups
                    .last_mut()
                    .map_or(&mut *written, |parent| parent.written.as_mut_slice());
                layer.apply(result, tile, graph_work, layer_written)?;
            }
        }
        if let Some(group) = self.inspect_group {
            self.layers[group].as_ref().unwrap()
                .inspect(tile, tile.ids, None, result)?;
        }
        Ok(())
    }

    fn bake<const STRIDE: usize>(
        &self, side: usize, surface: Option<&ProjectionScene>, capture_graph: bool,
    ) -> Result<BakePixels<STRIDE>> {
        if !self.spatial {
            let mut linear = [[0.0; 14]];
            self.tile(
                &TileCoordinates {
                    side,
                    uv: &[[0.0, 0.0]],
                    ids: &[0],
                    texels: &[],
                    surface: None,
                    start: 0,
                    mask_coordinates: RefCell::default(),
                    anchors: RefCell::default(),
                },
                &mut linear,
                &mut [],
                &mut [],
            )?;
            let mut pixel = [[0; STRIDE]];
            pack_material_pixels(&linear, &mut pixel, true);
            return Ok(BakePixels {
                maps: vec![pixel[0]; side * side],
                graph_source: None,
                written: vec![0; if surface.is_some() { side * side } else { 0 }],
            });
        }
        const TILE: usize = 32768;
        let total = side * side;
        let mut pixels = vec![[0; STRIDE]; total];
        let needs_graph = self.graph.is_some()
            || self
                .layers
                .iter()
                .flatten()
                .any(|layer| layer.graph.is_some());
        let mut graph_source = (capture_graph && self.graph.is_some()).then(|| vec![[0; 14]; total]);
        let mut written = vec![0; if surface.is_some() { total } else { 0 }];
        let edge = (side - 1) as f64;
        let tile_count = total.div_ceil(TILE);
        let workers = if tile_count > 1 {
            std::thread::available_parallelism().map_or(1, |n| n.get().min(tile_count).min(8))
        } else {
            1
        };
        let bake_band = |band_start: usize,
                         out_band: &mut [[u8; STRIDE]],
                         mut written_band: Option<&mut [u8]>,
                         mut graph_band: Option<&mut [[u8; 14]]>|
         -> Result<()> {
            let mut working = vec![[0.0; 14]; TILE];
            let mut graph_work = vec![[0.0; 14]; if needs_graph { TILE } else { 0 }];
            let ids: Vec<_> = (0..TILE as isize).collect();
            let mut texels = Vec::with_capacity(if needs_graph { TILE } else { 0 });
            let mut uv = Vec::with_capacity(TILE);
            for (local_tile, out) in out_band.chunks_mut(TILE).enumerate() {
                let local_start = local_tile * TILE;
                let start = band_start + local_start;
                uv.clear();
                uv.extend((start..start + out.len()).map(|index| {
                    [
                        (index % side) as f64 / edge,
                        1.0 - (index / side) as f64 / edge,
                    ]
                }));
                let result = &mut working[..out.len()];
                let graph_work = &mut graph_work[..if needs_graph { out.len() } else { 0 }];
                if needs_graph {
                    texels.clear();
                    texels.extend(start as i64..(start + out.len()) as i64);
                }
                let tile_written: &mut [u8] = match written_band.as_deref_mut() {
                    Some(slice) => &mut slice[local_start..local_start + out.len()],
                    None => &mut [],
                };
                self.tile(
                    &TileCoordinates {
                        side,
                        uv: &uv,
                        ids: &ids[..out.len()],
                        texels: &texels,
                        surface,
                        start,
                        mask_coordinates: RefCell::default(),
                        anchors: RefCell::default(),
                    },
                    result,
                    graph_work,
                    tile_written,
                )?;
                if let Some(graph) = &self.graph {
                    if let Some(source) = graph_band.as_deref_mut() {
                        pack_bake_pixels(result, &mut source[local_start..local_start + out.len()], false);
                    }
                    graph.evaluate(result, &texels, side, None, surface.and_then(|scene| scene.atlas.positions()), graph_work)?;
                    pack_material_pixels(graph_work, out, true);
                } else {
                    pack_material_pixels(result, out, true);
                }
            }
            Ok(())
        };
        if workers <= 1 {
            bake_band(0, &mut pixels, (!written.is_empty()).then_some(written.as_mut_slice()), graph_source.as_deref_mut())?;
        } else {
            let tiles_per = tile_count.div_ceil(workers);
            let band_len = tiles_per * TILE;
            let mut out_iter = pixels.chunks_mut(band_len);
            let mut written_iter = (!written.is_empty()).then(|| written.chunks_mut(band_len));
            let mut graph_iter = graph_source.as_deref_mut().map(|g| g.chunks_mut(band_len));
            std::thread::scope(|scope| -> Result<()> {
                let mut jobs = Vec::with_capacity(workers);
                let mut band_start = 0;
                for out_band in &mut out_iter {
                    let len = out_band.len();
                    let w_band = written_iter.as_mut().and_then(Iterator::next);
                    let g_band = graph_iter.as_mut().and_then(Iterator::next);
                    let start = band_start;
                    band_start += len;
                    let run = &bake_band;
                    jobs.push(scope.spawn(move || run(start, out_band, w_band, g_band).map_err(|e| e.to_string())));
                }
                for job in jobs {
                    job.join().map_err(|_| "材质烘焙工作线程异常退出")??;
                }
                Ok(())
            })?;
        }
        Ok(BakePixels {
            maps: pixels,
            graph_source,
            written,
        })
    }
}

fn material_catalog() -> Result<Value> {
    Ok(serde_json::from_str(include_str!(
        "uv-selection-wasm/src/material_graph/catalog.json"
    ))?)
}

pub fn bake_material_fills(config: &Path) -> Result<()> {
    let directory = config.parent().ok_or("烘焙配置路径无效")?;
    bake_material_fills_input(BufReader::new(File::open(config)?), directory)
}

pub fn bake_material_fills_input(input: impl std::io::Read, directory: &Path) -> Result<()> {
    let Job {
        source,
        paint,
        assets,
        material_plan,
        fill_material_plans,
        surface_sources,
        render_view,
        out,
        mut inputs,
    } = serde_json::from_reader(input)?;
    let step = if inputs.draft { 4 } else { 1 };
    let transferred=!paint.uv_transfers.is_empty();
    let has_requested_surface = transferred || paint.layers.iter().any(|layer| {
        layer["fillProjection"]["mode"] == "triplanar"
            || layer["kind"] == "decal"
            || layer["kind"] == "paint"
            || layer["maskEffects"]
                .as_array()
                .is_some_and(|effects| !effects.is_empty())
            || layer["maskStrokes"]
                .as_array()
                .is_some_and(|strokes| !strokes.is_empty())
    });
    let decal_scope = paint.layers.iter().any(|layer| {
        layer["space"] == "uv" || !layer["projector"].is_null() || layer["kind"] == "paint"
    });
    let ordinary = || {
        MaterialAtlas::bake_masks(
            source.cache_run.clone(),
            source.bundle.clone(),
            source.material.clone(),
            step,
        )
    };
    let mut stack = Stack::prepare(
        paint,
        &assets,
        material_plan,
        fill_material_plans,
        DocumentRasters::baking(directory.to_owned()),
        StackOptions {
            side: crate::glb_surface_cache::ATLAS / step,
            current: inputs.model_fingerprint.as_deref().unwrap_or("original"),
            inspect: None, isolated: None,
        },
        None,
    )?;
    println!("material-bake");
    let surface_texture = transferred || stack.projection_normals().is_some() || stack.graph_needs_positions();
    let ordinary_masks = (!has_requested_surface && !surface_texture).then(ordinary).transpose()?;
    let surface_scope = surface_texture
        || decal_scope
        || stack
            .layers
            .iter()
            .flatten()
            .any(|layer| layer.mask_plan.generated());
    let (side, pixels, masks) = if surface_scope
        || stack
            .layers
            .iter()
            .flatten()
            .any(|layer| layer.decal.is_some() || layer.has_mask_operations())
    {
        let current_binding = inputs.model_fingerprint.as_deref().unwrap_or("original");
        let scene = stack.load_scene(
            source,
            step,
            !surface_scope,
            &surface_sources,
            current_binding,
            None,
            None,
        )?;
        let side = scene.atlas.side;
        let mut pixels = stack.bake(side, Some(&scene), true)?;
        if surface_texture {
            extend_bake_gutter(
                &scene.atlas,
                &mut pixels.maps,
                pixels.graph_source.as_deref_mut(),
                32 / step,
            );
        }
        let atlas = Arc::try_unwrap(scene.atlas).map_err(|_| "烘焙的 UV 图集仍在使用")?;
        let masks = atlas.into_masks(std::mem::take(&mut pixels.written), surface_scope);
        (side, pixels, masks)
    } else {
        let (side, masks) = match ordinary_masks {
            Some(masks) => masks,
            None => ordinary()?,
        };
        (side, stack.bake(side, None, true)?, masks)
    };
    inputs.asset_fingerprints = assets.into_keys().collect();
    write_bake(
        Config {
            out,
            render_view,
            base: stack.encoded_base,
            inputs,
        },
        [side, side],
        &pixels.maps,
        pixels.graph_source.as_deref(),
        masks.each_ref().map(Vec::as_slice),
    )
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct MaterialPreview {
    source: Source,
    paint: Paint,
    assets: IndexMap<String, PathBuf>,
    material_plan: Option<Value>,
    #[serde(default)]
    fill_material_plans: HashMap<String, Value>,
    #[serde(default)]
    surface_sources: HashMap<String, SurfaceSource>,
    model_fingerprint: Option<String>,
    inspect_mask: Option<String>,
    isolated_layer: Option<String>,
    #[serde(default)]
    uv_guide: bool,
    live_resolution: usize,
    live_format: String,
}

struct PreparedPreview {
    stack: Stack,
    source: Source,
    surface_sources: HashMap<String, SurfaceSource>,
    model_fingerprint: Option<String>,
    uv_guide: bool,
    live_format: String,
    step: usize,
    gutter: usize,
}

impl MaterialPreview {
    fn write(self, mut resources: Option<&mut PreviewResources>, output: impl Write) -> Result<()> {
        self.prepare(resources.as_deref_mut())?.write(resources, None, output)
    }

    fn prepare(self, resources: Option<&mut PreviewResources>) -> Result<PreparedPreview> {
        let Self {
            source, paint, assets, material_plan, fill_material_plans, surface_sources,
            model_fingerprint, inspect_mask, isolated_layer, uv_guide, live_resolution, live_format,
        } = self;
        if ![256, 512, 4096].contains(&live_resolution) {
            return Err("实时贴图分辨率无效".into());
        }
        let step = crate::glb_surface_cache::ATLAS / live_resolution;
        let inspecting = inspect_mask.is_some();
        let transferred=!paint.uv_transfers.is_empty();
        let current = model_fingerprint.as_deref().unwrap_or("original");
        let stack = Stack::prepare(
            paint, &assets, material_plan, fill_material_plans, DocumentRasters::default(),
            StackOptions { side: live_resolution, current, inspect: inspect_mask, isolated: isolated_layer },
            resources,
        )?;
        let surface_texture = transferred || stack.projection_normals().is_some() || stack.graph_needs_positions();
        let gutter = if surface_texture && !inspecting { 32 / step } else { 0 };
        Ok(PreparedPreview {
            stack, source, surface_sources, model_fingerprint, uv_guide, live_format, step, gutter,
        })
    }
}

impl PreparedPreview {
    fn write(
        self, resources: Option<&mut PreviewResources>, coverage: Option<Arc<MaterialAtlas>>, output: impl Write,
    ) -> Result<()> {
        let Self {
            mut stack, source, surface_sources, model_fingerprint, uv_guide, live_format, step, gutter,
        } = self;
        let current = model_fingerprint.as_deref().unwrap_or("original");
        let scene = stack.load_scene(source, step, false, &surface_sources, current, resources, coverage)?;
        match live_format.as_str() {
            "legacy" => stack.write_preview::<6>(&scene, gutter, uv_guide, output),
            "pbr8" => stack.write_preview::<15>(&scene, gutter, uv_guide, output),
            _ => Err("实时贴图格式无效".into()),
        }
    }
}

impl Stack {
    fn write_preview<const STRIDE: usize>(
        &self, scene: &ProjectionScene, gutter: usize, uv_guide: bool, mut output: impl Write,
    ) -> Result<()> {
        let atlas = &scene.atlas;
        let side = atlas.side;
        let mut pixels = self.bake::<STRIDE>(side, Some(scene), false)?;
        if gutter != 0 {
            extend_bake_gutter(atlas, &mut pixels.maps, None, gutter);
        }
        finish_live(&mut pixels.maps, side, side, &atlas.protected, &atlas.collision, &pixels.written,
            uv_guide.then_some(atlas.allowed.as_slice()));
        output.write_all(pixels.maps.as_flattened())?;
        Ok(output.flush()?)
    }
}

/// Convert the existing PBR preview frame to a channel proof at the same resolution.
pub fn preview_channel_png(side: u32, packed: &[u8], channel: &str) -> Result<Vec<u8>> {
    if !matches!(side, 256 | 512) || packed.len() != side as usize * side as usize * 15 {
        return Err("预览像素不完整".into());
    }
    let map = CHANNELS.iter().find(|map| map.name == channel).ok_or("未知预览通道")?;
    // The live frame inserts an atlas status byte between roughness and normal.
    let start = map.start + usize::from(map.start >= 5);
    let kind = match channel {
        "color" => png::ColorType::Rgba,
        _ if map.samples == 3 => png::ColorType::Rgb,
        _ => png::ColorType::Grayscale,
    };
    let srgb = matches!(channel, "color" | "emission");
    let info = crate::document_png::document_png_info(side, side, kind, srgb as u8, &[]);
    let mut png = Vec::new();
    crate::document_png::encode_scanlines(info, &mut png, |stream| {
        let mut row = Vec::with_capacity(side as usize * 4);
        for line in packed.chunks_exact(side as usize * 15) {
            row.clear();
            for texel in line.chunks_exact(15) {
                row.extend_from_slice(&texel[start..start + map.samples]);
                if kind == png::ColorType::Rgba {
                    row.push(texel[13]);
                }
            }
            stream.write_all(&row)?;
        }
        Ok(())
    })?;
    Ok(png)
}

#[test]
fn preview_channels_skip_status_and_preserve_color_space_and_alpha() {
    use png::ColorType::{Grayscale, Rgb, Rgba};
    let pixel = [10, 20, 30, 40, 50, 7, 60, 70, 80, 90, 100, 110, 120, 130, 140];
    let frame = pixel.repeat(256 * 256);
    for (channel, kind, samples, srgb) in [
        ("color", Rgba, &[10, 20, 30, 130][..], true),
        ("metallic", Grayscale, &[40], false),
        ("roughness", Grayscale, &[50], false),
        ("normal", Rgb, &[60, 70, 80], false),
        ("height", Grayscale, &[90], false),
        ("emission", Rgb, &[100, 110, 120], true),
        ("alpha", Grayscale, &[130], false),
        ("ao", Grayscale, &[140], false),
    ] {
        let bytes = preview_channel_png(256, &frame, channel).unwrap();
        let mut reader = png::Decoder::new(std::io::Cursor::new(bytes)).read_info().unwrap();
        assert_eq!(reader.info().srgb.is_some(), srgb, "{channel}");
        let mut decoded = vec![0; reader.output_buffer_size().unwrap()];
        let info = reader.next_frame(&mut decoded).unwrap();
        assert_eq!(info.color_type, kind);
        assert_eq!(decoded, samples.repeat(256 * 256), "{channel}");
    }
    assert!(preview_channel_png(256, &frame, "invalid").is_err());
    assert!(preview_channel_png(512, &frame, "color").is_err());
    assert!(preview_channel_png(256, &frame[1..], "color").is_err());
}

pub fn write_material_preview(input: impl Read, output: impl Write) -> Result<()> {
    let config: Value = serde_json::from_reader(input)?;
    if config["directCoverage"] == true {
        return direct_coverage::LiveCoverage::default().render(config, None, output);
    }
    let preview: MaterialPreview = serde_json::from_value(config)?;
    let mut resources = (preview.live_resolution < 4096).then(PreviewResources::new);
    preview.write(resources.as_mut(), output)
}

pub fn run_material_previews(mut input: impl BufRead, mut output: impl Write) -> Result<()> {
    let mut resources = PreviewResources::new();
    let mut files = LiveFiles::default();
    let mut direct = direct_coverage::LiveCoverage::default();
    let mut line = String::new();
    while input.read_line(&mut line)? != 0 {
        let job = PreviewJob::from_line(&line)?;
        line.clear();
        if job.check_inputs {
            if let Err(error) = files.verify(&job.config) {
                write_live_reply(&mut output, job.id, error.as_bytes(), true, false)?;
                continue;
            }
        }
        let mut bytes = Vec::new();
        let result = if job.check_inputs && job.config["directCoverage"] == true {
            direct.render(job.config, Some(&mut resources), &mut bytes)
        } else {
            match serde_json::from_value::<MaterialPreview>(job.config) {
                Ok(preview) if preview.live_resolution != 4096 => preview.write(Some(&mut resources), &mut bytes),
                Ok(_) => Err("4K 材质预览需要独立的合成进程".into()),
                Err(error) => Err(error.into()),
            }
        };
        match result {
            Ok(()) => write_live_reply(&mut output, job.id, &bytes, false, false)?,
            Err(error) => write_live_reply(&mut output, job.id, error.to_string().as_bytes(), true, false)?,
        }
    }
    Ok(())
}
