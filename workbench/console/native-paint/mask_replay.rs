//! Replay grayscale mask strokes in the original UV atlas.

use crate::mask::Mask;
use crate::mesh_pick::{arachne_apply_paint_region_v1, Region, RegionFill};
use crate::paint_batch::{apply_weights, paint_union};
use crate::registration_cache::FaceIndices;
use std::ffi::c_void;
use std::ptr::null_mut;
use std::slice::from_raw_parts;

#[repr(C)]
pub struct MaskStroke {
    ids: *const i32,
    weights: *const c_void,
    count: usize,
    ink: f64,
    wide: bool,
}

impl MaskStroke {
    unsafe fn ids(&self) -> &[i32] {
        unsafe { from_raw_parts(self.ids, self.count) }
    }
}

#[derive(Default)]
struct Coverage {
    alpha: Vec<f32>,
    value: Vec<f32>,
}

impl Coverage {
    fn zeros(count: usize) -> Self {
        Self {
            alpha: vec![0.0; count],
            value: vec![0.0; count],
        }
    }

    unsafe fn apply(&mut self, stroke: &MaskStroke, table: Option<&[i32]>) {
        let ids = unsafe { stroke.ids() };
        if stroke.wide {
            let weights = unsafe { from_raw_parts(stroke.weights.cast::<f64>(), stroke.count) };
            visit(ids, weights, table, |slot, weight| {
                let remaining = 1.0 - weight;
                // A mask's multiply and add were rounded together on assignment.
                self.alpha[slot] = (f64::from(self.alpha[slot]) * remaining + weight) as f32;
                self.value[slot] =
                    (f64::from(self.value[slot]) * remaining + stroke.ink * weight) as f32;
            });
        } else {
            let weights = unsafe { from_raw_parts(stroke.weights.cast::<f32>(), stroke.count) };
            self.apply_narrow(ids, weights, stroke.ink as f32, table);
        }
    }

    fn apply_narrow(&mut self, ids: &[i32], weights: &[f32], ink: f32, table: Option<&[i32]>) {
        visit(ids, weights, table, |slot, weight| {
            let remaining = 1.0 - weight;
            self.alpha[slot] = self.alpha[slot] * remaining + weight;
            self.value[slot] = self.value[slot] * remaining + ink * weight;
        });
    }

    fn compact(&self) -> MaskPixels {
        let count = self.alpha.iter().filter(|&&alpha| alpha != 0.0).count();
        let mut result = MaskPixels {
            ids: Vec::with_capacity(count),
            coverage: Coverage {
                alpha: Vec::with_capacity(count),
                value: Vec::with_capacity(count),
            },
        };
        for (id, (&alpha, &value)) in self.alpha.iter().zip(&self.value).enumerate() {
            if alpha != 0.0 {
                result.ids.push(id as i32);
                result.coverage.alpha.push(alpha);
                result.coverage.value.push(value);
            }
        }
        result
    }
}

fn visit<T: Copy>(
    ids: &[i32],
    weights: &[T],
    table: Option<&[i32]>,
    mut apply: impl FnMut(usize, T),
) {
    if let Some(table) = table {
        apply_weights(ids, table, weights, apply);
    } else {
        for (&id, &weight) in ids.iter().zip(weights) {
            apply(id as usize, weight);
        }
    }
}

pub struct MaskPixels {
    ids: Vec<i32>,
    coverage: Coverage,
}

#[repr(C)]
pub struct MaskView {
    ids: *const i32,
    alpha: *const f32,
    value: *const f32,
    count: usize,
}

impl MaskPixels {
    pub(crate) fn rectangles(side: usize, edits: &[([usize; 4], f32, f32)]) -> Self {
        let mut ids = Vec::new();
        let mut coverage = Coverage::default();
        if edits.is_empty() {
            return Self { ids, coverage };
        }
        let [top, bottom, left, right] =
            edits
                .iter()
                .fold([side, 0, side, 0], |bounds, (edit, _, _)| {
                    [
                        bounds[0].min(edit[0]),
                        bounds[1].max(edit[1]),
                        bounds[2].min(edit[2]),
                        bounds[3].max(edit[3]),
                    ]
                });
        let mut row = vec![[0.0_f32; 2]; right - left];
        for y in top..bottom {
            row.fill([0.0; 2]);
            for &([first, last, start, end], opacity, ink) in edits {
                if (first..last).contains(&y) {
                    let remaining = 1.0 - opacity;
                    for [alpha, value] in &mut row[start - left..end - left] {
                        *alpha = *alpha * remaining + opacity;
                        *value = *value * remaining + ink * opacity;
                    }
                }
            }
            for (x, &[alpha, value]) in row.iter().enumerate() {
                if alpha != 0.0 {
                    ids.push((y * side + left + x) as i32);
                    coverage.alpha.push(alpha);
                    coverage.value.push(value);
                }
            }
        }
        Self { ids, coverage }
    }

