//! Replay drawing masks for arbitrary pixel queries and feathered tiles.

use crate::filters::{blur, gaussian_box};
use crate::image_gradient::{mask_gradient_value, texel, Gradient};
use crate::mask::{rasterize_translated_rectangle, Mask, DOCUMENT_TILE_PIXELS};
use crate::mask_replay::MaskPixels;
use crate::sampling::{blend_mapped_mask, MaskProjection, MaskWarpStep, MASK_REPLAY_BLOCK};
use crate::uv_selection::{Selection, UvMask};
use crate::warp_setup::PackedWarp;
use std::ffi::c_void;
use std::ptr::null;
use std::slice::{from_raw_parts, from_raw_parts_mut};
mod bitmap;
pub(crate) use bitmap::{Bitmap, BitmapCache};
use bitmap::BitmapPlan;

#[repr(C)]
pub struct MaskSource {
    ids: *const i32,
    alpha: *const f32,
    value: *const f32,
    count: usize,
    grid: [usize; 4],
    shift: [f64; 2],
    direct: bool,
}

#[derive(Clone, Copy)]
struct Bounds {
    top: usize,
    bottom: usize,
    left: usize,
    right: usize,
}

impl Bounds {
    fn projected(
        mask: &Mask<'_>,
        source: &MaskSource,
        target: &[usize; 4],
        shift: [f64; 2],
    ) -> [f64; 4] {
        let [size, _, left, bottom] = source.grid;
        let [_, raster, target_left, target_bottom] = *target;
        let dx = left as f64 - target_left as f64 + (shift[0] - source.shift[0]) * raster as f64;
        let dy =
            bottom as f64 - target_bottom as f64 + (source.shift[1] - shift[1]) * raster as f64;
        let (mut min_col, mut max_col) = (size, 0);
        for &id in mask.ids {
            let col = id as usize % size;
            min_col = min_col.min(col);
            max_col = max_col.max(col + 1);
        }
        [
            (mask.ids[0] as usize / size) as f64 + dy,
            (mask.ids[mask.ids.len() - 1] as usize / size + 1) as f64 + dy,
            min_col as f64 + dx,
            max_col as f64 + dx,
        ]
    }

    fn clipped([top, bottom, left, right]: [f64; 4], side: usize, padding: usize) -> Self {
        let first =
            |edge: f64| (edge.floor() as isize - padding as isize).clamp(0, side as isize) as usize;
        let last =
            |edge: f64| (edge.ceil() as isize + padding as isize).clamp(0, side as isize) as usize;
        Self {
            top: first(top),
            bottom: last(bottom),
            left: first(left),
            right: last(right),
        }
    }

    fn joined(self, other: Self) -> Self {
        Self {
            top: self.top.min(other.top),
            bottom: self.bottom.max(other.bottom),
            left: self.left.min(other.left),
            right: self.right.max(other.right),
        }
    }

    fn empty(self) -> bool {
        self.top >= self.bottom || self.left >= self.right
    }
}

pub struct FeatheredMask {
    bounds: Bounds,
    pixels: Vec<f32>,
    side: usize,
    base: f32,
}

// Move the destination window back to the stroke's authored space. The
// source needs one extra sample on each edge for bilinear interpolation.
pub(crate) fn translated_source_grid(grid: [usize; 4], current: [f64; 2], authored: [f64; 2]) -> [usize; 4] {
    let [side, raster, left, bottom] = grid;
    if side == raster {
        return grid;
    }
    let source_side = (side + 2).min(raster);
    let max_origin = (raster - source_side) as isize;
    let origin = |position: usize, old: f64, new: f64| {
        ((((old - new) * raster as f64 + position as f64).floor() as isize) - 1)
            .clamp(0, max_origin) as usize
    };
    let source_left = origin(left, authored[0], current[0]);
    let top = raster - bottom - side;
    let source_top = origin(top, authored[1], current[1]);
    [
        source_side,
        raster,
        source_left,
        raster - source_top - source_side,
    ]
}

