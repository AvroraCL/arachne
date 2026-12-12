//! Replay the authored material mask stack over one tile of registered UVs.

use crate::mask::{replay_material_mask, Mask};
use crate::material_atlas::MaterialAtlas;
use crate::material_mask::{
    arachne_material_edge_wear_v1, arachne_material_mask_geometry_v1,
    arachne_material_mask_levels_v1, combine, crease_angles, mask_component, noise_mask,
};
use crate::material_mesh::MaterialMesh;
use crate::material_mix::PaintAnchors;
use crate::material_ramp::GraphSamples;
use crate::sampling::{arachne_sample_texture_v3, TextureCoordinates, TextureImage};
use serde::Deserialize;
use serde_json::Value;
use std::collections::{HashMap, VecDeque};
use std::ffi::c_void;
use std::mem::{size_of, MaybeUninit};
use std::ptr::{null, null_mut};
use std::slice::{from_raw_parts, from_raw_parts_mut};

const PREVIEW_PIXELS: usize = 256 * 256;
const GENERATOR_LIMIT: usize = 12;

#[derive(Clone, Copy, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
enum Blend {
    #[default]
    Replace,
    Multiply,
    Add,
    Subtract,
    Max,
    Min,
}

#[derive(Clone, Copy, Deserialize)]
enum Direction {
    #[serde(rename = "x")]
    X,
    #[serde(rename = "-x")]
    NegX,
    #[serde(rename = "y")]
    Y,
    #[serde(rename = "-y")]
    NegY,
    #[serde(rename = "z")]
    Z,
    #[serde(rename = "-z")]
    NegZ,
}

impl Direction {
    fn parts(self) -> (usize, bool) {
        ((self as usize) / 2, self as usize % 2 != 0)
    }
}

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "camelCase")]
enum Edge {
    Convex,
    Concave,
    Both,
}

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
enum Op {
    Invert,
    Levels {
        black: f64,
        white: f64,
        gamma: f64,
    },
    Height {
        axis: Direction,
        center: f32,
        feather: f32,
    },
    Facing {
        axis: Direction,
        center: f32,
        feather: f32,
    },
    EdgeWear {
        edge: Edge,
        angle: f32,
        width: f64,
        softness: f32,
    },
    SurfaceNoise {
        scale: f64,
        threshold: f32,
        softness: f32,
        seed: u32,
    },
    Anchor,
}

#[derive(Deserialize)]
struct Effect {
    #[serde(flatten)]
    op: Op,
    opacity: f64,
    #[serde(default)]
    blend: Blend,
    source: Option<String>,
    channel: Option<AnchorChannel>,
}

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "lowercase")]
enum AnchorChannel {
    Coverage,
    Luminance,
}

#[derive(Deserialize)]
pub struct MaskPlan {
    base: f32,
    after: bool,
    effects: Vec<Effect>,
}

impl MaskPlan {
    pub(crate) fn bake(
        base: f32,
        effects: &Value,
        active: u64,
        after: bool,
    ) -> Result<Self, Box<dyn std::error::Error>> {
        let effects = effects
            .as_array()
            .into_iter()
            .flatten()
            .enumerate()
            .filter(|(index, _)| active & (1 << index) != 0)
            .map(|(_, entry)| serde_json::from_value::<Effect>(entry.clone()))
            .collect::<Result<Vec<_>, _>>()?;
        Ok(Self {
            base,
            after,
            effects,
        })
    }

    pub(crate) fn active(&self) -> bool {
        !self.effects.is_empty()
    }

    pub(crate) fn base(&self) -> f32 {
        self.base
    }

    pub(crate) fn needs_creases(&self) -> bool {
        self.effects
            .iter()
            .any(|effect| matches!(effect.op, Op::EdgeWear { .. }))
    }

    pub(crate) fn generated(&self) -> bool {
        self.effects
            .iter()
            .any(|e| !matches!(e.op, Op::Invert | Op::Levels { .. }))
    }

