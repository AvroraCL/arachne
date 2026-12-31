//! Replay an ordered batch on the sorted sparse PBR paint tile.

use crate::pixel_index::{lower_bound, mark_union_pixel, union_pixels};
use std::ffi::c_void;
use std::ptr::null_mut;
use std::slice::{from_raw_parts, from_raw_parts_mut};

const CHANNELS: usize = 8;
pub(crate) const COMPONENTS: [usize; CHANNELS] = [3, 1, 1, 3, 1, 3, 1, 1];

#[repr(C)]
#[derive(Clone, Copy)]
pub(crate) struct Ink {
    pub(crate) values: [f64; 3],
    pub(crate) wide: bool,
}

#[repr(C)]
pub struct Stroke {
    ids: *const i32,
    coverage: *const c_void,
    count: usize,
    ink: [Ink; CHANNELS],
    active: u8,
    wide_coverage: bool,
    erase: bool,
    preserve_alpha: bool,
}

impl Stroke {
    unsafe fn ids(&self) -> &[i32] {
        unsafe { from_raw_parts(self.ids, self.count) }
    }
}

pub struct ReplayPlan {
    expanded: Option<Vec<i32>>,
    active: u8,
}

#[repr(C)]
pub struct ReplayView {
    expanded: *const i32,
    count: usize,
    active: u8,
}

pub(crate) fn paint_union<'a>(
    atlas: usize,
    initial: &'a [i32],
    additions: &[&'a [i32]],
) -> Option<Option<Vec<i32>>> {
    let all = || {
        std::iter::once(initial)
            .chain(additions.iter().copied())
            .flatten()
            .copied()
    };
    let rows = initial.len() + additions.iter().map(|ids| ids.len()).sum::<usize>();
    if additions.is_empty() {
        return Some(None);
    }
    if rows >= atlas.div_ceil(32) {
        let mut words = vec![0_u64; atlas.div_ceil(64)];
        let mut count = 0;
        for id in all() {
            let index = id as usize;
            if index >= atlas {
                return None;
            }
            count += usize::from(mark_union_pixel(&mut words, index));
        }
        if count == initial.len() {
            return Some(None);
        }
        let mut ids = Vec::with_capacity(count);
        ids.extend(union_pixels(&words));
        Some(Some(ids))
    } else {
        let mut ids: Vec<_> = all().collect();
        if ids.iter().any(|&id| id as usize >= atlas) {
            return None;
        }
        ids.sort_unstable();
        ids.dedup();
        Some((ids.len() != initial.len()).then_some(ids))
    }
}

/// Identify the channels needed by the batch and prepare a new destination
/// table only when pixels must be added to the sparse paint.
/// # Safety
/// The sorted unique initial IDs, stroke descriptors and their ID arrays
/// are readable for the declared counts. The view is writable.
#[no_mangle]
pub unsafe extern "C" fn arachne_plan_paint_replay_v1(
    initial: *const i32,
    count: usize,
    atlas: usize,
    strokes: *const Stroke,
    stroke_count: usize,
    view: &mut ReplayView,
) -> *mut ReplayPlan {
    let (initial, strokes) = unsafe {
        (
            from_raw_parts(initial, count),
            from_raw_parts(strokes, stroke_count),
        )
    };
    let additions = strokes
        .iter()
        .filter(|s| !s.preserve_alpha && s.count != 0)
        .map(|s| unsafe { s.ids() })
        .collect::<Vec<_>>();
    let Some(expanded) = paint_union(atlas, initial, &additions) else {
        return null_mut();
    };
    let rows = expanded.as_ref().map_or(count, Vec::len);
    let active = if rows == 0 {
        0
    } else {
        strokes
            .iter()
            .filter(|stroke| stroke.count != 0)
            .fold(0, |mask, stroke| mask | stroke.active)
    };
    *view = ReplayView {
        expanded: expanded
            .as_ref()
            .map_or(std::ptr::null(), |ids| ids.as_ptr()),
        count: rows,
        active,
    };
    Box::into_raw(Box::new(ReplayPlan { expanded, active }))
}

/// # Safety
/// Release only a live handle returned by arachne_plan_paint_replay_v1.
#[no_mangle]
pub unsafe extern "C" fn arachne_free_paint_replay_v1(plan: *mut ReplayPlan) {
    drop(unsafe { Box::from_raw(plan) });
}

