//! Sample each retouch stroke before modifying its source layer.

use super::{Canvas, Result, StrokeSources, UvStroke};
use crate::document_dimensions::EDITING_SIDE;
use crate::document_png::strips::Stamp;
use crate::document_png::{document_raster_plane, document_snapshot};
use crate::drawing_scratch::Pixel;
use crate::paint_batch::{PaintChannel, SparsePaint};
use crate::paint_sample::{
    arachne_apply_clone_batch_v2, stage_transformed_clone, CloneSamples, PaintFrame,
};
use crate::sampling::{
    arachne_healing_correction_v2, arachne_stage_heal_v2, arachne_stage_spot_repair_v2, RepairInput,
};
use serde::Deserialize;
use std::collections::HashMap;
use std::mem::MaybeUninit;
use std::ptr::null;

#[derive(Deserialize)]
pub(super) struct Retouch {
    offset: [f64; 2],
    transform: Option<[f64; 4]>,
    asset: Option<String>,
    backdrop: Option<String>,
    kind: Option<Repair>,
}

#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
enum Repair {
    Heal,
    Spot,
}

enum Frozen {
    Packed(Box<Stamp>),
    Float(Vec<Pixel>, [usize; 2]),
}

impl Frozen {
    fn read(&self, row: usize, col: usize) -> Pixel {
        match self {
            Self::Packed(stamp) => stamp.pixel(row, col),
            Self::Float(pixels, [w, _]) => pixels[row * w + col],
        }
    }
    fn size(&self) -> [usize; 2] {
        match self {
            Self::Packed(_) => [EDITING_SIDE; 2],
            Self::Float(_, size) => *size,
        }
    }
    fn open(canvas: &Canvas<'_>, path: &std::path::Path) -> Result<Self> {
        let side = canvas.grid[1].min(EDITING_SIDE);
        if side == EDITING_SIDE {
            if let Some(stamp) = Stamp::open(path, canvas.space, side)? {
                return Ok(Self::Packed(Box::new(stamp)));
            }
        }
        let (size, pixels) = document_raster_plane(path, canvas.space, false, Some((side, None)))?;
        Ok(Self::Float(pixels, size))
    }
}

enum Snapshot {
    Frozen(Frozen),
    Repair {
        size: [usize; 2],
        pixels: Vec<[u8; 4]>,
        transfer: String,
    },
}

impl Snapshot {
    fn repair(&self) -> Result<RepairInput> {
        match self {
            Self::Repair {
                size,
                pixels,
                transfer,
            } => Ok(RepairInput::packed(*size, pixels, transfer)),
            _ => Err("修复取样格式无效".into()),
        }
    }
}

#[derive(Default)]
pub(super) struct RetouchSources {
    snapshots: HashMap<String, Snapshot>,
}

impl RetouchSources {
    fn prepare(&mut self, canvas: &Canvas<'_>, stroke: &Retouch) -> Result<()> {
        let repair = stroke.kind.is_some();
        let ids = [stroke.asset.as_deref(), stroke.backdrop.as_deref()];
        // Retain only the one or two images used by this stroke. A 4K frozen
        // float source can be larger than the sparse layer it is repairing.
        self.snapshots.retain(|id, snapshot| {
            ids.contains(&Some(id.as_str()))
                && repair == matches!(snapshot, Snapshot::Repair { .. })
        });
        for id in ids.into_iter().flatten() {
            if self.snapshots.contains_key(id) {
                continue;
            }
            let path = canvas.assets.get(id).ok_or("像素取样已失效，请重新取样")?;
            let snapshot = if repair {
                let (size, pixels, transfer) = document_snapshot(path, canvas.space)?;
                Snapshot::Repair {
                    size,
                    pixels,
                    transfer: transfer.to_owned(),
                }
            } else {
                Snapshot::Frozen(Frozen::open(canvas, path)?)
            };
            self.snapshots.insert(id.to_owned(), snapshot);
        }
        Ok(())
    }

    fn repair(&self, id: Option<&str>) -> Result<RepairInput> {
        id.and_then(|id| self.snapshots.get(id))
            .ok_or_else(|| "修复取样已失效，请重新取样".into())
            .and_then(Snapshot::repair)
    }
}