    pub(crate) fn apply_bake<T: Coverage>(
        &self,
        atlas: &MaterialAtlas,
        mesh: Option<&MaterialMesh>,
        angles: &[[f32; 3]],
        cache: &mut PreviewMasks,
        ids: &[isize],
        strokes: Option<&Mask<'_>>,
        tile_anchors: &HashMap<String, PaintAnchors>,
        start: usize,
        output: &mut [T],
    ) -> bool {
        if !self.active() {
            if let Some(strokes) = strokes { replay(strokes, ids, output); }
            return true;
        }
        let Ok(surface) = atlas.geometry() else { return false };
        let (points, wide_points) = surface.positions.view();
        let (owners, wide_owners) = atlas.owner.view();
        let triangles = mesh.map_or(&[][..], |mesh| mesh.target.as_slice());
        let normals = mesh.map_or(&[][..], |mesh| mesh.normals.as_slice());
        if !angles.is_empty() && angles.len() != triangles.len() {
            return false;
        }
        let [low, high] = mesh.map_or([[0.; 3]; 2], |mesh| mesh.bounds);
        // The registered atlas and mesh stay borrowed throughout stack evaluation.
        let geometry = Scene {
            allowed: atlas.allowed.as_ptr(),
            atlas_count: atlas.allowed.len(),
            points: triples(points.cast(), wide_points),
            normals: triples(normals.as_ptr().cast(), false),
            owners: owners.cast(),
            wide_owners,
            // Preserve the legacy signed-cell conversion for surface noise.
            saturating_cells: cfg!(target_arch = "aarch64"),
            triangles: triangles.as_ptr(),
            angles: if angles.is_empty() {
                null()
            } else {
                angles.as_ptr()
            },
            face_count: triangles.len(),
            low,
            high,
        };
        let anchors: Vec<_> = self
            .effects
            .iter()
            .map(|effect| {
                let values = effect
                    .source
                    .as_ref()
                    .and_then(|source| tile_anchors.get(source))
                    .and_then(|tile| match effect.channel? {
                        AnchorChannel::Coverage => tile.coverage.as_deref(),
                        AnchorChannel::Luminance => tile.luminance.as_deref(),
                    });
                values.map_or(
                    Anchor {
                        values: null(),
                        first: 0,
                        count: 0,
                    },
                    |values| Anchor {
                        values: values.as_ptr(),
                        first: start as isize,
                        count: values.len(),
                    },
                )
            })
            .collect();
        stack(self, strokes, &geometry, cache, ids, &anchors, output)
    }
}

fn triples(samples: *const u8, wide: bool) -> GraphSamples {
    let stride = if wide {
        size_of::<f64>()
    } else {
        size_of::<f32>()
    } as isize;
    GraphSamples {
        samples,
        row_stride: 3 * stride,
        channel_stride: stride,
        kind: u8::from(wide),
    }
}

pub(crate) fn bake_creases(mesh: &MaterialMesh) -> Result<Vec<[f32; 3]>, &'static str> {
    let [low, high] = mesh.bounds;
    let extent = f64::from((0..3).map(|axis| high[axis] - low[axis]).fold(0., f32::max));
    let tolerance = (extent.max(1e-8) * 1e-6) as f32;
    let objects: Vec<_> = mesh.objects.iter().collect();
    let mut angles = vec![[0.; 3]; mesh.target.len()];
    if !crease_angles(
        &mesh.target,
        &mesh.normals,
        &objects,
        &low,
        tolerance,
        &mut angles,
    ) {
        return Err("无法计算材质蒙版的模型折角");
    }
    Ok(angles)
}

#[repr(C)]
pub struct Scene {
    allowed: *const u8,
    atlas_count: usize,
    points: GraphSamples,
    normals: GraphSamples,
    owners: *const c_void,
    wide_owners: bool,
    saturating_cells: bool,
    triangles: *const [[f32; 3]; 3],
    angles: *const [f32; 3],
    face_count: usize,
    low: [f32; 3],
    high: [f32; 3],
}

#[repr(C)]
pub struct Sources {
    image: TextureImage,
    strokes: *const i32,
    alpha: *const f32,
    value: *const f32,
    stroke_count: usize,
}

#[repr(C)]
pub struct Tile {
    ids: *const isize,
    count: usize,
    coordinates: TextureCoordinates,
}

#[repr(C)]
pub struct Anchor {
    values: *const f32,
    first: isize,
    count: usize,
}

#[derive(PartialEq)]
enum Generator {
    Wear {
        direction: u8,
        minimum: f32,
        width: f32,
        softness: f32,
    },
    Noise {
        scale: f32,
        threshold: f32,
        softness: f32,
        seed: u32,
    },
}