    pub(crate) fn samples(&self) -> Mask<'_> {
        Mask {
            ids: &self.ids,
            alpha: &self.coverage.alpha,
            value: &self.coverage.value,
        }
    }

    fn expose(self, view: &mut MaskView) -> *mut Self {
        *view = MaskView {
            ids: self.ids.as_ptr(),
            alpha: self.coverage.alpha.as_ptr(),
            value: self.coverage.value.as_ptr(),
            count: self.ids.len(),
        };
        Box::into_raw(Box::new(self))
    }
}

// On an unchanged surface, every writable texel of a face receives the
// same ordered sequence of region fills. Blend once per face, then expand
// only the final coverage into the atlas. Point strokes and historical
// surfaces still require the per-texel history below.
pub(crate) struct RegionHistory {
    identity: FaceIndices,
    coverage: Coverage,
}

impl RegionHistory {
    pub(crate) fn new(faces: usize) -> Self {
        Self {
            identity: FaceIndices::Narrow((0..faces as i32).collect()),
            coverage: Coverage::zeros(faces),
        }
    }

    pub(crate) fn append(&mut self, region: &RegionFill<'_>) {
        debug_assert!(region.permitted.is_none());
        // A one-to-one face map shares both the selection rules and the
        // exact f32 opacity calculation with ordinary atlas replay.
        let FaceIndices::Narrow(indices) = &self.identity else { unreachable!() };
        let ids = if region.groups.is_none() {
            &indices[region.face..=region.face]
        } else {
            indices.as_slice()
        };
        region.apply_registered(
            &mut self.coverage.alpha, &mut self.coverage.value, ids, &self.identity,
        );
    }

    pub(crate) fn finish(self, ids: &[i32], owners: &FaceIndices) -> MaskPixels {
        let rows = ids.iter().filter_map(|&id| {
            let face = owners.get(id as usize)? as usize;
            let alpha = *self.coverage.alpha.get(face)?;
            (alpha != 0.).then_some((id, face))
        });
        let count = rows.clone().count();
        let mut output = MaskPixels {
            ids: Vec::with_capacity(count),
            coverage: Coverage {
                alpha: Vec::with_capacity(count),
                value: Vec::with_capacity(count),
            },
        };
        for (id, face) in rows {
            output.ids.push(id);
            output.coverage.alpha.push(self.coverage.alpha[face]);
            output.coverage.value.push(self.coverage.value[face]);
        }
        output
    }
}

#[test]
fn region_history_matches_overlapping_atlas_fills_in_authored_order() {
    let ids = [0, 1, 3, 4, 5, 7, 9, 10];
    let owners = [3, 4, 3, 2, 1, 0, -1, 2, 1, 0, 4];
    let groups = [2, 2, 2, 3, 4];
    let objects = [0, 1, 0, 0, 1];
    for owners in [
        FaceIndices::Narrow(owners.to_vec()),
        FaceIndices::Wide(owners.map(i64::from).to_vec()),
    ] {
        let mut faces = RegionHistory::new(groups.len());
        let mut atlas = MaskHistory::new(11);
        for i in 0..21 {
            let fill = RegionFill {
                face: i % 4,
                groups: (i % 3 != 0).then_some(groups.as_slice()),
                objects: (i % 3 == 1).then_some(objects.as_slice()),
                permitted: None,
                opacity: (i % 7) as f32 / 7.,
                ink: (i % 5) as f32 / 5.,
            };
            faces.append(&fill);
            atlas.append_region(&fill, &ids, &owners);
        }
        let expected = atlas.finish().unwrap();
        let actual = faces.finish(&ids, &owners);
        assert_eq!(actual.ids, expected.ids);
        assert_eq!(actual.coverage.alpha, expected.coverage.alpha);
        assert_eq!(actual.coverage.value, expected.coverage.value);
    }
}

struct StrokeSamples {
    ids: Vec<i32>,
    weights: Vec<f32>,
    ink: f32,
}

pub(crate) struct MaskHistory {
    atlas: usize,
    count: usize,
    pending: Vec<StrokeSamples>,
    dense: Option<Coverage>,
}

impl MaskHistory {
    pub(crate) fn new(atlas: usize) -> Self {
        Self {
            atlas,
            count: 0,
            pending: Vec::new(),
            dense: None,
        }
    }

    pub(crate) fn append(&mut self, ids: Vec<i32>, weights: Vec<f32>, ink: f32) {
        if let Some(dense) = &mut self.dense {
            dense.apply_narrow(&ids, &weights, ink, None);
            return;
        }
        self.count += ids.len();
        self.pending.push(StrokeSamples { ids, weights, ink });
        // Large overlapping strokes are cheaper to replay once into two
        // atlas planes than to retain one ID and weight per stroke sample.
        if self.count > self.atlas / 4 {
            self.dense();
        }
    }

    fn dense(&mut self) -> &mut Coverage {
        self.dense.get_or_insert_with(|| {
            let mut dense = Coverage::zeros(self.atlas);
            for stroke in self.pending.drain(..) {
                dense.apply_narrow(&stroke.ids, &stroke.weights, stroke.ink, None);
            }
            dense
        })
    }

    pub(crate) fn append_region(
        &mut self,
        region: &RegionFill<'_>,
        ids: &[i32],
        owners: &FaceIndices,
    ) {
        let dense = self.dense();
        region.apply_registered(&mut dense.alpha, &mut dense.value, ids, owners);
    }