struct SampledStroke<T> {
    ids: Vec<i32>,
    alpha: Vec<f32>,
    colors: Vec<[T; 3]>,
}

impl<T> SampledStroke<T> {
    /// The sampler writes up to capacity entries in the requested color
    /// format and returns the number of entries it initialized.
    unsafe fn sample(capacity: usize, emit: impl FnOnce(&CloneSamples) -> usize) -> Self {
        let mut ids = Vec::with_capacity(capacity);
        let mut alpha = Vec::with_capacity(capacity);
        let mut colors: Vec<[T; 3]> = Vec::with_capacity(capacity);
        let buffers = CloneSamples {
            texels: ids.spare_capacity_mut().as_mut_ptr(),
            alpha: alpha.spare_capacity_mut().as_mut_ptr(),
            color: colors.spare_capacity_mut().as_mut_ptr().cast(),
        };
        let count = emit(&buffers);
        assert!(count <= capacity);
        // Every recorded sample contains all three initialized components.
        unsafe {
            ids.set_len(count);
            alpha.set_len(count);
            colors.set_len(count);
        }
        Self { ids, alpha, colors }
    }

    /// T is f32 or f64, matching the stage that produced these samples.
    unsafe fn apply(
        self,
        paint: &mut SparsePaint,
        atlas: usize,
        preserve_alpha: bool,
    ) -> Result<()> {
        if self.ids.is_empty() {
            return Ok(());
        }
        if !preserve_alpha {
            paint.expand(atlas, &[&self.ids])?;
        }
        let count = paint.ids.len();
        let color = paint.channels[0].get_or_insert_with(|| PaintChannel::zeros(count, 3));
        unsafe {
            arachne_apply_clone_batch_v2(
                paint.ids.as_ptr(),
                color.alpha.as_mut_ptr(),
                color.values.as_chunks_mut::<3>().0.as_mut_ptr(),
                count,
                self.ids.as_ptr(),
                self.alpha.as_ptr(),
                self.colors.as_ptr().cast(),
                self.ids.len(),
                preserve_alpha,
                size_of::<T>() == size_of::<f64>(),
            );
        }
        Ok(())
    }
}

impl Retouch {
    pub(super) fn reads_current(&self) -> bool {
        self.asset.is_none()
    }

    pub(super) fn window_padding(&self, geometry: &UvStroke) -> Option<usize> {
        if self.reads_current() {
            // A transformed clone's displacement is affine, so its greatest
            // magnitude on each axis occurs at one of these four corners.
            let distance = if self.transform.is_none() {
                self.offset[0].abs().max(self.offset[1].abs())
            } else {
                let source = crate::paint_sample::clone_coordinates(self.offset, self.transform);
                let [x0, y0, x1, y1] = geometry.brush_bounds();
                let mut reach = 0_f64;
                for (x, y) in [(x0, y0), (x1, y0), (x1, y1), (x0, y1)] {
                    let (u, v) = source(x, y);
                    reach = reach.max((x - u).abs()).max((y - v).abs());
                }
                reach
            };
            // Keep both bilinear taps. Distant sources use full replay.
            return (distance <= 0.25).then(|| (distance * EDITING_SIDE as f64).ceil() as usize + 1);
        }
        match self.kind {
            // Healing compares full source/backdrop images in global UVs.
            None | Some(Repair::Heal) => Some(0),
            // Spot repair must see the occupied path at every search step,
            // including portions behind a clipping selection.
            Some(Repair::Spot) => {
                let radius = geometry.brush_path().ok()?.radius;
                let reach = radius * EDITING_SIDE as f64 * crate::sampling::SPOT_LIMIT;
                (reach <= 1024.).then(|| reach.ceil() as usize + 1)
            }
        }
    }

