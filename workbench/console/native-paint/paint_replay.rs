//! Merge sparse transformed paint into its original atlas.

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

struct Plane<'a> {
    alpha: &'a [f32],
    pixels: &'a [f32],
    components: usize,
}

struct Samples<'a> {
    ids: &'a [i32],
    planes: Vec<Plane<'a>>,
}

impl<'a> Samples<'a> {
    unsafe fn read(source: &'a PaintSource, planes: usize) -> Self {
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

fn merge(
    source: &Samples<'_>, tiles: &[Samples<'_>], erase: Option<(&[u8], &[f32])>,
    mut visit: impl FnMut(i32, MergedPixel<'_>),
) {
    let keep = |row| erase.map_or(1.0, |(selected, coverage)| {
        if selected[row] == 0 { 1.0 } else { 1.0 - coverage[row] }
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

/// Count or write the painted part of a transformed sparse atlas. Source
/// removal is applied before the transformed texels are composited.
///
/// # Safety
/// Sources and tiles each contain unique sorted IDs with plane_count
/// initialized channel descriptors. Tiles are in strictly ascending, disjoint
/// ID ranges. The optional erase arrays have source.count entries. In write
/// mode, output IDs and all disjoint output planes each hold capacity records,
/// as obtained from a count call with the same inputs.
#[no_mangle]
pub unsafe extern "C" fn arachne_merge_paint_transform_v1(
    source: &PaintSource, tiles: *const PaintSource, tile_count: usize, plane_count: usize,
    selected: *const u8, coverage: *const f32, output_ids: *mut MaybeUninit<i32>,
    outputs: *const PaintOutput, capacity: usize,
) -> usize {
    let erase = (!selected.is_null()).then(|| unsafe {
        (from_raw_parts(selected, source.count), from_raw_parts(coverage, source.count))
    });
    let (source, tiles) = unsafe {
        (Samples::read(source, plane_count), from_raw_parts(tiles, tile_count).iter()
            .map(|tile| Samples::read(tile, plane_count)).collect::<Vec<_>>())
    };
    let mut used = 0;
    if output_ids.is_null() {
        merge(&source, &tiles, erase, |_, pixel| {
            used += usize::from((0..plane_count).any(|plane| pixel.alpha(plane) > 0.0));
        });
    } else {
        let ids = unsafe { from_raw_parts_mut(output_ids, capacity) };
        let mut planes = unsafe { from_raw_parts(outputs, plane_count) }.iter().zip(&source.planes)
            .map(|(output, input)| unsafe {
                (from_raw_parts_mut(output.alpha, capacity),
                 from_raw_parts_mut(output.pixels, capacity * input.components), input.components)
            }).collect::<Vec<_>>();
        merge(&source, &tiles, erase, |id, pixel| {
            if !(0..plane_count).any(|plane| pixel.alpha(plane) > 0.0) {
                return;
            }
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
    used
}