fn rectangle_weights(coordinate: f64, start: usize, stop: usize) -> [f64; 2] {
    let first = coordinate.floor();
    let fraction = coordinate - first;
    let contains = |pixel| pixel >= start as f64 && pixel < stop as f64;
    [
        if contains(first) { 1.0 - fraction } else { 0.0 },
        if contains(first + 1.0) { fraction } else { 0.0 },
    ]
}

impl FeatheredMask {
    fn from_sources(
        grid: [usize; 4],
        shift: [f64; 2],
        sources: &[MaskSource],
        base: f32,
        half: usize,
        edge: f64,
        translated: bool,
    ) -> Self {
        let [side, raster, ox, oy] = grid;
        let padding = 3 * (half + 1) + if translated { 2 } else { 0 };
        let mut bounds = Bounds {
            top: side,
            bottom: 0,
            left: side,
            right: 0,
        };
        let mut masks = Vec::with_capacity(sources.len());
        for source in sources {
            if source.count == 0 {
                continue;
            }
            let mask = unsafe {
                Mask {
                    ids: from_raw_parts(source.ids, source.count),
                    alpha: from_raw_parts(source.alpha, source.count),
                    value: from_raw_parts(source.value, source.count),
                }
            };
            let projected = Bounds::projected(&mask, source, &grid, shift);
            bounds = bounds.joined(Bounds::clipped(projected, side, padding));
            masks.push((source, mask, Bounds::clipped(projected, side, 2)));
        }
        if bounds.empty() {
            return Self {
                bounds,
                pixels: Vec::new(),
                side,
                base,
            };
        }
        let width = bounds.right - bounds.left;
        let height = bounds.bottom - bounds.top;
        let mut pixels = vec![base; width * height];
        for (source, mask, extent) in masks {
            if source.direct {
                for (&id, (&alpha, &ink)) in mask.ids.iter().zip(mask.alpha.iter().zip(mask.value))
                {
                    let (row, col) = (id as usize / side, id as usize % side);
                    let (row, col) = (row.wrapping_sub(bounds.top), col.wrapping_sub(bounds.left));
                    if row < height && col < width {
                        let pixel = &mut pixels[row * width + col];
                        *pixel = *pixel * (1.0 - alpha) + ink;
                    }
                }
            } else {
                // Skip the padding and areas outside this particular stroke's
                // translated source. The halo covers the bilinear footprint.
                let start = extent.left.max(bounds.left);
                let stop = extent.right.min(bounds.right);
                if start >= stop {
                    continue;
                }
                let u: Vec<_> = (start..stop)
                    .map(|col| {
                        ((col + ox) as f64 + 0.5) / raster as f64 - shift[0] + source.shift[0]
                    })
                    .collect();
                let mut cursors = [[0; 2]; 2];
                for row in extent.top.max(bounds.top)..extent.bottom.min(bounds.bottom) {
                    let v = (1.0 - ((row + oy) as f64 + 0.5) / raster as f64) - shift[1]
                        + source.shift[1];
                    let first = (row - bounds.top) * width + start - bounds.left;
                    for (pixel, &u) in pixels[first..first + u.len()].iter_mut().zip(&u) {
                        let (alpha, ink) = mask.sample(source.grid, (u, v), &mut cursors);
                        *pixel = *pixel * (1.0 - alpha) + ink;
                    }
                }
            }
        }
        blur(&mut pixels, height, width, 1, half, edge);
        Self {
            bounds,
            pixels,
            side,
            base,
        }
    }

