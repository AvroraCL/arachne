//! Write sparse paint edits without materializing a dense atlas.

use crate::paint_batch::{PaintChannel, SparsePaint, COMPONENTS};
use crate::pixel_index::lower_bound;
use std::mem::MaybeUninit;
use std::slice::{from_raw_parts, from_raw_parts_mut};

#[repr(C)]
pub struct PaintSourcePlane {
    alpha: *const f32,
    pixels: *const f32,
    components: usize,
}

#[repr(C)]
pub struct PaintSource {
    ids: *const i32,
    count: usize,
    planes: *const PaintSourcePlane,
}

#[repr(C)]
pub struct PaintOutput {
    alpha: *mut MaybeUninit<f32>,
    pixels: *mut MaybeUninit<f32>,
}

pub(crate) struct Plane<'a> {
    pub(crate) alpha: &'a [f32],
    pub(crate) pixels: &'a [f32],
    pub(crate) components: usize,
}

pub(crate) struct Samples<'a> {
    pub(crate) ids: &'a [i32],
    pub(crate) planes: Vec<Plane<'a>>,
}

type OutputPlane<'a> = (&'a mut [MaybeUninit<f32>], &'a mut [MaybeUninit<f32>], usize);

unsafe fn output_planes<'a>(
    outputs: &'a [PaintOutput], source: &Samples<'_>, count: usize,
) -> Vec<OutputPlane<'a>> {
    outputs.iter().zip(&source.planes).map(|(output, input)| unsafe {
        (from_raw_parts_mut(output.alpha, count),
         from_raw_parts_mut(output.pixels, count * input.components), input.components)
    }).collect()
}

impl<'a> Samples<'a> {
    pub(crate) fn borrow(source: &'a SparsePaint, present: &[usize]) -> Self {
        let planes = present.iter().map(|&i| {
            let channel = source.channels[i].as_ref().expect("transformed channel is present");
            Plane { alpha: &channel.alpha, pixels: &channel.values, components: COMPONENTS[i] }
        }).collect();
        Self { ids: &source.ids, planes }
    }

    pub(crate) unsafe fn read(source: &'a PaintSource, planes: usize) -> Self {
        let ids = unsafe { from_raw_parts(source.ids, source.count) };
        let planes = unsafe { from_raw_parts(source.planes, planes) }.iter().map(|plane| Plane {
            alpha: unsafe { from_raw_parts(plane.alpha, source.count) },
            pixels: unsafe { from_raw_parts(plane.pixels, source.count * plane.components) },
            components: plane.components,
        }).collect();
        Self { ids, planes }
    }

    fn pixel(&self, row: usize) -> Pixel<'_> {
        Pixel { row, planes: &self.planes }
    }
}

#[derive(Clone, Copy)]
struct Pixel<'a> {
    row: usize,
    planes: &'a [Plane<'a>],
}

impl Pixel<'_> {
    fn alpha(&self, plane: usize) -> f32 {
        self.planes[plane].alpha[self.row]
    }

    fn value(&self, plane: usize, component: usize) -> f32 {
        let plane = &self.planes[plane];
        plane.pixels[self.row * plane.components + component]
    }
}

#[derive(Clone, Copy)]
struct MergedPixel<'a> {
    original: Option<Pixel<'a>>,
    placed: Option<Pixel<'a>>,
    keep: f32,
}

impl MergedPixel<'_> {
    fn alpha(&self, plane: usize) -> f32 {
        let base = self.original.map_or(0.0, |pixel| pixel.alpha(plane)) * self.keep;
        self.placed.map_or(base, |pixel| {
            let alpha = pixel.alpha(plane);
            base * (1.0 - alpha) + alpha
        })
    }

    fn value(&self, plane: usize, component: usize, remaining: f32) -> f32 {
        let base = self.original.map_or(0.0, |pixel| pixel.value(plane, component)) * self.keep;
        self.placed.map_or(base, |pixel| base * remaining + pixel.value(plane, component))
    }
}

fn copy_span<T: Copy>(source: &[T], destination: &mut [MaybeUninit<T>]) {
    for (&value, slot) in source.iter().zip(destination) {
        slot.write(value);
    }
}

pub(crate) type AllocatePaint = unsafe extern "C" fn(
    usize, &mut *mut MaybeUninit<i32>, &mut *const PaintOutput,
) -> bool;