impl Generator {
    fn values(&self, scene: &Scene, ids: &[isize]) -> Option<Vec<f32>> {
        match *self {
            Self::Wear {
                direction,
                minimum,
                width,
                softness,
            } => {
                if scene.angles.is_null() {
                    return None;
                }
                produce(ids.len(), |out| unsafe {
                    arachne_material_edge_wear_v1(
                        &scene.points,
                        scene.atlas_count,
                        scene.owners,
                        scene.wide_owners,
                        scene.triangles,
                        scene.angles,
                        scene.face_count,
                        ids.as_ptr(),
                        ids.len(),
                        direction,
                        minimum,
                        width,
                        softness,
                        false,
                        out,
                    )
                })
            }
            Self::Noise {
                scale,
                threshold,
                softness,
                seed,
            } => ids
                .iter()
                .map(|&id| {
                    let point = std::array::from_fn(|axis| unsafe {
                        mask_component(&scene.points, id as usize, axis)
                    });
                    noise_mask(
                        point,
                        scene.low,
                        scale,
                        threshold,
                        softness,
                        seed,
                        scene.saturating_cells,
                    )
                })
                .collect(),
        }
    }
}

#[derive(Default)]
pub struct PreviewMasks(VecDeque<(Generator, Vec<f32>)>);

impl PreviewMasks {
    fn values(
        &mut self,
        key: Generator,
        scene: &Scene,
        allowed: &[u8],
        ids: &[isize],
    ) -> Option<Vec<f32>> {
        if let Some(index) = self.0.iter().position(|(existing, _)| *existing == key) {
            let entry = self.0.remove(index)?;
            let result = ids.iter().map(|&id| entry.1[id as usize]).collect();
            self.0.push_back(entry);
            return Some(result);
        }
        if allowed.len() > PREVIEW_PIXELS || ids.len() < 4096 {
            return key.values(scene, ids);
        }
        let all: Vec<_> = allowed
            .iter()
            .enumerate()
            .filter_map(|(id, &allowed)| (allowed != 0).then_some(id as isize))
            .collect();
        let mut atlas = vec![0.; allowed.len()];
        for (id, coverage) in all.iter().zip(key.values(scene, &all)?) {
            atlas[*id as usize] = coverage;
        }
        let result = ids.iter().map(|&id| atlas[id as usize]).collect();
        if self.0.len() == GENERATOR_LIMIT {
            self.0.pop_front();
        }
        self.0.push_back((key, atlas));
        Some(result)
    }
}

fn produce<T>(count: usize, write: impl FnOnce(*mut MaybeUninit<T>) -> bool) -> Option<Vec<T>> {
    let mut output = Vec::with_capacity(count);
    if !write(output.spare_capacity_mut().as_mut_ptr()) {
        return None;
    }
    // The source kernels initialize every requested value on success.
    unsafe {
        output.set_len(count);
    }
    Some(output)
}

pub(crate) trait Coverage: Copy {
    const WIDE: bool;
    fn base(value: f32) -> Self;
    fn blend_stroke(&mut self, inverse: f32, value: f32);
    fn samples(values: &[Self], constant: bool) -> GraphSamples {
        GraphSamples {
            samples: values.as_ptr().cast(),
            row_stride: if constant {
                0
            } else {
                size_of::<Self>() as isize
            },
            channel_stride: 0,
            kind: u8::from(Self::WIDE),
        }
    }
}

impl Coverage for f32 {
    const WIDE: bool = false;
    fn base(value: f32) -> Self {
        value
    }
    fn blend_stroke(&mut self, inverse: f32, value: f32) {
        *self = *self * inverse + value;
    }
}

impl Coverage for f64 {
    const WIDE: bool = true;
    fn base(value: f32) -> Self {
        f64::from(value)
    }
    fn blend_stroke(&mut self, inverse: f32, value: f32) {
        *self = *self * f64::from(inverse) + f64::from(value);
    }
}

fn replay<T: Coverage>(strokes: &Mask<'_>, ids: &[isize], coverage: &mut [T]) {
    replay_material_mask(strokes, ids, coverage, |id| id as i64, T::blend_stroke);
}

enum Field<T> {
    Current,
    Same(Vec<T>),
    Single(Vec<f32>),
    DefaultZero,
}