    fn from_rectangle(
        grid: [usize; 4],
        current: [f64; 2],
        authored: [f64; 2],
        [left, low_v, right, high_v]: [f64; 4],
        paint: [f32; 3],
        half: usize,
        edge: f64,
    ) -> Option<Self> {
        let [side, raster, ox, oy] = grid;
        let [source_side, _, sx, sy] = translated_source_grid(grid, current, authored);
        let raster = raster as f64;
        let sample_edge = |uv: f64| (uv * raster - 0.5).ceil() as isize;
        let col = |u| (sample_edge(u) - sx as isize).clamp(0, source_side as isize) as usize;
        let row = |v| {
            (raster as isize - sample_edge(v) - sy as isize).clamp(0, source_side as isize) as usize
        };
        let (top, bottom, left, right) = (row(high_v), row(low_v), col(left), col(right));
        if top >= bottom || left >= right {
            return None;
        }

        let dx = sx as f64 - ox as f64 + (current[0] - authored[0]) * raster;
        let dy = sy as f64 - oy as f64 + (authored[1] - current[1]) * raster;
        let bounds = Bounds::clipped(
            [
                top as f64 + dy,
                bottom as f64 + dy,
                left as f64 + dx,
                right as f64 + dx,
            ],
            side,
            3 * (half + 1) + 2,
        );
        let [base, opacity, ink] = paint;
        if bounds.empty() {
            return Some(Self {
                bounds,
                pixels: Vec::new(),
                side,
                base,
            });
        }
        let columns: Vec<_> = (bounds.left..bounds.right)
            .map(|col| {
                let u = ((col + ox) as f64 + 0.5) / raster - current[0] + authored[0];
                rectangle_weights(u * raster - 0.5 - sx as f64, left, right)
            })
            .collect();
        let rows: Vec<_> = (bounds.top..bounds.bottom)
            .map(|row| {
                let v = 1.0 - ((row + oy) as f64 + 0.5) / raster - current[1] + authored[1];
                rectangle_weights((1.0 - v) * raster - 0.5 - sy as f64, top, bottom)
            })
            .collect();
        let mut pixels = vec![0.0; columns.len() * rows.len()];
        rasterize_translated_rectangle(&columns, &rows, base, opacity, ink, &mut pixels);
        blur(&mut pixels, rows.len(), columns.len(), 1, half, edge);
        Some(Self {
            bounds,
            pixels,
            side,
            base,
        })
    }

    fn sample(&self, id: usize) -> f32 {
        let row = id / self.side;
        let col = id % self.side;
        let bounds = self.bounds;
        if row < bounds.top || row >= bounds.bottom || col < bounds.left || col >= bounds.right {
            self.base
        } else {
            self.pixels[(row - bounds.top) * (bounds.right - bounds.left) + col - bounds.left]
        }
    }
}

/// Prepare a cropped feathered mask. The caller can destroy the source masks
/// after this returns.
/// # Safety
/// Sources and sparse arrays are initialized for their counts and use sorted
/// unique atlas IDs. Grid describes a nonempty target and a positive raster.
#[no_mangle]
pub unsafe extern "C" fn arachne_prepare_feathered_mask_v1(
    grid: &[usize; 4],
    shift: &[f64; 2],
    sources: *const MaskSource,
    count: usize,
    base: f32,
    half: usize,
    edge: f64,
    translated: bool,
) -> *mut FeatheredMask {
    let sources = unsafe { from_raw_parts(sources, count) };
    Box::into_raw(Box::new(FeatheredMask::from_sources(
        *grid, *shift, sources, base, half, edge, translated,
    )))
}

/// Determine the authored raster window of a translated mask.
/// # Safety
/// Grid describes a positive square window lying within the raster.
#[no_mangle]
pub extern "C" fn arachne_translated_mask_window_v1(
    grid: &[usize; 4],
    current: &[f64; 2],
    authored: &[f64; 2],
    window: &mut [usize; 3],
) {
    let [side, raster, left, bottom] = translated_source_grid(*grid, *current, *authored);
    *window = [left, raster - bottom - side, side];
}

/// Build a feathered uniform rectangle without expanding its covered texels.
/// # Safety
/// The target grid follows arachne_translated_mask_window_v1. Shifts and UV
/// edges are finite. The caller owns any non-null result.
#[no_mangle]
pub extern "C" fn arachne_prepare_translated_rect_mask_v1(
    grid: &[usize; 4],
    current: &[f64; 2],
    authored: &[f64; 2],
    rect: &[f64; 4],
    paint: &[f32; 3],
    half: usize,
    edge: f64,
) -> *mut FeatheredMask {
    FeatheredMask::from_rectangle(*grid, *current, *authored, *rect, *paint, half, edge)
        .map(|mask| Box::into_raw(Box::new(mask)))
        .unwrap_or(std::ptr::null_mut())
}

/// # Safety
/// Release only a live result of arachne_prepare_feathered_mask_v1.
#[no_mangle]
pub unsafe extern "C" fn arachne_free_feathered_mask_v1(mask: *mut FeatheredMask) {
    drop(unsafe { Box::from_raw(mask) });
}