/// Extend the atlas with missing texels without modifying existing planes.
///
/// # Safety
/// The source describes initialized planes and sorted unique IDs. Extra has
/// extra_count initialized IDs. The callback supplies disjoint writable IDs
/// and per-channel buffers sized to the requested count, or declines output.
#[no_mangle]
pub unsafe extern "C" fn arachne_expand_sparse_paint_v1(
    source: &PaintSource, plane_count: usize, extra: *const i32, extra_count: usize,
    allocate: AllocatePaint,
) {
    let source = unsafe { Samples::read(source, plane_count) };
    let extra = unsafe { from_raw_parts(extra, extra_count) };
    let mut missing = Vec::new();
    let mut next = 0;
    for &id in extra {
        next = lower_bound(source.ids, id, next);
        if source.ids.get(next) != Some(&id) {
            missing.push(id);
        }
    }
    if missing.is_empty() {
        return;
    }
    if !missing.is_sorted() {
        missing.sort_unstable();
    }
    missing.dedup();
    let count = source.ids.len() + missing.len();
    let mut out_ids = std::ptr::null_mut();
    let mut descriptors = std::ptr::null();
    if !unsafe { allocate(count, &mut out_ids, &mut descriptors) } {
        return;
    }
    let (ids, mut planes) = unsafe {
        (from_raw_parts_mut(out_ids, count),
         output_planes(from_raw_parts(descriptors, plane_count), &source, count))
    };

    let (mut existing, mut added, mut destination) = (0, 0, 0);
    while destination < count {
        let old = source.ids.get(existing).copied();
        let new = missing.get(added).copied();
        if old.is_some() && (new.is_none() || old < new) {
            let end = new.map_or(source.ids.len(), |id| lower_bound(source.ids, id, existing));
            let written = destination..destination + end - existing;
            copy_span(&source.ids[existing..end], &mut ids[written.clone()]);
            for (input, (alpha, pixels, parts)) in source.planes.iter().zip(&mut planes) {
                copy_span(&input.alpha[existing..end], &mut alpha[written.clone()]);
                copy_span(&input.pixels[existing * *parts..end * *parts],
                          &mut pixels[written.start * *parts..written.end * *parts]);
            }
            destination = written.end;
            existing = end;
        } else {
            let end = old.map_or(missing.len(), |id| lower_bound(&missing, id, added));
            let written = destination..destination + end - added;
            copy_span(&missing[added..end], &mut ids[written.clone()]);
            for (alpha, pixels, parts) in &mut planes {
                alpha[written.clone()].fill(MaybeUninit::new(0.0));
                pixels[written.start * *parts..written.end * *parts].fill(MaybeUninit::new(0.0));
            }
            destination = written.end;
            added = end;
        }
    }
}

pub(crate) type Erase<'a> = Option<(&'a [u8], Option<&'a [f32]>)>;

fn merge(
    source: &Samples<'_>, tiles: &[Samples<'_>], erase: Erase<'_>,
    mut visit: impl FnMut(i32, MergedPixel<'_>),
) {
    let keep = |row| erase.map_or(1.0, |(selected, coverage)| {
        if selected[row] == 0 { 1.0 } else { 1.0 - coverage.map_or(1.0, |opacity| opacity[row]) }
    });
    let mut row = 0;
    for tile in tiles {
        for (destination, &id) in tile.ids.iter().enumerate() {
            while source.ids.get(row).is_some_and(|&previous| previous < id) {
                visit(source.ids[row], MergedPixel { original: Some(source.pixel(row)), placed: None, keep: keep(row) });
                row += 1;
            }
            let (original, keep) = if source.ids.get(row) == Some(&id) {
                let previous = row;
                row += 1;
                (Some(source.pixel(previous)), keep(previous))
            } else {
                (None, 1.0)
            };
            visit(id, MergedPixel { original, placed: Some(tile.pixel(destination)), keep });
        }
    }
    for (row, &id) in source.ids.iter().enumerate().skip(row) {
        visit(id, MergedPixel { original: Some(source.pixel(row)), placed: None, keep: keep(row) });
    }
}