fn effect_field<T: Coverage>(
    op: &Op,
    current: &[T],
    ids: &[isize],
    scene: &Scene,
    allowed: &[u8],
    cache: &mut PreviewMasks,
    anchor: &Anchor,
) -> Option<Field<T>> {
    let source = match *op {
        Op::Invert => Field::Current,
        Op::Levels {
            black,
            white,
            gamma,
        } => {
            let samples = T::samples(current, false);
            Field::Same(produce(ids.len(), |out| {
                unsafe {
                    arachne_material_mask_levels_v1(
                        &samples,
                        ids.len(),
                        black,
                        white - black,
                        1.0 / gamma,
                        out.cast(),
                    );
                }
                true
            })?)
        }
        Op::Height {
            axis,
            center,
            feather,
        }
        | Op::Facing {
            axis,
            center,
            feather,
        } => {
            let (axis, reverse) = axis.parts();
            let facing = matches!(op, Op::Facing { .. });
            let (data, rows, owners, low, span) = if facing {
                (&scene.normals, scene.face_count, scene.owners, 0., 1.)
            } else {
                (
                    &scene.points,
                    scene.atlas_count,
                    null(),
                    scene.low[axis],
                    (scene.high[axis] - scene.low[axis]).max(1e-6),
                )
            };
            let values = produce(ids.len(), |out| unsafe {
                arachne_material_mask_geometry_v1(
                    data,
                    rows,
                    owners,
                    scene.wide_owners,
                    scene.atlas_count,
                    ids.as_ptr(),
                    ids.len(),
                    axis as u8,
                    reverse,
                    low,
                    span,
                    center,
                    feather,
                    out,
                )
            })?;
            Field::Single(values)
        }
        Op::EdgeWear {
            edge,
            angle,
            width,
            softness,
        } => {
            let extent = f64::from(
                (0..3)
                    .map(|i| scene.high[i] - scene.low[i])
                    .fold(0., f32::max),
            )
            .max(1e-8);
            let key = Generator::Wear {
                direction: edge as u8,
                minimum: angle,
                width: (width * 0.01 * extent) as f32,
                softness,
            };
            Field::Single(cache.values(key, scene, allowed, ids)?)
        }
        Op::SurfaceNoise {
            scale,
            threshold,
            softness,
            seed,
        } => {
            let extent = f64::from(
                (0..3)
                    .map(|i| scene.high[i] - scene.low[i])
                    .fold(0., f32::max),
            )
            .max(1e-8);
            let key = Generator::Noise {
                scale: (scale / extent) as f32,
                threshold,
                softness,
                seed,
            };
            Field::Single(cache.values(key, scene, allowed, ids)?)
        }
        Op::Anchor if anchor.values.is_null() => Field::DefaultZero,
        Op::Anchor => {
            let values = unsafe { from_raw_parts(anchor.values, anchor.count) };
            Field::Single(
                ids.iter()
                    .map(|&id| {
                        id.checked_sub(anchor.first)
                            .and_then(|row| values.get(row as usize))
                            .copied()
                    })
                    .collect::<Option<Vec<_>>>()?,
            )
        }
    };
    Some(source)
}

fn stack<T: Coverage>(
    plan: &MaskPlan,
    strokes: Option<&Mask<'_>>,
    geometry: &Scene,
    cache: &mut PreviewMasks,
    ids: &[isize],
    anchors: &[Anchor],
    output: &mut [T],
) -> bool {
    if let Some(strokes) = strokes.filter(|_| !plan.after) {
        replay(strokes, ids, output);
    }
    let allowed = unsafe { from_raw_parts(geometry.allowed, geometry.atlas_count) };
    if !plan.effects.is_empty() {
        let mut selected = Vec::with_capacity(ids.len());
        let mut indexes = Vec::with_capacity(ids.len());
        let mut coverage = Vec::with_capacity(ids.len());
        for (row, (&id, &current)) in ids.iter().zip(output.iter()).enumerate() {
            let Some(&paintable) = allowed.get(id as usize) else {
                return false;
            };
            if paintable != 0 {
                selected.push(id);
                indexes.push(row);
                coverage.push(current);
            }
        }
        if !selected.is_empty() {
            let mut next: Vec<T> = Vec::with_capacity(selected.len());
            let missing_anchor = Anchor {
                values: null(),
                first: 0,
                count: 0,
            };
            for (index, effect) in plan.effects.iter().enumerate() {
                let anchor = anchors.get(index).unwrap_or(&missing_anchor);
                let Some(value) = effect_field(
                    &effect.op, &coverage, &selected, geometry, allowed, cache, anchor,
                ) else {
                    return false;
                };
                let zero = [T::base(0.)];
                let before = T::samples(&coverage, false);
                let other = match &value {
                    Field::Current => None,
                    Field::Same(values) => Some(T::samples(values, false)),
                    Field::Single(values) => Some(f32::samples(values, false)),
                    Field::DefaultZero => Some(T::samples(&zero, true)),
                };
                let written = unsafe {
                    combine::<false>(
                        &before,
                        other.as_ref(),
                        selected.len(),
                        effect.opacity,
                        false,
                        effect.blend as u8,
                        next.as_mut_ptr().cast(),
                    )
                };
                if !written {
                    return false;
                }
                unsafe {
                    next.set_len(selected.len());
                }
                std::mem::swap(&mut coverage, &mut next);
            }
        }
        for (row, value) in indexes.into_iter().zip(coverage) {
            output[row] = value;
        }
    }
    if let Some(strokes) = strokes.filter(|_| plan.after) {
        replay(strokes, ids, output);
    }
    if plan.generated() {
        for (&id, value) in ids.iter().zip(output) {
            if allowed[id as usize] == 0 {
                *value = T::base(0.);
            }
        }
    }
    true
}