#[repr(C)]
pub struct WarpedMaskSource {
    ids: *const i32,
    alpha: *const f32,
    value: *const f32,
    count: usize,
    grid: [usize; 4],
    authored: [f64; 6],
    step: usize,
}

#[repr(C)]
pub struct MaskGradient {
    axes: [f64; 4],
    stops: [f32; 2],
    radial: bool,
    authored: [f64; 6],
    step: usize,
    clip: *const MaskGradientClip,
}

#[repr(C)]
pub struct MaskGradientClip {
    rect: [f64; 4],
    window: [usize; 4],
    pixels: *const u8,
    weighted: bool,
}

impl MaskGradientClip {
    fn weight(
        &self,
        grid: [usize; 4],
        id: usize,
        uv: (f64, f64),
        mapped: bool,
        mask: Option<&UvMask<'_>>,
    ) -> f32 {
        let side = grid[0];
        let (col, row) = if mapped {
            let (u, v) = uv;
            if !(0.0..1.0).contains(&u) || v <= 0.0 || v > 1.0 {
                return 0.0;
            }
            // Authoring stores nearest clip coverage at the local raster size,
            // including when the gradient is evaluated in a document window.
            (
                (u * side as f64).floor() as usize,
                ((1.0 - v) * side as f64).floor() as usize,
            )
        } else {
            (id % side, id / side)
        };
        if let Some(mask) = mask {
            let byte = mask.at(col, row);
            return if self.weighted {
                (f64::from(byte) / 255.0) as f32
            } else {
                u8::from(byte != 0) as f32
            };
        }
        let (u, v) = if mapped { texel(grid, col, row) } else { uv };
        let [left, low_v, right, high_v] = self.rect;
        u8::from(u >= left && u < right && v >= low_v && v < high_v) as f32
    }
}

#[repr(C)]
pub struct DocumentMask {
    grid: [usize; 4],
    current: [f64; 6],
    steps: *const MaskWarpStep,
    step_count: usize,
    sources: *const WarpedMaskSource,
    source_count: usize,
    gradient: *const MaskGradient,
    base: f32,
}

pub(crate) const DEFAULT_MASK_SPACE: [f64; 6] = [1.0, 0.0, 0.0, 1.0, 0.0, 0.0];

pub(crate) struct AuthoredGradient {
    pub(crate) axes: [f64; 4],
    pub(crate) stops: [f32; 2],
    pub(crate) radial: bool,
    pub(crate) space: [f64; 6],
    pub(crate) step: usize,
    pub(crate) clip: Option<([f64; 4], Selection)>,
}

pub(crate) struct AuthoredMaskWarp {
    pub(crate) space: [f64; 6],
    pub(crate) placement: [f64; 6],
    pub(crate) inverse: PackedWarp,
    pub(crate) forward: PackedWarp,
}

pub(crate) struct AuthoredMaskSource {
    pub(crate) pixels: MaskPixels,
    pub(crate) grid: [usize; 4],
    pub(crate) space: [f64; 6],
    pub(crate) step: usize,
}

pub(crate) fn mask_shift(space: [f64; 6]) -> [f64; 2] {
    [space[4], space[5]]
}

pub(crate) fn translation_only(space: [f64; 6]) -> bool {
    space[..4] == DEFAULT_MASK_SPACE[..4]
}

pub(crate) struct AuthoredMask {
    pub(crate) grid: [usize; 4],
    pub(crate) current: [f64; 6],
    pub(crate) gradient: Option<AuthoredGradient>,
    pub(crate) base: f64,
    pub(crate) density: f64,
    pub(crate) feather: f64,
    pub(crate) transformed: bool,
    pub(crate) warps: Vec<AuthoredMaskWarp>,
}

impl AuthoredMask {
    fn packed_steps(&self) -> Vec<MaskWarpStep> {
        self.warps.iter().map(|step| {
            MaskWarpStep::packed(step.space, step.placement, &step.inverse, &step.forward)
        }).collect()
    }