#[repr(C)]
pub struct Channel {
    alpha: *mut f32,
    values: *mut f32,
}

struct ChannelView<'a> {
    alpha: &'a mut [f32],
    values: &'a mut [f32],
    components: usize,
}

impl ChannelView<'_> {
    fn apply32(&mut self, slot: usize, weight: f32, erase: bool, preserve_alpha: bool, ink: Ink) {
        let alpha = &mut self.alpha[slot];
        let first = slot * self.components;
        let pixels = &mut self.values[first..first + self.components];
        Self::blend32(alpha, pixels, weight, erase, preserve_alpha, ink);
    }

    fn apply_all<const C: usize>(&mut self, stroke: &PaintSamples, ink: Ink) {
        let (pixels, tail) = self.values.as_chunks_mut::<C>();
        debug_assert!(tail.is_empty());
        for ((alpha, pixel), &weight) in self.alpha.iter_mut().zip(pixels).zip(&stroke.weights) {
            Self::blend32(alpha, pixel, weight, stroke.erase, stroke.preserve_alpha, ink);
        }
    }

    #[inline]
    fn blend32(
        alpha: &mut f32, pixels: &mut [f32], weight: f32, erase: bool, preserve_alpha: bool, ink: Ink,
    ) {
        let remaining = 1.0 - weight;
        if preserve_alpha {
            let amount = *alpha * weight;
            for (pixel, component) in pixels.iter_mut().zip(ink.values) {
                let kept = *pixel * remaining;
                *pixel = if ink.wide {
                    (f64::from(kept) + f64::from(amount) * component) as f32
                } else {
                    kept + amount * component as f32
                };
            }
        } else {
            for (pixel, component) in pixels.iter_mut().zip(ink.values) {
                let kept = *pixel * remaining;
                *pixel = if erase {
                    kept
                } else if ink.wide {
                    (f64::from(kept) + f64::from(weight) * component) as f32
                } else {
                    kept + weight * component as f32
                };
            }
            *alpha *= remaining;
            if !erase {
                *alpha += weight;
            }
        }
    }

    fn apply64(&mut self, slot: usize, weight: f64, erase: bool, preserve_alpha: bool, ink: Ink) {
        let alpha = &mut self.alpha[slot];
        let first = slot * self.components;
        let pixels = &mut self.values[first..first + self.components];
        let remaining = 1.0 - weight;
        if preserve_alpha {
            let amount = f64::from(*alpha) * weight;
            for (pixel, component) in pixels.iter_mut().zip(ink.values) {
                *pixel = (f64::from(*pixel) * remaining + amount * component) as f32;
            }
        } else {
            // The multiply assignment rounded before the separate source-over add.
            for (pixel, component) in pixels.iter_mut().zip(ink.values) {
                let kept = (f64::from(*pixel) * remaining) as f32;
                *pixel = if erase {
                    kept
                } else {
                    (f64::from(kept) + weight * component) as f32
                };
            }
            *alpha = (f64::from(*alpha) * remaining) as f32;
            if !erase {
                *alpha = (f64::from(*alpha) + weight) as f32;
            }
        }
    }
}

pub(crate) struct PaintSamples {
    pub(crate) ids: Vec<i32>,
    pub(crate) weights: Vec<f32>,
    pub(crate) ink: [Option<Ink>; CHANNELS],
    pub(crate) erase: bool,
    pub(crate) preserve_alpha: bool,
}

pub(crate) struct PaintChannel {
    pub(crate) alpha: Vec<f32>,
    pub(crate) values: Vec<f32>,
}

#[derive(Default)]
pub(crate) struct SparsePaint {
    pub(crate) ids: Vec<i32>,
    pub(crate) channels: [Option<PaintChannel>; CHANNELS],
}

impl PaintChannel {
    pub(crate) fn with_capacity(rows: usize, components: usize) -> Self {
        Self {
            alpha: Vec::with_capacity(rows),
            values: Vec::with_capacity(rows * components),
        }
    }

    pub(crate) fn zeros(rows: usize, components: usize) -> Self {
        Self {
            alpha: vec![0.0; rows],
            values: vec![0.0; rows * components],
        }
    }
}

