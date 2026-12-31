//! Bake material fills, decals and their masked folders in Rust.
mod decal;
mod documents;
mod mask_brush;
mod mask_strokes;
mod mask_surface;
mod paint_layers;
mod preview_patch;
mod sparse_preview;
mod uv_transfer;
pub use uv_transfer::prepare_uv_tile;

use self::decal::Decal;
use self::documents::{DocumentImage, DocumentRasters, PreviewDocument};
use self::mask_strokes::MaskStroke;
use self::mask_surface::MaskSurfaces;
use self::paint_layers::PaintLayer;
use crate::fill_frames::{RegisteredFillFrames, Request as FillFramesRequest};
use crate::fill_projection::{finish_coverage, finish_normals, Samples};
use crate::fill_tile::{AxisSamples, ProjectedTile, ProjectionSettings};
use crate::mask_replay::MaskPixels;
use crate::material_atlas::{AtlasDetail, BakeScope, FixedTop, MaterialAtlas};
use crate::material_bake_output::{write_bake, Config, Inputs};
use crate::material_channels::{Channel, Pixel, CHANNELS, LIVE_STRIDE};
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

mod channel_png;
pub use channel_png::{preview_channel_png, preview_region_png, preview_sized_png};
mod color_filters;
mod direct_coverage;
mod texture_export;
pub(crate) use texture_export::export_texture_value;
pub use texture_export::export_texture;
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
    #[serde(default, deserialize_with = "uv_transfer::read_history")]
    uv_transfers: Vec<uv_transfer::LayoutChange>,
    base: Value,
    #[serde(default)]
    base_channels: Value,
    thumbnail_base: Option<Value>,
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