    /// Restrict replay to the source texels read by this destination window.
    /// Direct edits use local IDs. Older edits need the full inverse history
    /// between the current mask and their own authoring space.
    pub(crate) fn source_grid(&self, space: [f64; 6], step: usize) -> [usize; 4] {
        let [side, raster, ..] = self.grid;
        if side == raster || (step == self.warps.len() && self.current == space) {
            return self.grid;
        }
        if step == self.warps.len() && translation_only(self.current) && translation_only(space) {
            return translated_source_grid(self.grid, mask_shift(self.current), mask_shift(space));
        }
        let steps = self.packed_steps();
        // The packed arrays borrow self and stay alive for the entire scan.
        let mut projection = unsafe {
            MaskProjection::new(self.grid, self.current, space, &steps[step..])
        };
        let mut low = [raster; 2];
        let mut high = [0; 2];
        let mut include = |_: usize, (u, v): (f64, f64)| {
            for (axis, pos) in [u, 1.0 - v].into_iter().enumerate() {
                // Leave both bilinear neighbours, including rounding at texel edges.
                let center = ((pos * raster as f64) as usize).min(raster);
                low[axis] = low[axis].min(center.saturating_sub(1));
                high[axis] = high[axis].max((center + 2).min(raster));
            }
        };
        let n = side as isize;
        if step == steps.len() {
            // The extrema of an affine map occur at corners.
            projection.coordinates([0, n - 1, n * (n - 1), n * n - 1].into_iter(), include);
        } else {
            // Mesh/perspective mappings can fold back or overshoot internally.
            // Visit the actual output samples rather than guessing a margin.
            projection.coordinates(0..n * n, &mut include);
        }
        let size = (high[0] - low[0]).max(high[1] - low[1]);
        [size, raster, low[0].min(raster - size), low[1].min(raster - size)]
    }

    pub(crate) fn translated_rectangle(
        &self,
        rect: [f64; 4],
        space: [f64; 6],
        opacity: f32,
        ink: f32,
    ) -> Option<FeatheredMask> {
        if self.feather == 0.0 || opacity == 0.0 || self.gradient.is_some()
            || !self.warps.is_empty() || self.current == space
            || !translation_only(self.current) || !translation_only(space)
        {
            return None;
        }
        let (half, edge) = self.blur();
        FeatheredMask::from_rectangle(
            self.grid, mask_shift(self.current), mask_shift(space), rect,
            [self.base as f32, opacity, ink], half, edge,
        )
    }

    pub(crate) fn read_rectangle<T>(
        &self,
        mask: &FeatheredMask,
        use_mask: impl FnOnce(Option<&DrawingMask>) -> T,
    ) -> T {
        use_mask(Some(&DrawingMask {
            data: (mask as *const FeatheredMask).cast(),
            density: self.density,
            kind: 1,
        }))
    }

    fn blur(&self) -> (usize, f64) {
        gaussian_box(self.feather * self.grid[1] as f64 / 4096.0)
    }

    pub(crate) fn read<T>(
        &self,
        strokes: &[AuthoredMaskSource],
        use_mask: impl FnOnce(Option<&DrawingMask>) -> T,
    ) -> T {
        self.read_with_bitmap(strokes,None,use_mask)
    }