impl SparsePaint {
    pub(crate) fn clear(&mut self, coverage: impl Fn(i32) -> f32) {
        // Most selections affect a small band of the sorted pixel table.
        // The outer rows need neither per-channel arithmetic nor individual
        // moves. Keep the existing loop for arbitrary masks within that band.
        let Some(first) = self.ids.iter().position(|&id| coverage(id) != 0.0) else {
            return;
        };
        let mut end = self.ids.len();
        while end > first + 1 && coverage(self.ids[end - 1]) == 0.0 {
            end -= 1;
        }
        let mut to = first;
        for from in first..end {
            let id = self.ids[from];
            let remainder = 1.0 - coverage(id);
            if remainder == 0.0 {
                continue;
            }
            if to != from {
                self.ids[to] = id;
            } else if remainder == 1.0 {
                to += 1;
                continue;
            }
            for (channel, components) in self.channels.iter_mut().zip(COMPONENTS) {
                if let Some(channel) = channel {
                    channel.alpha[to] = channel.alpha[from] * remainder;
                    for i in 0..components {
                        channel.values[to * components + i] =
                            channel.values[from * components + i] * remainder;
                    }
                }
            }
            to += 1;
        }
        if to != end && end != self.ids.len() {
            self.ids.copy_within(end.., to);
            for (channel, n) in self.channels.iter_mut().zip(COMPONENTS) {
                if let Some(channel) = channel {
                    channel.alpha.copy_within(end.., to);
                    channel.values.copy_within(end * n.., to * n);
                }
            }
        }
        to += self.ids.len() - end;
        self.ids.truncate(to);
        for (channel, components) in self.channels.iter_mut().zip(COMPONENTS) {
            if let Some(channel) = channel {
                channel.alpha.truncate(to);
                channel.values.truncate(to * components);
            }
        }
    }