    pub(super) fn apply(
        &self,
        canvas: &Canvas<'_>,
        frame: &PaintFrame,
        paint: &mut SparsePaint,
        stroke: &UvStroke,
        preserve_alpha: bool,
        sources: &mut StrokeSources<'_>,
        cache: &mut RetouchSources,
    ) -> Result<()> {
        if paint.ids.is_empty() && (preserve_alpha || self.asset.is_none()) {
            return Ok(());
        }
        let (ids, weights) = stroke.samples(canvas.grid, sources)?;
        let count = ids.len();
        if count == 0 {
            return Ok(());
        }
        // Empty tiles never need to decode the snapshot.
        let mut shared = canvas.image_cache.map(|images| images.retouch.borrow_mut());
        let cache = shared.as_deref_mut().unwrap_or(cache);
        cache.prepare(canvas, self)?;
        let atlas = frame.width * frame.height;
        let (targets, coverage) = (ids.as_ptr(), weights.as_ptr());
        match self.kind {
            None => {
                let frozen = match self.asset.as_deref() {
                    Some(id) => match &cache.snapshots[id] {
                        Snapshot::Frozen(source) => {
                            Some((|row, col| source.read(row, col), source.size()))
                        }
                        _ => return Err("仿制取样格式无效".into()),
                    },
                    None => None,
                };
                let (alpha, colors) = paint.channels[0]
                    .as_ref()
                    .map_or((&[][..], &[][..]), |plane| {
                        (plane.alpha.as_slice(), plane.values.as_chunks::<3>().0)
                    });
                // Frozen pixels or the current sparse layer stay immutable
                // until every destination has sampled them.
                let samples = unsafe {
                    SampledStroke::<f32>::sample(count, |out| {
                        stage_transformed_clone(
                            frame,
                            &self.offset,
                            self.transform,
                            targets,
                            coverage,
                            count,
                            frozen,
                            paint.ids.as_ptr(),
                            alpha.as_ptr(),
                            colors.as_ptr(),
                            alpha.len(),
                            out,
                        )
                    })
                };
                unsafe { samples.apply(paint, atlas, preserve_alpha) }
            }
            Some(Repair::Heal) => {
                let input = cache.repair(self.asset.as_deref())?;
                let backdrop = cache.repair(self.backdrop.as_deref())?;
                let brush = stroke.brush_path()?;
                let stamps: Vec<_> = brush.stamps.iter().map(|&[u, v, _]| [u, v]).collect();
                let mut correction = MaybeUninit::uninit();
                // Both image descriptors borrow the cached buffers. Low
                // coverage can leave the legacy tone correction uninitialized.
                let corrected = unsafe {
                    arachne_healing_correction_v2(
                        &input,
                        &backdrop,
                        &self.offset,
                        brush.radius,
                        stamps.as_ptr(),
                        stamps.len(),
                        &mut correction,
                    )
                };
                let sample = |correction, out: &CloneSamples| unsafe {
                    arachne_stage_heal_v2(
                        &input,
                        &backdrop,
                        frame,
                        &self.offset,
                        correction,
                        targets,
                        coverage,
                        count,
                        out,
                    )
                };
                unsafe {
                    if corrected {
                        let samples = SampledStroke::<f32>::sample(count, |out| {
                            sample(correction.as_ptr(), out)
                        });
                        samples.apply(paint, atlas, preserve_alpha)
                    } else {
                        let samples =
                            SampledStroke::<f64>::sample(count, |out| sample(null(), out));
                        samples.apply(paint, atlas, preserve_alpha)
                    }
                }
            }
            Some(Repair::Spot) => {
                let input = cache.repair(self.asset.as_deref())?;
                let radius = stroke.brush_path()?.radius;
                // Search for repair neighbors outside the whole brush path,
                // including the portions clipped away by the user's selection.
                let footprint;
                let occupied = if stroke.clipped() {
                    footprint = stroke.unclipped_samples(canvas.grid, sources)?.0;
                    &footprint
                } else {
                    &ids
                };
                unsafe {
                    let samples = SampledStroke::<f32>::sample(count, |out| {
                        arachne_stage_spot_repair_v2(
                            &input,
                            frame,
                            radius,
                            occupied.as_ptr(),
                            occupied.len(),
                            targets,
                            coverage,
                            count,
                            out,
                        )
                    });
                    samples.apply(paint, atlas, preserve_alpha)
                }
            }
        }
    }
}