    pub(crate) fn read_with_bitmap<T>(
        &self,
        strokes: &[AuthoredMaskSource],
        bitmap: Option<&Bitmap>,
        use_mask: impl FnOnce(Option<&DrawingMask>) -> T,
    )->T{
        let side = self.grid[0];
        let sources: Vec<_> = strokes
            .iter()
            .filter_map(|stroke| {
                let samples = stroke.pixels.samples();
                (!samples.ids.is_empty()).then_some(WarpedMaskSource {
                    ids: samples.ids.as_ptr(),
                    alpha: samples.alpha.as_ptr(),
                    value: samples.value.as_ptr(),
                    count: samples.ids.len(),
                    grid: stroke.grid,
                    authored: stroke.space,
                    step: stroke.step,
                })
            })
            .collect();
        if bitmap.is_none() && self.gradient.is_none() && self.base == 1.0 && sources.is_empty() {
            return use_mask(None);
        }
        let steps = self.packed_steps();
        let clip = self
            .gradient
            .as_ref()
            .and_then(|gradient| gradient.clip.as_ref())
            .map(|(rect, selection)| MaskGradientClip {
                rect: *rect,
                window: selection.window(),
                pixels: selection.pixels(),
                weighted: selection.weighted(),
            });
        let gradient = self.gradient.as_ref().map(|gradient| MaskGradient {
            axes: gradient.axes,
            stops: gradient.stops,
            radial: gradient.radial,
            authored: gradient.space,
            step: gradient.step,
            clip: clip.as_ref().map_or(null(), |clip| clip),
        });
        let plan = DocumentMask {
            grid: self.grid,
            current: self.current,
            steps: steps.as_ptr(),
            step_count: steps.len(),
            sources: sources.as_ptr(),
            source_count: sources.len(),
            gradient: gradient.as_ref().map_or(null(), |gradient| gradient),
            base: self.base as f32,
        };
        let raster;
        let sparse;
        let underlying;
        let (data, kind) = if (bitmap.is_some() || gradient.is_some() || !sources.is_empty()) && self.feather != 0.0 {
            let (half, edge) = self.blur();
            let cropped = bitmap.is_none() && gradient.is_none() && steps.is_empty()
                && translation_only(self.current)
                && sources.iter().all(|source| translation_only(source.authored));
            if !cropped {
                let mut coverage = vec![0.0; side * side];
                // The gradient, clip and stroke data all live past this call.
                unsafe { plan.replay(|id| id as isize, &mut coverage, true, bitmap) };
                blur(&mut coverage,side,side,1,half,edge);
                raster = coverage;
                (raster.as_ptr().cast(), 2)
            } else {
                let shift = mask_shift(self.current);
                let masks: Vec<_> = sources.iter().map(|source| {
                    let authored = mask_shift(source.authored);
                    MaskSource {
                        ids: source.ids,
                        alpha: source.alpha,
                        value: source.value,
                        count: source.count,
                        grid: source.grid,
                        shift: authored,
                        direct: shift == authored && self.grid == source.grid,
                    }
                }).collect();
                sparse = FeatheredMask::from_sources(
                    self.grid, shift, &masks, plan.base, half, edge, self.transformed,
                );
                ((&sparse as *const FeatheredMask).cast(), 1)
            }
        } else if let Some(bitmap) = bitmap {
            underlying = BitmapPlan { plan:&plan, bitmap };
            ((&underlying as *const BitmapPlan).cast(), 3)
        } else {
            ((&plan as *const DocumentMask).cast(), 0)
        };
        use_mask(Some(&DrawingMask {
            data,
            density: self.density,
            kind,
        }))
    }
}

impl DocumentMask {
    unsafe fn replay(&self, query: impl Fn(usize) -> isize, pixels: &mut [f32], dense: bool, bitmap:Option<&Bitmap>) {
        let (steps, sources) = unsafe {
            (
                from_raw_parts(self.steps, self.step_count),
                from_raw_parts(self.sources, self.source_count),
            )
        };
        if let Some(bitmap)=bitmap {
            unsafe { bitmap.fill(self,steps,&query,pixels); }
        } else {
            pixels.fill(self.base);
        }
        if let Some(gradient) = unsafe { self.gradient.as_ref() } {
            unsafe { self.lay_gradient(steps, gradient, &query, pixels) };
        }
        for source in sources {
            let mask = unsafe {
                Mask {
                    ids: from_raw_parts(source.ids, source.count),
                    alpha: from_raw_parts(source.alpha, source.count),
                    value: from_raw_parts(source.value, source.count),
                }
            };
            if source.step == steps.len() && source.authored == self.current {
                if dense {
                    for (&id, (&alpha, &value)) in
                        mask.ids.iter().zip(mask.alpha.iter().zip(mask.value))
                    {
                        let pixel = &mut pixels[id as usize];
                        *pixel = *pixel * (1.0 - alpha) + value;
                    }
                } else {
                    let mut cursor = 0;
                    for (index, pixel) in pixels.iter_mut().enumerate() {
                        if let Some((alpha, value)) = mask.lookup(query(index) as i32, &mut cursor)
                        {
                            *pixel = *pixel * (1.0 - alpha) + value;
                        }
                    }
                }
            } else {
                let mut projection = unsafe {
                    MaskProjection::new(
                        self.grid,
                        self.current,
                        source.authored,
                        &steps[source.step..],
                    )
                };
                let mut cursors = [[0; 2]; 2];
                for (band_index, band) in pixels.chunks_mut(MASK_REPLAY_BLOCK).enumerate() {
                    let start = band_index * MASK_REPLAY_BLOCK;
                    let ids = (start..start + band.len()).map(&query);
                    blend_mapped_mask(&mut projection, ids, source.grid, &mask, &mut cursors, band);
                }
            }
        }
    }