/// # Safety
/// JSON has length readable bytes and each output pointer owns one plan.
#[no_mangle]
pub unsafe extern "C" fn arachne_compile_material_mask_v1(
    json: *const u8,
    len: usize,
) -> *mut MaskPlan {
    let Ok(plan) = serde_json::from_slice(unsafe { from_raw_parts(json, len) }) else {
        return null_mut();
    };
    Box::into_raw(Box::new(plan))
}

/// # Safety
/// The non-null plan came from arachne_compile_material_mask_v1.
#[no_mangle]
pub unsafe extern "C" fn arachne_free_material_mask_v1(plan: *mut MaskPlan) {
    drop(unsafe { Box::from_raw(plan) });
}

#[no_mangle]
pub extern "C" fn arachne_create_mask_preview_v1() -> *mut PreviewMasks {
    Box::into_raw(Box::default())
}

/// # Safety
/// The cache came from arachne_create_mask_preview_v1 and no tile uses it.
#[no_mangle]
pub unsafe extern "C" fn arachne_free_mask_preview_v1(cache: *mut PreviewMasks) {
    drop(unsafe { Box::from_raw(cache) });
}

#[no_mangle]
pub extern "C" fn arachne_mask_preview_count_v1(cache: &PreviewMasks) -> usize {
    cache.0.len()
}

/// # Safety
/// The atlas arrays contain atlas_count entries, face fields face_count
/// entries, and tile axes and IDs count entries at their declared types.
/// Stroke indices and tile IDs are sorted. Empty sources have null image or
/// zero stroke_count. Anchors have one valid descriptor per authored effect.
/// The cache is exclusive and belongs to this immutable registered surface.
/// Output points to count writable float32 slots or float64 for bitmap masks.
#[no_mangle]
pub unsafe extern "C" fn arachne_evaluate_material_mask_v3(
    plan: &MaskPlan,
    scene: &Scene,
    cache: &mut PreviewMasks,
    sources: &Sources,
    tile: &Tile,
    anchors: *const Anchor,
    output: *mut c_void,
) -> bool {
    let ids = unsafe { from_raw_parts(tile.ids, tile.count) };
    let anchors = unsafe { from_raw_parts(anchors, plan.effects.len()) };
    let strokes = (sources.stroke_count != 0).then(|| unsafe {
        Mask {
            ids: from_raw_parts(sources.strokes, sources.stroke_count),
            alpha: from_raw_parts(sources.alpha, sources.stroke_count),
            value: from_raw_parts(sources.value, sources.stroke_count),
        }
    });
    if sources.image.is_empty() {
        let target = unsafe { from_raw_parts_mut(output.cast::<MaybeUninit<f32>>(), tile.count) };
        for value in target {
            value.write(plan.base);
        }
        let output = unsafe { from_raw_parts_mut(output.cast::<f32>(), tile.count) };
        stack(plan, strokes.as_ref(), scene, cache, ids, anchors, output)
    } else {
        if !unsafe {
            arachne_sample_texture_v3(
                &sources.image,
                &tile.coordinates,
                tile.count,
                1,
                0,
                false,
                false,
                output.cast(),
            )
        } {
            return false;
        }
        let output = unsafe { from_raw_parts_mut(output.cast::<f64>(), tile.count) };
        stack(plan, strokes.as_ref(), scene, cache, ids, anchors, output)
    }
}