fn material_base(base: &Value, switches: &Value) -> Result<(WorkingPixel, Pixel)> {
    let mut linear = [0.0; 14];
    let mut encoded = [0; 14];
    for c in CHANNELS.iter() {
        let value = base.get(c.name).filter(|_| switches[c.name] != false).unwrap_or(c.default);
        let offsets = c.start..c.start + c.samples;
        channel_value(c, value)?.store_base(&mut linear[offsets.clone()], &mut encoded[offsets]);
    }
    Ok((linear, encoded))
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

#[derive(Deserialize)]
struct GeometryMask {
    objects: std::collections::HashSet<i64>,
    exclude: bool,
}

impl GeometryMask {
    fn allows(&self, scene: &ProjectionScene, pixel: usize) -> bool {
        scene.atlas.owner.get(pixel).and_then(|face| scene.mesh.as_ref()?.objects.get(face as usize))
            .is_some_and(|id| self.objects.contains(&id) != self.exclude)
    }
}

struct Layer {
    geometry: Option<GeometryMask>,
    layout: uv_transfer::Binding,
    id: String,
    color_filters: Option<color_filters::Filters>,
    data_filters: Vec<color_filters::DataFilter>,
    data_input_only: bool,
    anchor_channels: u8,
    input_only: bool,
    inspection: Option<Box<WorkingPixel>>,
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

#[derive(Clone)]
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
    // Consecutive atlas texels with identity IDs, unlike gathered sparse edits.
    grid: bool,
    side: usize,
    uv: &'a [[f64; 2]],
    ids: &'a [isize],
    texels: &'a [i64],
    surface: Option<&'a ProjectionScene>,
    start: usize,
    // Only independent UV filters need the neighboring rows in this view.
    filter_band: Option<&'a TileCoordinates<'a>>,
    mask_coordinates: RefCell<mask_strokes::TileCoordinates>,
    anchors: RefCell<HashMap<String, PaintAnchors>>,
    below: RefCell<Vec<WorkingPixel>>,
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
            tile.accumulate(&mut self.values, axis, |i, c| graph[i][column + c], samples, None, normal);
        } else if let Some(document) = &fill.document {
            let ink = document.sample::<C>(&samples.uv, true, true)?;
            let opacity = self.coverage.as_deref_mut().expect("projected document has coverage");
            tile.accumulate(
                &mut self.values, axis, |i, c| ink.values[i][c], samples,
                Some((opacity, Samples::Single(&ink.alpha))), normal,
            );
        } else {
            let field = sample::<C>(
                fill.texture.as_ref().expect("projected fill has a map"),
                image_uv, true, matches!(fill.constant, ValueInput::Srgb(_)),
            )?;
            tile.accumulate(
                &mut self.values, axis, |i, c| field[i][c] as f32, samples, None, normal,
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

// A proxy atlas is already sampled in tile order. Convert just the
// current block, skipping blank runs without allocating a full f64 mask.
fn visit_atlas_mask(bytes: &[u8], mut visit: impl FnMut(usize, &mut [f64])) {
    const BLOCK: usize = 256;
    let mut values = [0.; BLOCK];
    for (index, chunk) in bytes.chunks(BLOCK).enumerate() {
        if chunk == &[0; BLOCK][..chunk.len()] { continue; }
        let weights = &mut values[..chunk.len()];
        for (dst, &byte) in weights.iter_mut().zip(chunk) {
            *dst = f64::from(crate::color_pixels::LINEAR_BYTES[byte as usize]);
        }
        visit(index * BLOCK, weights);
    }
}

#[test]
fn proxy_mask_preserves_sampled_values_across_empty_spans() {
    let mut bytes = vec![0; 1031];
    for (i, byte) in bytes.iter_mut().enumerate().skip(256).take(256) {
        *byte = i as u8;
    }
    bytes[1030] = 73;
    let mut output = vec![0.; bytes.len()];
    let mut visits = Vec::new();
    visit_atlas_mask(&bytes, |start, values| {
        visits.push(start);
        for (dst, &value) in output[start..].iter_mut().zip(values.iter()) {
            *dst = value * 0.69;
        }
        values.fill(-1.);
    });
    assert_eq!(visits, [256, 1024]);
    for (actual, byte) in output.into_iter().zip(bytes) {
        assert_eq!(actual, 0.69 * f64::from(crate::color_pixels::LINEAR_BYTES[byte as usize]));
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
        let coverage = self.authored_coverage(tile, ids, local_uv)?;
        let Some(mask) = &self.geometry else { return Ok(coverage) };
        let scene = tile.surface.ok_or("几何蒙版缺少模型表面")?;
        if scene.mesh.is_none() {return Err("几何蒙版缺少网格".into());}
        Ok(MaskCoverage::Wide(ids.iter().enumerate().map(|(i,&id)| {
            [if mask.allows(scene,tile.start+id as usize) {coverage.at(i)} else {0.}]
        }).collect()))
    }

    fn authored_coverage(
        &self, tile: &TileCoordinates<'_>, ids: &[isize], local_uv: Option<MaterialUv<'_>>,
    ) -> Result<MaskCoverage> {
        if let Some(band) = tile.filter_band.filter(|_| self.mask_plan.active()) {
            debug_assert!(local_uv.is_none() && ids.len() == tile.ids.len());
            let from = tile.start - band.start;
            let core = from..from + ids.len();
            return Ok(match self.authored_coverage(band, band.ids, None)? {
                MaskCoverage::Wide(v) => MaskCoverage::Wide(v[core].to_vec()),
                MaskCoverage::Narrow(v) => MaskCoverage::Narrow(v[core].to_vec()),
                value => value,
            });
        }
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
        } else if let Some(samples) = self.mask.as_ref().and_then(|mask| {
            let (bytes, size) = mask.bytes();
            if !tile.grid || self.layout.mask.is_some() || local_uv.is_some()
                || !std::ptr::eq(ids, tile.ids) || !matches!(tile.side, 4096 | 8192)
                || size != [tile.side; 2] || tile.start % tile.side != 0
            {
                return None;
            }
            crate::sampling::sample_grid_mask(bytes, tile.side, tile.uv)
        }) {
            MaskCoverage::Wide(samples)
        } else if let Some(mask) = &self.mask {
            // Flat decals carry local UVs. Other masks follow the registered
            // surface, including the exact source texel sampled by a preview.
            let mapped: Vec<_>;
            let uv = if let Some(map) = &self.layout.mask {
                mapped = ids.iter().map(|&i| map.uv(tile.start + i as usize).unwrap_or([0.; 2])).collect();
                MaterialUv::Wide(&mapped)
            } else if let Some(uv) = local_uv {
                uv
            } else if crate::material_resolution::proxy(tile.side) {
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
            if strokes.is_none() && self.mask_plan.row_blurs()
                && !ids.is_empty() && tile.start % tile.side == 0 && ids.len() % tile.side == 0
                && std::ptr::eq(ids, tile.ids)
            {
                let allowed = &scene.atlas.allowed[tile.start..tile.start + ids.len()];
                match &mut coverage {
                    MaskCoverage::Narrow(v) => self.mask_plan.blur_rows(v, allowed, tile.side),
                    MaskCoverage::Wide(v) => self.mask_plan.blur_rows(v.as_flattened_mut(), allowed, tile.side),
                    MaskCoverage::Constant(_) => unreachable!("active filters have per-texel coverage"),
                }
                return Ok(coverage);
            }
            let absolute_ids: Vec<_> = ids.iter().map(|&id| tile.start as isize + id).collect();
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
                    &scene.mask_cache,
                    &absolute_ids,
                    strokes.as_ref(),
                    &anchors, &tile.below.borrow(),
                    tile.start,
                    values,
                ),
                MaskCoverage::Wide(values) => self.mask_plan.apply_bake(
                    atlas,
                    mesh,
                    angles,
                    &scene.mask_cache,
                    &absolute_ids,
                    strokes.as_ref(),
                    &anchors, &tile.below.borrow(),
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
        if let MaskCoverage::Wide(rows) = coverage {
            let mut weights = rows.into_flattened();
            if self.opacity != 1. {
                for w in &mut weights { *w *= self.opacity; }
            }
            return Ok(weights);
        }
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
        fills: &[Fill],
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
        // Projected sources already sample their own UV coordinates. Only a
        // document overlay on a graph reads the original atlas coordinates.
        let uv = if self.graph.is_some() && fills.iter().any(|fill| fill.document.is_some()) {
            ids.iter().map(|&id| tile.uv[id as usize]).collect::<Vec<_>>()
        } else {
            Vec::new()
        };
        let absolute_ids: Vec<_> = ids.iter().map(|&id| (tile.start + id as usize) as isize).collect();
        let weights = self.weights(tile, &ids)?;
        for (&id, &weight) in ids.iter().zip(&weights) {
            written[id as usize] |= u8::from(weight > 0.0);
        }
        let include = |fill: &Fill| self.graph.is_some() || fill.has_map();
        let mut channels: Vec<_> = fills
            .iter()
            .map(|fill| include(fill).then(|| ProjectedChannel::new(fill, ids.len(), self.graph.is_some())))
            .collect();
        let normals = fills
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
                    graph_texels.push(absolute_ids[row as usize] as i64);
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
            for (channel, fill) in channels.iter_mut().zip(fills) {
                if let Some(channel) = channel {
                    channel.add(fill, &projected, axis, &samples, graph, &image_uv)?;
                }
            }
        }
        for (channel, fill) in channels.into_iter().zip(fills) {
            if let Some(channel) = channel {
                channel.apply(fill, result, &ids, &weights, &uv)?;
            } else {
                fill.apply_constant(result, &ids, &weights);
            }
        }
        Ok(())
    }

    fn apply_raw(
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
        if self.inspection.is_some() {
            return self.inspect(tile, tile.ids, None, result);
        }
        if self.anchor_channels != 0 {
            let mut anchor = PaintAnchors::default();
            if let Some(color) = self.channels.iter().find(|f| f.index == 0) {
                let coverage = self.anchor_channels & 1 != 0;
                let luminance = self.anchor_channels & 2 != 0;
                let transparent = coverage && color.document.is_some() && self.graph.is_none();
                if coverage && !transparent {
                    anchor.coverage = Some(self.weights(tile, tile.ids)?.into_iter()
                        .map(|w| (w * color.blend.opacity) as f32).collect());
                }
                if luminance || transparent {
                    // Isolate source color from the backdrop and its blend mode.
                    let isolated = Fill {
                        index: 0, constant: color.constant,
                        texture: color.texture.clone(), document: color.document.clone(),
                        blend: FillBlend::new(0, color.blend.opacity, "normal", None)?,
                    };
                    let mut sample = |base| -> Result<Vec<WorkingPixel>> {
                        let mut pixels = vec![[base; 14]; result.len()];
                        self.apply_fill(&mut pixels, tile, graph_work, &mut vec![0; result.len()],
                            std::slice::from_ref(&isolated))?;
                        Ok(pixels)
                    };
                    let black = sample(0.)?;
                    if transparent {
                        // The difference between white and black gives residual
                        // transparency, including the document's per-texel alpha.
                        anchor.coverage = Some(black.iter().zip(sample(1.)?)
                            .map(|(p,w)| (1. - (w[0] - p[0])).clamp(0.,1.)).collect());
                    }
                    if luminance {
                        anchor.luminance = Some(black.iter().map(|p|
                            crate::transfer::linear_luminance64([p[0] as f64, p[1] as f64, p[2] as f64]) as f32
                        ).collect());
                    }
                }
            }
            // The graph evaluates the same black backdrop for every scalar
            // anchor. Its isolated fills write distinct columns, so evaluate
            // them together. Keep standalone map and constant paths separate.
            let (slots, sources): (Vec<_>, Vec<_>) = self.channels.iter()
                .filter_map(|fill| fill.anchor_sample(self.anchor_channels)).unzip();
            let group = if self.graph.is_some() { sources.len().max(1) } else { 1 };
            for (slots, fills) in slots.chunks(group).zip(sources.chunks(group)) {
                let mut pixels = vec![[0.; 14]; result.len()];
                self.apply_fill(&mut pixels, tile, graph_work, &mut vec![0; result.len()], fills)?;
                for (&slot, fill) in slots.iter().zip(fills) {
                    anchor.extra[slot] = Some(pixels.iter().map(|p| p[fill.blend.column]).collect());
                }
            }
            tile.anchors.borrow_mut().insert(self.id.clone(), anchor);
        }
        if self.input_only { return Ok(()); }
        self.apply_fill(result, tile, graph_work, written, &self.channels)
    }

    fn apply_fill(
        &self,
        result: &mut [WorkingPixel],
        tile: &TileCoordinates<'_>,
        graph_work: &mut [WorkingPixel],
        written: &mut [u8],
        fills: &[Fill],
    ) -> Result<()> {
        if let Some(settings) = &self.projection {
            return self.apply_projected(
                result,
                tile,
                graph_work,
                written,
                fills,
                settings,
                tile.surface
                    .expect("triplanar layer has a registered surface"),
            );
        }
        // No spatial effect or per-pixel ink can read across these spans.
        if tile.grid && self.layout.mask.is_none() && self.geometry.is_none()
            && self.graph.is_none() && !self.has_mask_operations() && !fills.iter().any(Fill::has_map)
        {
            if let Some(mask) = &self.mask {
                let blend = |start: usize, weights: &mut [f64]| {
                    let ids = &tile.ids[start..start + weights.len()];
                    if self.opacity != 1. {
                        for v in weights.iter_mut() { *v *= self.opacity; }
                    }
                    for fill in fills { fill.apply_constant(result, ids, weights); }
                };
                if let Some(bytes) = mask.atlas_mask() {
                    let span = tile.start..tile.start + tile.ids.len();
                    visit_atlas_mask(&bytes[span], blend);
                    return Ok(());
                }
                let (bytes, size) = mask.bytes();
                if matches!(tile.side, 4096 | 8192) && size == [tile.side; 2]
                    && crate::sampling::visit_grid_mask(bytes, tile.side, tile.uv, true, blend).is_some()
                {
                    return Ok(());
                }
            }
        }
        // A single hard rectangle on black has no contribution outside its
        // bounds. Keep the original blender, but only submit intersecting rows.
        if let Some(MaskStrokes::Rectangle(rect)) = &self.mask_strokes {
            if tile.grid && self.layout.strokes.is_empty() && self.mask_plan.base() == 0.
                && self.geometry.is_none() && self.graph.is_none() && !fills.iter().any(Fill::has_map)
            {
                let scene = tile.surface.expect("stroke masks have a registered atlas");
                rect.for_each_span(tile.side, tile.start, tile.ids.len(), |span, ink| {
                    let weight = self.opacity * f64::from(ink);
                    let mut weights = [0.; 256];
                    for ids in tile.ids[span].chunks(weights.len()) {
                        let first = tile.start + ids[0] as usize;
                        let allowed = &scene.atlas.allowed[first..first + ids.len()];
                        for (out, &ok) in weights.iter_mut().zip(allowed) {
                            *out = if ok != 0 { weight } else { 0. };
                        }
                        for fill in fills {
                            fill.apply_constant(result, ids, &weights[..ids.len()]);
                        }
                    }
                });
                return Ok(());
            }
        }
        let ids = tile.ids;
        let weights = self.weights(tile, ids)?;
        if self.mask_plan.generated() {
            for (written, &weight) in written.iter_mut().zip(&weights) {
                *written |= u8::from(weight > 0.0);
            }
        }
        if let Some(graph) = &self.graph {
            // The blender leaves zero-coverage fill texels untouched. Keep
            // position and document validation on the normal path, and
            // always evaluate a partially covered tile with its full halo.
            if !graph.needs_positions() && fills.iter().all(|fill| fill.document.is_none())
                && weights.iter().all(|&weight| weight == 0.0)
            {
                return Ok(());
            }
            let transferred = self.layout.image.as_ref()
                .map(|map| (0..tile.uv.len()).map(|i|map.uv(tile.start+i).unwrap_or([0.;2])).collect::<Vec<_>>());
            let uv = transferred.as_deref().unwrap_or(tile.uv);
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
            let mut overlays = uv_transfer::ChannelUvs::new(&self.layout, tile.uv, tile.start, None);
            for fill in fills {
                let uv = if fill.document.is_some() { overlays.for_channel(fill.index) } else { tile.uv };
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
        let repeat = self.tiling.is_some();
        let mut maps = uv_transfer::ChannelUvs::new(&self.layout, tile.uv, tile.start, self.tiling.as_ref());
        for fill in fills {
            if !fill.has_map() {
                fill.apply_constant(result, ids, &weights);
                continue;
            }
            let uv = maps.for_channel(fill.index);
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
    // Only evaluate the extra, premultiplied channel when requested by an anchor.
    fn anchor_sample(&self, flags: u8) -> Option<(usize, Self)> {
        let index = crate::material_stack::anchor_index(CHANNELS[self.index].name)?;
        if flags & (4 << index) == 0 { return None; }
        Some((index, Self { blend: self.blend.isolated(), ..self.clone() }))
    }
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
    reset_before: Option<usize>,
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
            .any(|layer| !layer.mask_plan.uv_filters_only() && layer.mask_plan.generated());
        let current_spatial = self.layers.iter().flatten().any(|layer| {
            matches!(&layer.mask_strokes, Some(MaskStrokes::Authored(strokes))
                if strokes.iter().any(|stroke| stroke.needs_mesh(current_binding)))
                || layer
                    .paint
                    .as_ref()
                    .is_some_and(|paint| paint.needs_mesh(current_binding))
        });
        let spatial_data = self.graph_needs_positions()
            || self.layers.iter().flatten().any(|layer| !layer.mask_plan.uv_filters_only());
        let current = self.layers.iter().flatten().filter_map(|layer| layer.decal.as_ref())
            .filter(|decal| decal.binding.is_none());
        let needs_mesh = self.layers.iter().flatten().any(|l| l.geometry.is_some()) || generated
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
            if atlas.side == 8192 {
                if step != 1 || detail != AtlasDetail::Coverage && atlas.positions().is_none() {
                    return Err("8K 采样表面不完整".into());
                }
            } else if detail != AtlasDetail::Coverage || atlas.side * step != crate::glb_surface_cache::ATLAS {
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
                    Some(paint.prepare(&atlas, &mut surfaces, &channels, &layer.layout.paint)?);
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

    // Use the same rule for previews, baked materials and the 8K channel
    // exporter. A reprojected mask or stroke also needs island edge padding,
    // independently of which channels happen to use image textures.
    fn needs_uv_gutter(&self, transferred: bool) -> bool {
        transferred || self.projection_normals().is_some() || self.graph_needs_positions()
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
        let inspecting = inspect.is_some();
        let thumbnail = paint.thumbnail_base.as_ref().filter(|_| isolated.is_some());
        let (planned, backdrop) = plan_material(&paint.layers, inspect, isolated)?;
        // The neutral thumbnail base must not enter a mask comparison,
        // pass-through adjustment or an anchor's upstream composite.
        let (linear_base, encoded_base) = match thumbnail {
            Some(gray) if !backdrop.needed => material_base(gray, &Value::Null)?,
            _ => material_base(&paint.base, &paint.base_channels)?,
        };
        let mut layers: Vec<Option<Layer>> = Vec::with_capacity(planned.len());
        let mut scopes: Vec<Vec<usize>> = Vec::with_capacity(planned.len());
        let mut fills = Vec::new();
        let mut spatial = material_plan.is_some() || inspecting;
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
            let mut mask_plan = MaskPlan::bake(
                mask_base as f32,
                &entry["maskEffects"],
                plan.effects,
                entry["maskStrokeOrder"] == "after",
            )?;
            mask_plan.bind_images(|asset,color_id| {
                let file = assets.get(asset).ok_or("蒙版效果引用的图片不存在")?;
                // ID masks need the same exact, full-resolution texels as a
                // data texture. Reuse its decode even for compact RGB images.
                if color_id { cache.bake_graph_image(file.clone(), "", preview.as_deref_mut()) }
                else if let Some(p) = preview.as_deref_mut() { p.preview_image(file.clone(),1) }
                else { cache.bake_image(file.clone(),1) }
            })?;
            let geometry = if entry["geometryMask"]["enabled"] == true {
                Some(serde_json::from_value(entry["geometryMask"].take())?)
            } else { None };
            let has_mask_operations = geometry.is_some() || mask_plan.active() || mask_strokes.is_some();
            spatial |= has_mask_operations || paint_layer.is_some();
            // Inspect a folder at its position in the parent stack, before its
            // own mask or any ancestor's opacity is applied.
            if group && !inspection {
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
            let wants_projection = !inspection && matches!(entry["fillProjection"]["mode"].as_str(), Some("triplanar" | "cylindrical" | "spherical" | "warp"));
            let decal = if entry["kind"] == "decal" {
                let art =
                    image(&entry["image"], 4, &mut cache, preview.as_deref_mut(), &mut spatial)?.ok_or("缺少贴花图片")?;
                Some(Decal::new(&entry, art, side, current)?)
            } else {
                None
            };
            let mut channels = Vec::new();
            let mut data_filters = Vec::new();
            for (channel_index, (channel, &amount)) in
                CHANNELS.iter().zip(&plan.channels).enumerate()
            {
                let needed = crate::material_stack::anchor_index(channel.name)
                    .is_some_and(|idx| plan.anchors & (4 << idx) != 0);
                if group || inspection || amount <= 0.0 || input_only && channel_index != 0 && !needed {
                    continue;
                }
                let document = entry["documentMaps"][channel.name].as_str()
                    .map(|id| {
                        documents.prepare(id, &paint.image_documents, assets, side, preview_document.as_deref_mut())?;
                        documents.image(id, channel.srgb)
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
                    .unwrap_or(channel.default);
                let mode = if channel.name == "color" {
                    &entry["blend"]
                } else {
                    &entry["channelBlend"][channel.name]
                };
                let mut blend = FillBlend::new(
                    channel.start,
                    amount,
                    if mode=="passthrough" {"normal"} else {mode.as_str().unwrap_or("normal")},
                    if !wants_projection
                        && (texture.is_some() || layer_graph.is_some() || document.is_some())
                        && channel.name == "normal"
                    {
                        rotation
                    } else {
                        None
                    },
                )?;
                if channel.samples==1 && color_filters::DataFilter::needed(&entry["layerEffects"],channel.name,mode) {
                    data_filters.push(color_filters::DataFilter::prepare(&entry["layerEffects"],channel.name,mode,&mut blend)?);
                } else if channel_index != 0 {
                    for effect in entry["layerEffects"].as_array().into_iter().flatten() {
                        if effect["kind"] == "levels" && effect["enabled"] == true && effect["channel"] == channel.name {
                            blend.levels.push((serde_json::from_value(effect.clone())?, effect["opacity"].as_f64().unwrap_or(1.)));
                        }
                    }
                }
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
                    image: decal.is_some() || layer_graph.is_some(),
                    maps: channels.iter().filter(|fill| fill.has_map())
                        .filter_map(|fill| uv_transfer::MapSource::from_layer(&entry, fill.index)).collect(),
                    mask: if mask.is_some() && !planar {
                        entry["mask"].as_str().map(str::to_owned)
                    } else { None },
                    strokes: mask_strokes.is_some(),
                    paint: paint_layer.is_some(),
                });
            }
            let color_filters = if let Some(fill) = channels.iter_mut().find(|f| f.index == 0) {
                color_filters::Filters::prepare(&entry["layerEffects"], fill, plan.anchors, input_only && data_filters.is_empty(), entry["blend"]=="passthrough")?
            } else { None };
            spatial |= color_filters.is_some() || !data_filters.is_empty();
            layers.push(Some(Layer {
                geometry,
                layout: uv_transfer::Binding::default(),
                id,
                anchor_channels: if color_filters.is_some() { 1 | (plan.anchors & !3) } else { plan.anchors },
                data_input_only: input_only && !data_filters.is_empty(),
                input_only: input_only && color_filters.is_none() && data_filters.is_empty(),
                color_filters, data_filters,
                inspection: if inspection {
                    let neutral = serde_json::json!({"color":"#000000","metallic":0,"roughness":0.5});
                    Some(Box::new(material_base(&neutral, &Value::Null)?.0))
                } else { None },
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
        cache.finish_preview(preview);
        Ok(Self {
            layers,
            fills,
            spatial,
            graph,
            linear_base,
            encoded_base,
            reset_before: backdrop.reset_before,
        })
    }

    fn tile(
        &self,
        tile: &TileCoordinates<'_>,
        result: &mut [WorkingPixel],
        graph_work: &mut [WorkingPixel],
        written: &mut [u8],
    ) -> Result<()> {
        // A uniform prefix has the same backdrop and weights everywhere.
        // Fold it through the ordinary blender, including its f32 rounding.
        let mut base = [self.linear_base];
        let mut remaining = self.fills.as_slice();
        while let Some((&idx, rest)) = remaining.split_first() {
            let Some(l) = self.layers[idx].as_ref() else { break };
            if !l.groups.is_empty() || l.inspection.is_some() || l.input_only || l.data_input_only
                || l.anchor_channels != 0 || l.color_filters.is_some() || !l.data_filters.is_empty()
                || l.geometry.is_some() || l.paint.is_some() || l.decal.is_some()
                || l.mask.is_some() || l.has_mask_operations() || l.graph.is_some()
                || l.projection.is_some() || l.channels.iter().any(Fill::has_map)
            { break; }
            let weight = l.opacity * f64::from(l.mask_plan.base());
            for fill in &l.channels { fill.apply_constant(&mut base, &[0], &[weight]); }
            remaining = rest;
        }
        result.fill(base[0]);
        let mut groups: Vec<GroupFrame> = Vec::new();
        let mut available: Vec<GroupFrame> = Vec::new();
        let mut reset = self.reset_before;
        for target in remaining.iter().map(Some).chain(std::iter::once(None)) {
            if reset.is_some_and(|root| target.is_none_or(|&index| index >= root)) {
                // Solo views may need a composite solely for an upstream anchor.
                // Preserve tile.anchors, but discard its colors and folder scopes.
                result.fill(self.linear_base);
                written.fill(0);
                groups.clear();
                reset = None;
            }
            let layer = target.and_then(|index| self.layers[*index].as_ref());
            if let Some(layer) = layer.filter(|l| l.input_only || l.data_input_only || l.color_filters.as_ref().is_some_and(|f| f.input_only)) {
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
                let folder=self.layers[group.index].as_ref().unwrap();
                if folder.mask_plan.needs_below() { tile.below.borrow_mut().clone_from(&group.backdrop); }
                folder.finish_group(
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
                if layer.inspection.is_some() {
                    written.fill(0);
                    return Ok(());
                }
            }
        }
        Ok(())
    }

    fn bake<const STRIDE: usize>(
        &self, side: usize, surface: Option<&ProjectionScene>, capture_graph: bool,
    ) -> Result<BakePixels<STRIDE>> {
        self.bake_rows(side, surface, capture_graph, 0..side)
    }

    fn bake_layout(&self, side: usize) -> (usize, usize) {
        // Overlap adjacent tiles by the longest active chain of neighborhood
        // filters, including filters inherited through lower-layer anchors.
        let mut depths = HashMap::new();
        let mut halo = 0;
        for layer in self.layers.iter().flatten() {
            let graph_rows = layer.graph.as_deref().map_or(0, BakeGraph::halo);
            let prior = if layer.mask_plan.needs_below() || layer.color_filters.as_ref().is_some_and(|f|f.pass)
                || layer.data_filters.iter().any(|f|f.pass) {halo} else {0};
            let data = layer.data_filters.iter().map(|f|f.plan.halo(side,&depths)).max().unwrap_or(0);
            let rows = prior.max(graph_rows) + layer.mask_plan.halo(side, &depths)
                + data.max(layer.color_filters.as_ref().map_or(0, |f| f.plan.halo(side, &depths)));
            depths.insert(layer.id.as_str(), rows.min(side));
            halo = halo.max(rows).min(side);
        }
        // The output graph runs on the composed layer stack. Its neighbours
        // must include those layers' own filter and graph dependencies.
        halo = (halo + self.graph.as_ref().map_or(0, BakeGraph::halo)).min(side);
        let margin = side * halo;
        let tile_size = if halo == 0 { 32768 } else {
            side * 32768usize.div_ceil(side).max((2 * halo).min(64))
        };
        (margin, tile_size)
    }

    // Independent UV filters can read their own halo. Projected or painted
    // layers can use subsets of IDs; pass-through filters may sample the stack.
    fn independent_filters(&self) -> bool {
        self.graph.as_ref().is_none_or(|graph| graph.halo() == 0)
            && self.layers.iter().flatten().all(|l| {
                l.graph.as_deref().is_none_or(|graph| graph.halo() == 0)
                    && l.local_color_filter() && l.data_filters.is_empty()
                    && (!l.mask_plan.active() || (l.mask_plan.uv_filters_only()
                        && l.projection.is_none() && l.paint.is_none() && l.decal.is_none()))
            })
    }

    // Retain absolute texel IDs and gather filter halos outside the output band.
    fn bake_rows<const STRIDE: usize>(
        &self, side: usize, surface: Option<&ProjectionScene>, capture_graph: bool,
        rows: std::ops::Range<usize>,
    ) -> Result<BakePixels<STRIDE>> {
        let offset = rows.start * side;
        let length = rows.len() * side;
        if !self.spatial {
            let mut linear = [[0.0; 14]];
            self.tile(
                &TileCoordinates {
                    side,
                    grid: false,
                    uv: &[[0.0, 0.0]],
                    ids: &[0],
                    texels: &[],
                    surface: None,
                    start: 0,
                    filter_band: None,
                    mask_coordinates: RefCell::default(),
                    anchors: RefCell::default(), below: RefCell::default(),
                },
                &mut linear,
                &mut [],
                &mut [],
            )?;
            let mut pixel = [[0; STRIDE]];
            pack_material_pixels(&linear, &mut pixel, true);
            return Ok(BakePixels {
                maps: vec![pixel[0]; length],
                graph_source: None,
                written: vec![0; if surface.is_some() { length } else { 0 }],
            });
        }
        let total = side * side;
        let (halo, tile_size) = self.bake_layout(side);
        let separate = halo > 0 && surface.is_some() && self.independent_filters();
        let margin = if separate { 0 } else { halo };
        let capacity = total.min(tile_size + 2 * margin);
        let input_size = total.min(tile_size + 2 * halo);
        let requested = crate::pixel_bands::bake_limit();
        // Include the expanded UVs and temporary filter planes in the worker budget.
        let footprint = if separate { capacity + (input_size - capacity) / 3 } else { capacity };
        let worker_limit = (1_048_576 / footprint).clamp(1, 8).min(requested);
        let mut pixels = vec![[0; STRIDE]; length];
        let needs_graph = self.graph.is_some()
            || self
                .layers
                .iter()
                .flatten()
                .any(|layer| layer.graph.is_some());
        let mut graph_source = (capture_graph && self.graph.is_some()).then(|| vec![[0; 14]; length]);
        let mut written = vec![0; if surface.is_some() { length } else { 0 }];
        let edge = (side - 1) as f64;
        let tile_count = length.div_ceil(tile_size);
        let workers = if tile_count > 1 {
            std::thread::available_parallelism().map_or(1, |n| n.get().min(tile_count).min(worker_limit))
        } else {
            1
        };
        // Dense indices are immutable and identical for all cores and halos.
        let ids: Vec<_> = (0..input_size as isize).collect();
        let bake_band = |band_start: usize,
                         out_band: &mut [[u8; STRIDE]],
                         mut written_band: Option<&mut [u8]>,
                         mut graph_band: Option<&mut [[u8; 14]]>|
         -> Result<()> {
            let mut working = vec![[0.0; 14]; capacity];
            let mut graph_work = vec![[0.0; 14]; if needs_graph { capacity } else { 0 }];
            let mut texels = Vec::with_capacity(if needs_graph { capacity } else { 0 });
            let mut uv = Vec::with_capacity(input_size);
            let mut marks = vec![0u8; if margin > 0 && written_band.is_some() { capacity } else { 0 }];
            for (local_tile, out) in out_band.chunks_mut(tile_size).enumerate() {
                let local_start = local_tile * tile_size;
                let first = offset + band_start + local_start;
                let start = first.saturating_sub(margin);
                let count = total.min(first + out.len() + margin) - start;
                let core = first - start..first - start + out.len();
                let input_start = first.saturating_sub(halo);
                let input_end = total.min(first + out.len() + halo);
                uv.clear();
                for row in input_start / side..input_end.div_ceil(side) {
                    let y = 1.0 - row as f64 / edge;
                    let start_x = input_start.saturating_sub(row * side);
                    let end_x = side.min(input_end - row * side);
                    uv.extend((start_x..end_x).map(|x| [x as f64 / edge, y]));
                }
                let result = &mut working[..count];
                let graph_work = &mut graph_work[..if needs_graph { count } else { 0 }];
                if needs_graph {
                    texels.clear();
                    texels.extend(start as i64..(start + count) as i64);
                }
                let tile_written = if margin == 0 {
                    written_band.as_deref_mut().map_or(&mut [][..], |slice| {
                        &mut slice[local_start..local_start + out.len()]
                    })
                } else if marks.is_empty() { &mut [][..] } else {
                    marks[..count].fill(0);
                    &mut marks[..count]
                };
                let filter_band = separate.then(|| TileCoordinates {
                    grid: true, side, uv: &uv, ids: &ids[..uv.len()], texels: &[], surface,
                    start: input_start, filter_band: None, mask_coordinates: RefCell::default(),
                    anchors: RefCell::default(), below: RefCell::default(),
                });
                let skip = start - input_start;
                self.tile(
                    &TileCoordinates {
                        side,
                        grid: true,
                        uv: &uv[skip..skip + count],
                        filter_band: filter_band.as_ref(),
                        ids: &ids[..count],
                        texels: &texels,
                        surface,
                        start,
                        mask_coordinates: RefCell::default(),
                        anchors: RefCell::default(), below: RefCell::default(),
                    },
                    result,
                    graph_work,
                    tile_written,
                )?;
                if margin > 0 {
                    if let Some(dst) = written_band.as_deref_mut() {
                        dst[local_start..local_start + out.len()].copy_from_slice(&marks[core.clone()]);
                    }
                }
                if let Some(graph) = &self.graph {
                    if let Some(source) = graph_band.as_deref_mut() {
                        pack_bake_pixels(&result[core.clone()], &mut source[local_start..local_start + out.len()], false);
                    }
                    graph.evaluate(result, &texels, side, None, surface.and_then(|scene| scene.atlas.positions()), graph_work)?;
                    pack_material_pixels(&graph_work[core], out, true);
                } else {
                    pack_material_pixels(&result[core], out, true);
                }
            }
            Ok(())
        };
        if workers <= 1 {
            bake_band(0, &mut pixels, (!written.is_empty()).then_some(written.as_mut_slice()), graph_source.as_deref_mut())?;
        } else {
            let tiles_per = tile_count.div_ceil(workers);
            let band_len = tiles_per * tile_size;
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
    let decal_scope = paint.layers.iter().any(|layer| {
        layer["space"] == "uv" || !layer["projector"].is_null() || layer["kind"] == "paint"
    });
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
    let surface_texture = stack.needs_uv_gutter(transferred);
    let surface_scope = stack.layers.iter().flatten().any(|l| l.geometry.is_some()) || surface_texture
        || decal_scope
        || stack
            .layers
            .iter()
            .flatten()
            .any(|layer| layer.mask_plan.generated() || layer.color_filters.is_some() || !layer.data_filters.is_empty());
    let (side, pixels, masks) = if surface_scope
        || stack
            .layers
            .iter()
            .flatten()
            .any(|layer| layer.decal.is_some() || layer.has_mask_operations())
    {
        let current_binding = inputs.model_fingerprint.as_deref().unwrap_or("original");
        // Reuse the live preview's proof that no layer reads 3D positions.
        // The delivery report still requires the original top eligibility.
        let coverage_only = !surface_scope
            && stack.surface_requirements(current_binding, false).0 == AtlasDetail::Coverage;
        let (coverage, scope) = if coverage_only {
            let (atlas, eligible) = MaterialAtlas::bake_masks(
                &source.cache_run, &source.bundle, &source.material, step,
            )?;
            (Some(Arc::new(atlas)), BakeScope::Projected(eligible))
        } else if surface_scope {
            (None, BakeScope::Surface)
        } else {
            (None, BakeScope::Top)
        };
        let scene = stack.load_scene(
            source,
            step,
            matches!(&scope, BakeScope::Top),
            &surface_sources,
            current_binding,
            None,
            coverage,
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
        let masks = atlas.into_masks(std::mem::take(&mut pixels.written), scope)?;
        (side, pixels, masks)
    } else {
        let (atlas, top) = MaterialAtlas::bake_masks(
            &source.cache_run, &source.bundle, &source.material, step,
        )?;
        let side = atlas.side;
        let masks = atlas.into_masks(vec![0; top.len()], BakeScope::Projected(top))?;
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

use crate::material_resolution::PREVIEW_SIDES;

impl MaterialPreview {
    fn write(self, mut resources: Option<&mut PreviewResources>, output: impl Write) -> Result<()> {
        self.prepare(resources.as_deref_mut())?.write(resources, None, output)
    }

    fn prepare(self, resources: Option<&mut PreviewResources>) -> Result<PreparedPreview> {
        let Self {
            source, paint, assets, material_plan, fill_material_plans, surface_sources,
            model_fingerprint, inspect_mask, isolated_layer, uv_guide, live_resolution, live_format,
        } = self;
        if !PREVIEW_SIDES.contains(&live_resolution) {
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
        let surface_texture = stack.needs_uv_gutter(transferred);
        let gutter = if surface_texture && !inspecting { 32 / step } else { 0 };
        Ok(PreparedPreview {
            stack, source, surface_sources, model_fingerprint, uv_guide, live_format, step, gutter,
        })
    }
}

// A worker reply or offline preview can take the packed pixels directly.
// File and pipe exports still write scanlines or a single complete frame.
enum PreviewTarget<'a> {
    Stream(&'a mut dyn Write),
    Frame(&'a mut Vec<u8>),
}

impl PreviewTarget<'_> {
    fn writer(&mut self) -> &mut dyn Write {
        match self {
            Self::Stream(output) => *output,
            Self::Frame(bytes) => *bytes,
        }
    }

    fn publish(self, pixels: Vec<u8>) -> std::io::Result<()> {
        match self {
            Self::Frame(bytes) => {
                *bytes = pixels;
                Ok(())
            }
            Self::Stream(output) => {
                output.write_all(&pixels)?;
                output.flush()
            }
        }
    }
}

#[test]
fn packed_preview_transfers_ownership_without_changing_stream_output() {
    fn check<const STRIDE: usize>() {
        let pixels = vec![[0x93_u8; STRIDE], [0x52; STRIDE], [0x06; STRIDE]];
        let address = pixels.as_ptr().cast::<u8>();
        let mut stream = Vec::new();
        PreviewTarget::Stream(&mut stream).publish(pixels.clone().into_flattened()).unwrap();
        let mut frame = Vec::new();
        PreviewTarget::Frame(&mut frame).publish(pixels.into_flattened()).unwrap();
        assert_eq!(frame.as_ptr(), address);
        assert_eq!(frame, stream);

        // A streamed detail preview can also be requested as one offline frame.
        let mut detail = Vec::new();
        let mut output = PreviewTarget::Frame(&mut detail);
        for row in stream.chunks_exact(STRIDE) {
            output.writer().write_all(row).unwrap();
        }
        assert_eq!(detail, stream);
    }
    check::<6>();
    check::<LIVE_STRIDE>();
}

impl PreparedPreview {
    fn write(
        self, resources: Option<&mut PreviewResources>, coverage: Option<Arc<MaterialAtlas>>, mut output: impl Write,
    ) -> Result<()> {
        self.emit(resources, coverage, PreviewTarget::Stream(&mut output))
    }

    fn emit(
        self, resources: Option<&mut PreviewResources>, coverage: Option<Arc<MaterialAtlas>>,
        output: PreviewTarget<'_>,
    ) -> Result<()> {
        let Self {
            mut stack, source, surface_sources, model_fingerprint, uv_guide, live_format, step, gutter,
        } = self;
        let current = model_fingerprint.as_deref().unwrap_or("original");
        let scene = stack.load_scene(source, step, false, &surface_sources, current, resources, coverage)?;
        match live_format.as_str() {
            "legacy" => stack.write_preview::<6>(&scene, gutter, uv_guide, output),
            "pbr8" => stack.write_preview::<LIVE_STRIDE>(&scene, gutter, uv_guide, output),
            _ => Err("实时贴图格式无效".into()),
        }
    }
}

impl Stack {
    // The wire format is bottom-up. Preserve the full bake's tile boundaries
    // and filter halos while overlapping composition with compression. A
    // rendezvous channel limits storage to one band on either side.
    fn stream_preview<const STRIDE: usize>(
        &self, scene: &ProjectionScene, uv_guide: bool, active: Option<&[bool]>,
        mut consume: impl FnMut(&[u8],usize) -> std::io::Result<()>,
    ) -> Result<()> {
        let atlas = &scene.atlas;
        let side = atlas.side;
        let tile_rows = self.bake_layout(side).1 / side;
        let bands = delta_bands::preview_bands(side, tile_rows, active);
        std::thread::scope(|scope| -> Result<()> {
            let (tx, rx) = std::sync::mpsc::sync_channel(0);
            let producer = scope.spawn(move || -> std::result::Result<(), String> {
                for (top, end, dirty) in bands.into_iter().rev() {
                    if !dirty {
                        if tx.send((Vec::new(), (end-top)*side*STRIDE)).is_err() { break; }
                        continue;
                    }
                    let span = top * side..end * side;
                    let mut band = self.bake_rows::<STRIDE>(side, Some(scene), false, top..end)
                        .map_err(|e| e.to_string())?;
                    finish_live(&mut band.maps, side, end - top,
                        &atlas.protected[span.clone()], &atlas.collision[span.clone()],
                        &band.written, uv_guide.then(|| &atlas.allowed[span]));
                    if tx.send((band.maps,0)).is_err() {
                        break;
                    }
                }
                Ok(())
            });
            for (maps,skip) in rx {
                consume(maps.as_flattened(),skip)?;
            }
            producer.join().map_err(|_| "材质合成线程异常退出")??;
            Ok(())
        })
    }

    fn write_preview<const STRIDE: usize>(
        &self, scene: &ProjectionScene, gutter: usize, uv_guide: bool, mut output: PreviewTarget<'_>,
    ) -> Result<()> {
        let atlas = &scene.atlas;
        let side = atlas.side;
        if side == 4096 && gutter == 0 {
            let output = output.writer();
            self.stream_preview::<STRIDE>(scene, uv_guide, None, |bytes,_|output.write_all(bytes))?;
            return Ok(output.flush()?);
        }
        let mut pixels = self.bake::<STRIDE>(side, Some(scene), false)?;
        if gutter != 0 {
            extend_bake_gutter(atlas, &mut pixels.maps, None, gutter);
        }
        finish_live(&mut pixels.maps, side, side, &atlas.protected, &atlas.collision, &pixels.written,
            uv_guide.then_some(atlas.allowed.as_slice()));
        Ok(output.publish(pixels.maps.into_flattened())?)
    }
}

mod delta_bands;
pub use delta_bands::write_material_delta;

pub fn write_material_preview(input: impl Read, output: impl Write) -> Result<()> {
    write_preview_config(serde_json::from_reader(input)?,output)
}

fn write_preview_config(config: Value, mut output: impl Write) -> Result<()> {
    if config["directCoverage"] == true {
        return direct_coverage::LiveCoverage::default().render(
            config, None, PreviewTarget::Stream(&mut output),
        );
    }
    let mask_edit = config.get("liveMaskPatch").and_then(Value::as_u64);
    let patch = config.get("livePatch").cloned().map(serde_json::from_value).transpose()?;
    let preview: MaterialPreview = serde_json::from_value(config)?;
    if let Some(index) = mask_edit {
        return preview.write_mask_edit(index.try_into()?, output);
    }
    if let Some(patch) = patch {
        return preview.prepare(None)?.write_patch(patch, output);
    }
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
            direct.render(job.config, Some(&mut resources), PreviewTarget::Frame(&mut bytes))
        } else {
            match serde_json::from_value::<MaterialPreview>(job.config) {
                Ok(preview) if preview.live_resolution != 4096 => preview
                    .prepare(Some(&mut resources))
                    .and_then(|prepared| prepared.emit(
                        Some(&mut resources), None, PreviewTarget::Frame(&mut bytes),
                    )),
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

#[test]
fn compare_mask_inspection_reads_the_material_before_parent_opacity() {
    use serde_json::json;

    let side = 256;
    let scene = ProjectionScene {
        atlas: Arc::new(MaterialAtlas::test_plane(side)),
        mesh: None, frames: None, mask_angles: Vec::new(),
        mask_cache: Mutex::default(), references: HashMap::new(),
    };
    for kind in ["fill", "group"] {
        for (roughness, undercoat, expected) in [(0.85, false, 255), (0.1, false, 0), (0.1, true, 255)] {
            let paint = json!({
                "base":{"color":"#ff0000","roughness":roughness,"alpha":0.2},
                "layers":[
                    {"id":"outer","kind":"group","visible":true,"opacity":0.25},
                    {"id":"under","kind":"fill","parentId":"outer","visible":undercoat,
                     "channels":{"roughness":true},"values":{"roughness":0.9}},
                    {"id":"target","kind":kind,"parentId":"outer","visible":true,
                     "channels":{"color":true},"maskEffects":[
                        {"kind":"compare","enabled":true,"opacity":1,"input":"roughness",
                         "against":"value","test":"greater","threshold":0.5,"tolerance":0,
                         "softness":0.1,"blend":"replace"}
                     ]}
                ]
            });
            let stack = Stack::prepare(
                serde_json::from_value(paint).unwrap(),
                &IndexMap::new(), None, HashMap::new(), DocumentRasters::default(),
                StackOptions {side, current:"original", inspect:Some("target".into()), isolated:None}, None,
            ).unwrap();
            let rows = stack.bake_rows::<LIVE_STRIDE>(side, Some(&scene), false, 128..129).unwrap();
            assert_eq!(rows.maps[128][..3], [expected; 3], "{kind}: {roughness}, {undercoat}");
            assert_eq!(rows.maps[128][13], 255);
        }
    }
}

#[test]
fn thumbnail_gray_does_not_replace_comparison_or_anchor_inputs() {
    use serde_json::json;
    let side = 256;
    let scene = ProjectionScene {
        atlas: Arc::new(MaterialAtlas::test_plane(side)),
        mesh: None, frames: None, mask_angles: Vec::new(),
        mask_cache: Mutex::default(), references: HashMap::new(),
    };
    for (roughness, enabled) in [(0.9, true), (0.1, false)] {
        let paint = json!({
            "base":{"color":"#000000","roughness":roughness},
            "thumbnailBase":{"color":"#383838","metallic":0,"roughness":0.5},
            "layers":[
                {"id":"source","kind":"fill","visible":true,"anchorPoint":true,
                 "channels":{"color":true},"values":{"color":"#ff0000"},"maskEffects":[
                    {"kind":"compare","enabled":true,"opacity":1,"input":"roughness",
                     "against":"value","test":"greater","threshold":0.5,"tolerance":0,
                     "softness":0.1,"blend":"replace"}
                 ]},
                {"id":"target","kind":"fill","visible":true,
                 "channels":{"color":true},"values":{"color":"#ffffff"},"maskEffects":[
                    {"kind":"anchor","enabled":true,"opacity":1,"source":"source","channel":"coverage","blend":"replace"}
                 ]},
                {"id":"plain","kind":"fill","visible":true,"opacity":0.0,
                 "channels":{"color":true},"values":{"color":"#ff0000"}}
            ]
        });
        for (id, expected) in [
            ("source", if enabled { [255,0,0] } else { [0;3] }),
            ("target", if enabled { [255;3] } else { [0;3] }),
            ("plain", [56;3]),
        ] {
            let stack = Stack::prepare(
                serde_json::from_value(paint.clone()).unwrap(),
                &IndexMap::new(), None, HashMap::new(), DocumentRasters::default(),
                StackOptions {side, current:"original", inspect:None, isolated:Some(id.into())}, None,
            ).unwrap();
            let rows = stack.bake_rows::<LIVE_STRIDE>(side, Some(&scene), false, 128..129).unwrap();
            assert_eq!(rows.maps[128][..3], expected, "{id}: {roughness}");
        }
    }
}

#[test]
fn anchor_views_keep_the_source_backdrop_out_of_the_selected_layer() {
    use serde_json::json;

    let side = 256;
    let scene = ProjectionScene {
        atlas: Arc::new(MaterialAtlas::test_plane(side)),
        mesh: None, frames: None, mask_angles: Vec::new(),
        mask_cache: Mutex::default(), references: HashMap::new(),
    };
    for (blend, channel, mask, solo) in [("normal", "coverage", 255, 255), ("passthrough", "luminance", 18, 76)] {
        let mut paint = json!({
            "base":{"color":"#000000","roughness":0.1},
            "layers":[
                {"id":"outer","kind":"group","visible":true,"opacity":0.25},
                {"id":"under","kind":"fill","parentId":"outer","visible":true,
                 "channels":{"roughness":true,"color":true},"values":{"roughness":0.9,"color":"#0000ff"}},
                {"id":"source","kind":"fill","parentId":"outer","visible":true,"anchorPoint":true,
                 "channels":{"color":true},"blend":blend,"values":{"color":"#ff0000"},"maskEffects":[
                    {"kind":"compare","enabled":true,"opacity":1,"input":"roughness",
                     "against":"value","test":"greater","threshold":0.5,"tolerance":0,
                     "softness":0.1,"blend":"replace"}
                 ]},
                {"id":"target","kind":"fill","parentId":"outer","visible":true,
                 "channels":{"color":true},"values":{"color":"#ffffff"},"maskEffects":[
                    {"kind":"anchor","enabled":true,"opacity":1,"source":"source","channel":channel,"blend":"replace"}
                 ]}
            ]
        });
        if blend == "passthrough" { paint["layers"][2]["maskEffects"] = json!([]); }
        for (inspecting, expected) in [(true, mask), (false, solo)] {
            let options = StackOptions {
                side, current:"original", inspect:inspecting.then(|| "target".into()),
                isolated:(!inspecting).then(|| "target".into()),
            };
            let stack = Stack::prepare(
                serde_json::from_value(paint.clone()).unwrap(),
                &IndexMap::new(), None, HashMap::new(), DocumentRasters::default(), options, None,
            ).unwrap();
            let rows = stack.bake_rows::<LIVE_STRIDE>(side, Some(&scene), false, 128..129).unwrap();
            assert_eq!(rows.maps[128][..3], [expected; 3], "{blend}: {inspecting}");
            if !inspecting { assert_eq!(rows.maps[128][4], 26); }
        }
    }
}

#[test]
fn scalar_graph_anchors_match_individually_isolated_channels() {
    use serde_json::json;
    let graph = json!({"nodes":[
        {"id":"p","type":"pbr","params":{"metallic":0.81,"roughness":0.42,"height":0.25,
            "alpha":0.75,"ao":0.34},"inputs":{}},
        {"id":"o","type":"output","params":{},"inputs":{"surface":{"node":"p","port":"surface"}}}
    ]});
    let paint = json!({"base":{"color":"#ff0000"},"layers":[{
        "kind":"fill","id":"a","materialId":"source","visible":true,"opacity":0.85,
        "channels":{"color":false,"roughness":true,"metallic":true,"height":true,"ao":true,"alpha":true},
        "channelBlend":{"height":"multiply","roughness":"screen"},"maskEnabled":true,"maskBase":0.6
    }]});
    let mut stack = Stack::prepare(
        serde_json::from_value(paint).unwrap(), &IndexMap::new(), None,
        HashMap::from([("source".to_owned(), graph)]), DocumentRasters::default(),
        StackOptions { side: 256, current: "original", inspect: None, isolated: None }, None,
    ).unwrap();
    let layer = stack.layers.iter_mut().flatten().next().unwrap();
    layer.anchor_channels = 0b1111_1000;
    layer.input_only = true;
    let tile = TileCoordinates {
        side: 256, grid: true, uv: &[[0., 0.]; 4], ids: &[0, 1, 2, 3],
        texels: &[0, 1, 2, 3], surface: None, start: 0, filter_band: None,
        mask_coordinates: RefCell::default(), anchors: RefCell::default(), below: RefCell::default(),
    };
    let mut result = [[0.75; 14]; 4];
    let mut scratch = [[0.; 14]; 4];
    layer.apply_raw(&mut result, &tile, &mut scratch, &mut [0; 4]).unwrap();
    assert_eq!(result, [[0.75; 14]; 4]);
    let published = tile.anchors.borrow();
    let extra = &published["a"].extra;
    assert_eq!(extra.iter().flatten().count(), 5);
    for (idx, fill) in layer.channels.iter().filter_map(|f| f.anchor_sample(layer.anchor_channels)) {
        let mut single = [[0.; 14]; 4];
        layer.apply_fill(&mut single, &tile, &mut scratch, &mut [0; 4], std::slice::from_ref(&fill)).unwrap();
        let expected = single.map(|v| v[fill.blend.column]);
        assert_eq!(extra[idx].as_deref(), Some(expected.as_slice()));
    }
}

#[test]
fn empty_fill_mask_skips_the_graph_but_partial_opacity_still_blends() {
    use serde_json::json;
    let graph = json!({"nodes":[
        {"id":"p","type":"pbr","params":{"color":"#ff0000"},"inputs":{}},
        {"id":"o","type":"output","params":{},"inputs":{"surface":{"node":"p","port":"surface"}}}
    ]});
    let tile = TileCoordinates {
        side: 256, grid: true, uv: &[[0., 0.]; 4], ids: &[0, 1, 2, 3],
        texels: &[0, 1, 2, 3], surface: None, start: 0, filter_band: None,
        mask_coordinates: RefCell::default(), anchors: RefCell::default(), below: RefCell::default(),
    };
    for base in [0., 0.25, 1.] {
        let paint = json!({"base":{"color":"#000000"},"layers":[{
            "kind":"fill","id":"a","materialId":"red","visible":true,"opacity":1.,
            "channels":{"color":true},"maskEnabled":true,"maskBase":base
        }]});
        let stack = Stack::prepare(
            serde_json::from_value(paint).unwrap(), &IndexMap::new(), None,
            HashMap::from([("red".to_owned(), graph.clone())]), DocumentRasters::default(),
            StackOptions { side: 256, current: "original", inspect: None, isolated: None }, None,
        ).unwrap();
        let mut output = [[0.; 14]; 4];
        let mut scratch = [[-1.; 14]; 4];
        stack.tile(&tile, &mut output, &mut scratch, &mut []).unwrap();
        assert_eq!(scratch == [[-1.; 14]; 4], base == 0.);
        for pixel in output {
            assert_eq!(pixel[..3], [base as f32, 0., 0.]);
        }
    }
}

#[test]
fn bump_samples_cross_material_tile_and_preview_band_boundaries() {
    use serde_json::json;

    let plan = json!({"nodes":[
        {"id":"pattern","type":"checker","params":{"scale":2},"inputs":{}},
        {"id":"bump","type":"bump","params":{"normal":"#8080ff","height":0.5,"strength":0.01,"invert":false},
         "inputs":{"height":{"node":"pattern","port":"value"}}},
        {"id":"pbr","type":"principled","params":{"subsurface":0.5},"inputs":{
            "normal":{"node":"bump","port":"normal"},"color":{"node":"pattern","port":"color"}}},
        {"id":"output","type":"output","params":{},"inputs":{"surface":{"node":"pbr","port":"surface"}}}
    ]});
    let side = 256;
    let stack = Stack::prepare(
        serde_json::from_value(json!({"base":{},"layers":[]})).unwrap(),
        &IndexMap::new(), Some(plan), HashMap::new(), DocumentRasters::default(),
        StackOptions {side, current:"original", inspect:None, isolated:None}, None,
    ).unwrap();
    assert_eq!(stack.bake_layout(side).0, side);
    assert!(!stack.independent_filters());
    // The horizontal checker transition falls exactly between two 32768-texel tiles.
    let indices: Vec<_> = (0..(side * side) as i64).collect();
    let paint = vec![stack.linear_base; indices.len()];
    let mut whole = vec![[0.; 14]; indices.len()];
    stack.graph.as_ref().unwrap().evaluate(&paint, &indices, side, None, None, &mut whole).unwrap();
    let mut expected = vec![[0; LIVE_STRIDE]; indices.len()];
    pack_material_pixels(&whole, &mut expected, true);
    assert_ne!(expected[127 * side + 8][7], 128);
    let scene = ProjectionScene {
        atlas: Arc::new(MaterialAtlas::from_coverage(side, crate::registration_atlas::Coverage {
            owner: vec![0; indices.len()], protected: vec![0; indices.len()], collision: vec![0; indices.len()],
        })),
        mesh: None, frames: None, mask_angles: Vec::new(),
        mask_cache: Mutex::default(), references: HashMap::new(),
    };
    for rows in [0..side, 127..128, 128..129] {
        let proof = stack.bake_rows::<LIVE_STRIDE>(side, Some(&scene), false, rows.clone()).unwrap();
        for y in [127,128].into_iter().filter(|y| rows.contains(y)) {
            assert_eq!(proof.maps[(y - rows.start) * side + 8], expected[y * side + 8]);
        }
    }

    // At 4K the tile is only eight rows high. Compare two adjacent tiles and
    // a single-row excerpt with an unpartitioned neighbourhood of the seam.
    let side = 4096;
    let indices: Vec<_> = (2046 * side as i64..2050 * side as i64).collect();
    let paint = vec![stack.linear_base; indices.len()];
    let mut whole = vec![[0.; 14]; indices.len()];
    stack.graph.as_ref().unwrap().evaluate(&paint, &indices, side, None, None, &mut whole).unwrap();
    let mut expected = vec![[0; LIVE_STRIDE]; indices.len()];
    pack_material_pixels(&whole, &mut expected, true);
    for rows in [2040..2056, 2047..2048, 2048..2049] {
        let proof = stack.bake_rows::<LIVE_STRIDE>(side, None, false, rows.clone()).unwrap();
        for y in [2047,2048].into_iter().filter(|y| rows.contains(y)) {
            let offset = (y - rows.start) * side;
            let start = (y - 2046) * side;
            assert!(proof.maps[offset..offset + side] == expected[start..start + side]);
        }
    }
}