pub(crate) fn merge_sparse_transform(
    source: &Samples<'_>, tiles: &[Samples<'_>], erase: Erase<'_>, present: &[usize],
) -> SparsePaint {
    let count = painted_count(source, tiles, erase);
    let mut result = SparsePaint::default();
    result.ids.reserve_exact(count);
    for &i in present {
        result.channels[i] = Some(PaintChannel::with_capacity(count, COMPONENTS[i]));
    }
    painted_pixels(source, tiles, erase, |id, pixel| {
        result.ids.push(id);
        for (plane, &i) in present.iter().enumerate() {
            let output = result.channels[i].as_mut().expect("merged plane was allocated");
            output.alpha.push(pixel.alpha(plane));
            let remaining = pixel.placed.map_or(1.0, |placed| 1.0 - placed.alpha(plane));
            for part in 0..COMPONENTS[i] {
                output.values.push(pixel.value(plane, part, remaining));
            }
        }
    });
    result
}

fn painted_pixels(
    source: &Samples<'_>, tiles: &[Samples<'_>], erase: Erase<'_>,
    mut visit: impl FnMut(i32, MergedPixel<'_>),
) {
    merge(source, tiles, erase, |id, pixel| {
        if (0..source.planes.len()).any(|plane| pixel.alpha(plane) > 0.0) {
            visit(id, pixel);
        }
    });
}

fn painted_count(source: &Samples<'_>, tiles: &[Samples<'_>], erase: Erase<'_>) -> usize {
    let mut count = 0;
    painted_pixels(source, tiles, erase, |_, _| count += 1);
    count
}

/// # Safety
/// The allocation callback must return disjoint writable buffers for every plane.
pub(crate) unsafe fn write_sparse_clear(
    source: &Samples<'_>, coverage: impl Fn(i32) -> f32, allocate: AllocatePaint,
) {
    let mut count = 0;
    let mut changed = false;
    for &id in source.ids {
        let selected = coverage(id);
        count += usize::from(selected < 1.0);
        changed |= selected > 0.0;
    }
    if !changed {
        return;
    }
    let mut output_ids = std::ptr::null_mut();
    let mut descriptors = std::ptr::null();
    if !unsafe { allocate(count, &mut output_ids, &mut descriptors) } || count == 0 {
        return;
    }
    let (ids, mut planes) = unsafe {
        (from_raw_parts_mut(output_ids, count),
         output_planes(from_raw_parts(descriptors, source.planes.len()), source, count))
    };
    let mut written = 0;
    for (row, &id) in source.ids.iter().enumerate() {
        let keep = 1.0 - coverage(id);
        if keep == 0.0 {
            continue;
        }
        ids[written].write(id);
        for (input, (alpha, values, components)) in source.planes.iter().zip(&mut planes) {
            let parts = *components;
            alpha[written].write(input.alpha[row] * keep);
            for (output, &value) in values[written * parts..(written + 1) * parts].iter_mut()
                .zip(&input.pixels[row * parts..(row + 1) * parts])
            {
                output.write(value * keep);
            }
        }
        written += 1;
    }
}

/// # Safety
/// The allocation callback must return disjoint writable buffers for every plane.
pub(crate) unsafe fn write_sparse_transform(
    source: &Samples<'_>, tiles: &[Samples<'_>], erase: Erase<'_>, allocate: AllocatePaint,
) {
    let count = painted_count(source, tiles, erase);
    let mut output_ids = std::ptr::null_mut();
    let mut descriptors = std::ptr::null();
    if !unsafe { allocate(count, &mut output_ids, &mut descriptors) } || count == 0 {
        return;
    }
    let (ids, mut planes) = unsafe {
        (from_raw_parts_mut(output_ids, count),
         output_planes(from_raw_parts(descriptors, source.planes.len()), source, count))
    };
    let mut used = 0;
    painted_pixels(source, tiles, erase, |id, pixel| {
        ids[used].write(id);
        for (plane, (alpha, values, components)) in planes.iter_mut().enumerate() {
            alpha[used].write(pixel.alpha(plane));
            let remaining = pixel.placed.map_or(1.0, |placed| 1.0 - placed.alpha(plane));
            let first = used * *components;
            for (component, value) in values[first..first + *components].iter_mut().enumerate() {
                value.write(pixel.value(plane, component, remaining));
            }
        }
        used += 1;
    });
}