    pub(crate) fn expand(
        &mut self, atlas: usize, additions: &[&[i32]],
    ) -> Result<(), &'static str> {
        if let Some(expanded) =
            paint_union(atlas, &self.ids, additions).ok_or("笔触像素索引超出画布")?
        {
            for (channel, components) in self.channels.iter_mut().zip(COMPONENTS) {
                if let Some(previous) = channel {
                    let mut next = PaintChannel::zeros(expanded.len(), components);
                    // A small addition leaves most old rows in consecutive runs.
                    // Copy each run together, even across gaps in atlas IDs.
                    // Keep point copies for large interleaved selections.
                    let mut to = 0;
                    if expanded.len() - self.ids.len() <= self.ids.len() / 4 {
                        let mut from = 0;
                        while from < self.ids.len() {
                            to = lower_bound(&expanded, self.ids[from], to);
                            let count = 1 + self.ids[from + 1..].iter()
                                .zip(&expanded[to + 1..])
                                .take_while(|(a, b)| a == b)
                                .count();
                            next.alpha[to..to + count].copy_from_slice(&previous.alpha[from..from + count]);
                            next.values[to * components..(to + count) * components].copy_from_slice(
                                &previous.values[from * components..(from + count) * components],
                            );
                            from += count;
                            to += count;
                        }
                    } else {
                        for (from, &id) in self.ids.iter().enumerate() {
                            if expanded[to] != id {
                                to = lower_bound(&expanded, id, to + 1);
                            }
                            next.alpha[to] = previous.alpha[from];
                            next.values[to * components..(to + 1) * components].copy_from_slice(
                                &previous.values[from * components..(from + 1) * components],
                            );
                            to += 1;
                        }
                    }
                    *previous = next;
                }
            }
            self.ids = expanded;
        }
        Ok(())
    }

    /// Consume a complete batch, retaining its outer allocation for the next flush.
    pub(crate) fn flush(
        &mut self, atlas: usize, batch: &mut Vec<PaintSamples>,
    ) -> Result<(), &'static str> {
        // A first UV stroke already provides an ordered table. Check the
        // same bounds as paint_union and keep unordered or repeated IDs on
        // the standard replay path.
        if let [stroke] = batch.as_mut_slice() {
            let ids = &stroke.ids;
            if self.ids.is_empty()
                && self.channels.iter().all(Option::is_none)
                && !stroke.preserve_alpha
                && ids.first().is_some_and(|&id| id >= 0)
                && ids.last().is_some_and(|&id| (id as usize) < atlas)
                && ids.windows(2).all(|pair| pair[0] < pair[1])
            {
                self.ids = std::mem::take(&mut stroke.ids);
                self.apply_stroke(stroke, true);
                batch.clear();
                return Ok(());
            }
        }
        self.replay(atlas, batch)?;
        batch.clear();
        Ok(())
    }

    pub(crate) fn replay(
        &mut self,
        atlas: usize,
        strokes: &[PaintSamples],
    ) -> Result<(), &'static str> {
        let additions: Vec<_> = strokes
            .iter()
            .filter(|stroke| !stroke.preserve_alpha && !stroke.ids.is_empty())
            .map(|stroke| stroke.ids.as_slice())
            .collect();
        self.expand(atlas, &additions)?;
        if self.ids.is_empty() {
            return Ok(());
        }
        for stroke in strokes.iter().filter(|stroke| !stroke.ids.is_empty()) {
            self.apply_stroke(stroke, stroke.ids == self.ids);
        }
        Ok(())
    }

    fn apply_stroke(&mut self, stroke: &PaintSamples, all_rows: bool) {
        let mut active: Vec<_> = self
            .channels
            .iter_mut()
            .zip(stroke.ink)
            .zip(COMPONENTS)
            .filter_map(|((channel, ink), components)| {
                let ink = ink?;
                let channel = channel
                    .get_or_insert_with(|| PaintChannel::zeros(self.ids.len(), components));
                Some((
                    ChannelView {
                        alpha: &mut channel.alpha,
                        values: &mut channel.values,
                        components,
                    },
                    ink,
                ))
            })
            .collect();
        // A stroke covering the entire sparse table needs no slot lookup.
        // Replay each channel as one contiguous slice, in stroke order.
        if all_rows {
            for (channel, ink) in &mut active {
                if channel.components == 3 {
                    channel.apply_all::<3>(stroke, *ink);
                } else {
                    channel.apply_all::<1>(stroke, *ink);
                }
            }
            return;
        }
        apply_sparse_weights(&stroke.ids, &self.ids, &stroke.weights, |slot, weight| {
            for (channel, ink) in &mut active {
                channel.apply32(slot, weight, stroke.erase, stroke.preserve_alpha, *ink);
            }
        });
    }
}

pub(crate) fn apply_weights<T: Copy>(
    ids: &[i32],
    table: &[i32],
    weights: &[T],
    mut apply: impl FnMut(usize, T),
) {
    if ids == table {
        for (slot, &weight) in weights.iter().enumerate() {
            apply(slot, weight);
        }
        return;
    }
    apply_sparse_weights(ids, table, weights, apply);
}

fn apply_sparse_weights<T: Copy>(
    ids: &[i32], table: &[i32], weights: &[T], mut apply: impl FnMut(usize, T),
) {
    let mut slot = 0;
    for (&id, &weight) in ids.iter().zip(weights) {
        slot = lower_bound(table, id, slot);
        if table.get(slot) == Some(&id) {
            apply(slot, weight);
        }
    }
}