    pub(crate) fn finish(self) -> Option<MaskPixels> {
        if let Some(dense) = self.dense {
            return Some(dense.compact());
        }
        let parts: Vec<_> = self
            .pending
            .iter()
            .map(|stroke| stroke.ids.as_slice())
            .collect();
        let ids = paint_union(self.atlas, &[], &parts)?.unwrap_or_default();
        let mut coverage = Coverage::zeros(ids.len());
        for stroke in self.pending {
            coverage.apply_narrow(&stroke.ids, &stroke.weights, stroke.ink, Some(&ids));
        }
        Some(MaskPixels { ids, coverage })
    }

    // Expand into the writable atlas only when another stroke actually follows.
    pub(crate) fn resume(atlas: usize, samples: MaskPixels) -> Self {
        let mut history = Self::new(atlas);
        let pixels = history.dense();
        for (row, id) in samples.ids.into_iter().enumerate() {
            pixels.alpha[id as usize] = samples.coverage.alpha[row];
            pixels.value[id as usize] = samples.coverage.value[row];
        }
        history
    }
}

impl MaskPixels {
    pub(crate) fn transfer(
        self,
        lookup: impl FnOnce(&[i32]) -> (Vec<i32>, Vec<usize>),
    ) -> Self {
        let (mut ids, rows) = lookup(&self.ids);
        let mut alpha = Vec::with_capacity(ids.len());
        let mut value = Vec::with_capacity(ids.len());
        let mut source = rows.into_iter();
        ids.retain(|_| {
            let row = source.next().expect("one source row per destination texel");
            if self.coverage.alpha[row] == 0.0 {
                return false;
            }
            alpha.push(self.coverage.alpha[row]);
            value.push(self.coverage.value[row]);
            true
        });
        Self { ids, coverage: Coverage { alpha, value } }
    }
}

/// Replay ordinary strokes over a sorted union of their texels.
/// # Safety
/// Strokes and their buffers cover the declared counts. Each stroke has
/// unique IDs with aligned f32 or f64 weights. View borrows the result handle.
#[no_mangle]
pub unsafe extern "C" fn arachne_replay_sparse_mask_v1(
    atlas: usize,
    strokes: *const MaskStroke,
    count: usize,
    view: &mut MaskView,
) -> *mut MaskPixels {
    let strokes = unsafe { from_raw_parts(strokes, count) };
    let parts = strokes
        .iter()
        .map(|stroke| unsafe { stroke.ids() })
        .collect::<Vec<_>>();
    let Some(ids) = paint_union(atlas, &[], &parts) else {
        return null_mut();
    };
    let ids = ids.unwrap_or_default();
    let mut coverage = Coverage::zeros(ids.len());
    for stroke in strokes {
        unsafe { coverage.apply(stroke, Some(&ids)) };
    }
    MaskPixels { ids, coverage }.expose(view)
}

/// # Safety
/// Release only a live handle returned by a mask replay finish.
#[no_mangle]
pub unsafe extern "C" fn arachne_free_mask_replay_pixels_v1(result: *mut MaskPixels) {
    drop(unsafe { Box::from_raw(result) });
}

pub struct DenseMask(Coverage);

#[no_mangle]
pub extern "C" fn arachne_create_dense_mask_replay_v1(atlas: usize) -> *mut DenseMask {
    Box::into_raw(Box::new(DenseMask(Coverage::zeros(atlas))))
}

/// # Safety
/// Release only a live dense mask replay handle.
#[no_mangle]
pub unsafe extern "C" fn arachne_free_dense_mask_replay_v1(mask: *mut DenseMask) {
    drop(unsafe { Box::from_raw(mask) });
}

/// # Safety
/// The stroke's ID and weight buffers follow the sparse entry's contract.
#[no_mangle]
pub unsafe extern "C" fn arachne_append_mask_samples_v1(
    mask: &mut DenseMask,
    stroke: &MaskStroke,
) -> bool {
    if unsafe { stroke.ids() }
        .iter()
        .any(|&id| id as usize >= mask.0.alpha.len())
    {
        return false;
    }
    unsafe { mask.0.apply(stroke, None) };
    true
}

/// Fill a triangle, polygon, island or connected mesh in a streamed history.
/// # Safety
/// IDs, owners and the region follow arachne_apply_paint_region_v1.
#[no_mangle]
pub unsafe extern "C" fn arachne_append_mask_region_v1(
    mask: &mut DenseMask,
    ids: *const i32,
    count: usize,
    owners: *const c_void,
    wide: bool,
    region: &Region,
) {
    unsafe {
        arachne_apply_paint_region_v1(
            mask.0.alpha.as_mut_ptr(),
            mask.0.value.as_mut_ptr(),
            mask.0.alpha.len(),
            ids,
            count,
            owners,
            wide,
            region,
        )
    };
}

#[no_mangle]
pub extern "C" fn arachne_finish_dense_mask_replay_v1(
    mask: &DenseMask,
    view: &mut MaskView,
) -> *mut MaskPixels {
    mask.0.compact().expose(view)
}