    unsafe fn lay_gradient(
        &self,
        steps: &[MaskWarpStep],
        source: &MaskGradient,
        query: impl Fn(usize) -> isize,
        pixels: &mut [f32],
    ) {
        let [side, _, _, _] = self.grid;
        let gradient = Gradient::new(source.axes, source.radial);
        let clip = unsafe { source.clip.as_ref() };
        let mask = clip.and_then(|clip| unsafe { UvMask::from_raw(clip.pixels, &clip.window) });
        let mapped = source.step != steps.len() || self.current != source.authored;
        let mut projection = mapped.then(|| unsafe {
            MaskProjection::new(
                self.grid,
                self.current,
                source.authored,
                &steps[source.step..],
            )
        });
        const BAND_PIXELS: usize = 131072;
        for (band_index, band) in pixels.chunks_mut(BAND_PIXELS).enumerate() {
            let start = band_index * BAND_PIXELS;
            let len = band.len();
            let mut write = |index, uv| {
                let weight = clip.map(|clip| {
                    clip.weight(
                        self.grid,
                        query(start + index) as usize,
                        uv,
                        mapped,
                        mask.as_ref(),
                    )
                });
                if !weight.is_some_and(|weight| weight <= 0.0) {
                    band[index] = mask_gradient_value(&gradient, uv,
                        [band[index], source.stops[0], source.stops[1]], weight);
                }
            };
            if let Some(projection) = projection.as_mut() {
                projection.coordinates((start..start + len).map(&query), write);
            } else {
                for index in 0..len {
                    let id = query(start + index) as usize;
                    write(index, texel(self.grid, id % side, id / side));
                }
            }
        }
    }
}

/// Evaluate the authored gradient and each sparse edit in order, then
/// feather the result with the same edge policy as the cropped mask.
/// # Safety
/// The plan and all its borrowed buffers are live. Grids describe positive
/// rasters and IDs belong to the source rasters, sorted and unique. Warp
/// indices lie within the steps, whose spaces are finite and invertible.
/// Clip storage, if present, matches its window. The initialized output
/// has side * side entries and aliases no input.
#[no_mangle]
pub unsafe extern "C" fn arachne_feather_document_mask_v1(
    plan: &DocumentMask,
    half: usize,
    edge: f64,
    output: *mut f32,
) {
    let side = plan.grid[0];
    let pixels = unsafe { from_raw_parts_mut(output, side * side) };
    unsafe { plan.replay(|id| id as isize, pixels, true, None) };
    blur(pixels, side, side, 1, half, edge);
}

/// Borrow an authored plan, a cropped feathered mask, or a dense coverage plane.
#[repr(C)]
pub struct DrawingMask {
    data: *const c_void,
    density: f64,
    kind: u8,
}

impl DrawingMask {
    /// An aligned zero-base mask can expose its replayed nonzero coverage.
    ///
    /// # Safety
    /// The descriptor and its plan, sources and coverage buffers are live.
    pub(crate) unsafe fn sparse_coverage(&self, raster_len: usize) -> Option<(&[i32], &[f32])> {
        if self.kind != 0 || self.density != 1.0 {
            return None;
        }
        let plan = unsafe { &*self.data.cast::<DocumentMask>() };
        if plan.base != 0.0 || !plan.gradient.is_null() || raster_len != plan.grid[0] * plan.grid[0] {
            return None;
        }
        match plan.source_count {
            0 => Some((&[], &[])),
            1 => {
                let source = unsafe { &*plan.sources };
                if source.step != plan.step_count
                    || source.authored != plan.current
                    || source.grid != plan.grid
                {
                    return None;
                }
                Some(unsafe {
                    (from_raw_parts(source.ids, source.count), from_raw_parts(source.value, source.count))
                })
            }
            _ => None,
        }
    }