/// Reindex existing paint when the union grows and apply each ordered stroke.
/// # Safety
/// The plan and stroke descriptors are the same inputs used to prepare the
/// batch. For each present channel, output contains one alpha and the
/// appropriate one or three initialized premultiplied components per row.
/// When expanding, initial buffers cover the initial IDs and do not overlap
/// output. Output channels are mutually disjoint. Within a stroke IDs are
/// distinct, with one aligned weight each, in either f32 or f64 precision.
#[no_mangle]
pub unsafe extern "C" fn arachne_apply_paint_replay_v1(
    plan: &ReplayPlan,
    initial: *const i32,
    initial_count: usize,
    before: &[Channel; CHANNELS],
    outputs: &[Channel; CHANNELS],
    strokes: *const Stroke,
    stroke_count: usize,
) {
    let (initial, strokes) = unsafe {
        (
            from_raw_parts(initial, initial_count),
            from_raw_parts(strokes, stroke_count),
        )
    };
    let table = plan.expanded.as_deref().unwrap_or(initial);
    let rows = table.len();
    let mut channels: [Option<ChannelView>; CHANNELS] = std::array::from_fn(|i| {
        let channel = &outputs[i];
        if channel.alpha.is_null() {
            return None;
        }
        let components = COMPONENTS[i];
        Some(unsafe {
            ChannelView {
                alpha: from_raw_parts_mut(channel.alpha, rows),
                values: from_raw_parts_mut(channel.values, rows * components),
                components,
            }
        })
    });
    if plan.expanded.is_some() {
        let mut kept: Vec<_> = channels
            .iter_mut()
            .zip(before)
            .filter_map(|(output, previous)| {
                let output = output.as_mut().filter(|_| !previous.alpha.is_null())?;
                let alpha = unsafe { from_raw_parts(previous.alpha, initial_count) };
                let pixels =
                    unsafe { from_raw_parts(previous.values, initial_count * output.components) };
                Some((output, alpha, pixels))
            })
            .collect();
        let mut target = 0;
        for (src, &id) in initial.iter().enumerate() {
            target = lower_bound(table, id, target);
            for (out, alpha, pixels) in &mut kept {
                let n = out.components;
                out.alpha[target] = alpha[src];
                out.values[target * n..(target + 1) * n]
                    .copy_from_slice(&pixels[src * n..(src + 1) * n]);
            }
        }
    }
    for stroke in strokes {
        if stroke.active & plan.active == 0 || stroke.count == 0 {
            continue;
        }
        let ids = unsafe { stroke.ids() };
        let indices: Vec<_> = (0..CHANNELS)
            .filter(|&i| stroke.active & (1 << i) != 0)
            .collect();
        macro_rules! apply {
            ($weight:ty, $method:ident) => {{
                let weights =
                    unsafe { from_raw_parts(stroke.coverage.cast::<$weight>(), stroke.count) };
                apply_weights(ids, table, weights, |slot, weight| {
                    for &i in &indices {
                        if let Some(channel) = &mut channels[i] {
                            channel.$method(
                                slot,
                                weight,
                                stroke.erase,
                                stroke.preserve_alpha,
                                stroke.ink[i],
                            );
                        }
                    }
                })
            }};
        }
        if stroke.wide_coverage {
            apply!(f64, apply64);
        } else {
            apply!(f32, apply32);
        }
    }
}

#[test]
fn expanded_paint_preserves_gapped_rows_and_initializes_inserted_pixels() {
    let initial: Vec<_> = (0..128).map(|i| 3 * i + 2).collect();
    for additions in [
        vec![0, 190, 192, 384, 190, 255, 127, 129],
        (0..32).map(|i| i * 12).collect(),
        (0..128).map(|i| i * 3).rev().collect(),
    ] {
        let mut paint = SparsePaint {
            ids: initial.clone(),
            channels: COMPONENTS.map(|n| Some(PaintChannel {
                alpha: initial.iter().map(|&id| id as f32 * 0.001).collect(),
                values: (0..initial.len() * n).map(|i| (i + 1) as f32 * 0.002).collect(),
            })),
        };
        paint.expand(512, &[&additions]).unwrap();
        let mut expected = initial.clone();
        expected.extend(additions);
        expected.sort_unstable();
        expected.dedup();
        assert_eq!(paint.ids, expected);
        for (channel, n) in paint.channels.into_iter().zip(COMPONENTS) {
            let channel = channel.unwrap();
            for (to, &id) in expected.iter().enumerate() {
                let from = initial.binary_search(&id).ok();
                assert_eq!(channel.alpha[to], from.map_or(0., |_| id as f32 * 0.001));
                for c in 0..n {
                    let value = from.map_or(0., |i| (n * i + c + 1) as f32 * 0.002);
                    assert_eq!(channel.values[to * n + c], value);
                }
            }
        }
    }
}

#[test]
fn full_strokes_match_sparse_updates_for_every_channel() {
    let ids: Vec<i32> = (0..257).map(|i| i * 3 + 1).collect();
    let stroke = |erase, preserve_alpha| PaintSamples {
        ids: ids.clone(),
        weights: (0..ids.len()).map(|i| (i % 23) as f32 / 22.).collect(),
        ink: std::array::from_fn(|i| Some(Ink {
            values: [0.127 + i as f64 * 0.03, 0.041, 0.555],
            wide: i == 0 || i == 5,
        })),
        erase,
        preserve_alpha,
    };
    let mut full = SparsePaint::default();
    // One additional untouched row forces the usual slot lookup.
    let mut sparse = SparsePaint { ids: vec![999], ..Default::default() };
    for edit in [stroke(false, false), stroke(false, true), stroke(true, false), stroke(false, false)] {
        let edits = std::slice::from_ref(&edit);
        full.replay(1024, edits).unwrap();
        sparse.replay(1024, edits).unwrap();
        assert_eq!(full.ids, sparse.ids[..ids.len()]);
        for i in 0..CHANNELS {
            let a = full.channels[i].as_ref().unwrap();
            let b = sparse.channels[i].as_ref().unwrap();
            for (x, y) in a.values.iter().zip(&b.values).chain(a.alpha.iter().zip(&b.alpha)) {
                assert_eq!(x.to_bits(), y.to_bits());
            }
        }
    }
}

#[test]
fn flushing_an_ordered_first_stroke_transfers_only_valid_unique_ids() {
    let ordered = vec![0, 2, 4, 19];
    for (ids, preserve, moved) in [
        (ordered.clone(), false, true),
        (ordered, true, false),
        (vec![0, 2, 2, 19], false, false),
        (vec![0, 3, 2, 19], false, false),
        (vec![0, 2, 3, 20], false, false),
        (vec![0, -1, 3, 19], false, false),
    ] {
        let stroke = || PaintSamples {
            ids: ids.clone(),
            weights: vec![0.0, 0.25, 0.51, 1.0],
            ink: [Some(Ink { values: [0.75, 0.25, 0.41], wide: true }); CHANNELS],
            erase: false,
            preserve_alpha: preserve,
        };
        let mut batch = vec![stroke()];
        let original = batch[0].ids.as_ptr();
        let mut paint = SparsePaint::default();
        let mut reference = SparsePaint::default();
        let result = paint.flush(20, &mut batch);
        assert_eq!(result, reference.replay(20, &[stroke()]));
        assert_eq!(result.is_ok(), batch.is_empty());
        assert_eq!(paint.ids.as_ptr() == original, moved);
        assert_eq!(paint.ids, reference.ids);
        for (a, b) in paint.channels.iter().zip(&reference.channels) {
            assert_eq!(a.as_ref().map(|c| &c.alpha), b.as_ref().map(|c| &c.alpha));
            assert_eq!(a.as_ref().map(|c| &c.values), b.as_ref().map(|c| &c.values));
        }
    }
}

#[test]
fn clearing_sparse_rows_preserves_the_unaffected_prefix_and_suffix() {
    let before: Vec<i32> = (0..85).map(|i| i * 3 + 1).collect();
    for range in [0..0, 0..1, 84..85, 5..24, 4..78, 0..85] {
        let mut paint = SparsePaint {
            ids: before.clone(),
            channels: COMPONENTS.map(|n| Some(PaintChannel {
                alpha: before.iter().map(|&id| id as f32 * 0.002).collect(),
                values: (0..before.len() * n).map(|i| (i + 1) as f32 * 0.003).collect(),
            })),
        };
        let coverage = |id: i32| {
            let row = (id / 3) as usize;
            if !range.contains(&row) { 0.0 }
            else if row % 5 == 3 { 0.41 }
            else { 1.0 }
        };
        paint.clear(coverage);
        let kept: Vec<_> = before.iter().copied().filter(|&id| coverage(id) < 1.0).collect();
        assert_eq!(paint.ids, kept);
        for (channel, n) in paint.channels.into_iter().zip(COMPONENTS) {
            let channel = channel.unwrap();
            assert_eq!(channel.alpha.len(), kept.len());
            assert_eq!(channel.values.len(), kept.len() * n);
            for (i, &id) in kept.iter().enumerate() {
                let factor = 1.0 - coverage(id);
                assert_eq!(channel.alpha[i], (id as f32 * 0.002) * factor);
                for c in 0..n {
                    let value = ((id / 3) as usize * n + c + 1) as f32 * 0.003;
                    assert_eq!(channel.values[i * n + c], value * factor);
                }
            }
        }
    }
}