    /// # Safety
    /// The descriptor and its mask data are live. IDs belong to its raster.
    /// A plan obeys the invariants of arachne_feather_document_mask_v1.
    pub(crate) unsafe fn read(&self, query: impl Fn(usize) -> isize, output: &mut [f32]) {
        match self.kind {
            0 => unsafe { (&*self.data.cast::<DocumentMask>()).replay(&query, output, false, None) },
            3 => {
                // The native read callback keeps the plan and bitmap live.
                let raster = unsafe { &*self.data.cast::<BitmapPlan>() };
                unsafe { raster.plan.replay(&query, output, false, Some(raster.bitmap)) };
            }
            1 => {
                let mask = unsafe { &*self.data.cast::<FeatheredMask>() };
                for (index, value) in output.iter_mut().enumerate() {
                    *value = mask.sample(query(index) as usize);
                }
            }
            2 => {
                let pixels = self.data.cast::<f32>();
                for (index, value) in output.iter_mut().enumerate() {
                    *value = unsafe { *pixels.offset(query(index)) };
                }
            }
            _ => unreachable!("invalid drawing mask kind"),
        }
        if self.density != 1.0 {
            let density = self.density as f32;
            for value in output {
                *value = 1.0 - density * (1.0 - *value);
            }
        }
    }

    /// # Safety
    /// Same descriptor and query invariants as read.
    pub(crate) unsafe fn weight(&self, id: usize) -> f32 {
        let mut pixel = [0.0];
        unsafe { self.read(|_| id as isize, &mut pixel) };
        pixel[0]
    }

    /// # Safety
    /// Same descriptor and query invariants as read.
    pub(crate) unsafe fn weights<'a>(&self, ids: &[isize], scratch: &'a mut Vec<f32>) -> &'a [f32] {
        scratch.resize(ids.len(), 0.0);
        unsafe { self.read(|i| ids[i], scratch) };
        scratch
    }
}

/// Sample the mask's coverage at selected pixels, in query order.
/// # Safety
/// IDs and initialized output hold count disjoint entries. The mask's data
/// remains live, and IDs are within the source raster.
#[no_mangle]
pub unsafe extern "C" fn arachne_sample_drawing_mask_v1(
    mask: &DrawingMask,
    ids: *const isize,
    count: usize,
    output: *mut f32,
) {
    let (ids, output) = unsafe {
        (
            from_raw_parts(ids, count),
            from_raw_parts_mut(output, count),
        )
    };
    unsafe { mask.read(|i| ids[i], output) };
}

/// Quantize coverage independently of working space. A single-channel target
/// stores coverage only, and an RGBA target retains its existing alpha.
/// # Safety
/// The mask's raster has at least count pixels. Output has count writable
/// bytes for coverage, or count RGBA pixels when rgba is true.
#[no_mangle]
pub unsafe extern "C" fn arachne_drawing_mask_bytes_v1(
    mask: &DrawingMask,
    output: *mut u8,
    count: usize,
    rgba: bool,
) {
    let stride = if rgba { 4 } else { 1 };
    let output = unsafe { from_raw_parts_mut(output, count * stride) };
    let mut weights = vec![0.0; count.min(DOCUMENT_TILE_PIXELS)];
    for (tile, pixels) in output.chunks_mut(stride * DOCUMENT_TILE_PIXELS).enumerate() {
        let start = tile * DOCUMENT_TILE_PIXELS;
        let weights = &mut weights[..pixels.len() / stride];
        unsafe { mask.read(|i| (start + i) as isize, weights) };
        for (pixel, &weight) in pixels.chunks_exact_mut(stride).zip(weights.iter()) {
            let encoded = (weight.clamp(0.0, 1.0) * 255.0).round_ties_even() as u8;
            if rgba {
                pixel[..3].fill(encoded);
            } else {
                pixel[0] = encoded;
            }
        }
    }
}
