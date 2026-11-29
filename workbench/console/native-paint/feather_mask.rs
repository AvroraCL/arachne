//! Build and sample a feathered tile from ordered sparse drawing masks.

use crate::filters::blur;
use crate::mask::Mask;
use std::slice::{from_raw_parts, from_raw_parts_mut};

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

    fn sample(&self, id: i32) -> f32 {
        let id = id as usize;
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

/// # Safety
/// Release only a live result of arachne_prepare_feathered_mask_v1.
#[no_mangle]
pub unsafe extern "C" fn arachne_free_feathered_mask_v1(mask: *mut FeatheredMask) {
    drop(unsafe { Box::from_raw(mask) });
}

/// # Safety
/// IDs and output cover count disjoint, aligned entries.
#[no_mangle]
pub unsafe extern "C" fn arachne_sample_feathered_mask_v1(
    mask: &FeatheredMask,
    ids: *const i32,
    count: usize,
    output: *mut f32,
) {
    let (ids, output) = unsafe {
        (
            from_raw_parts(ids, count),
            from_raw_parts_mut(output, count),
        )
    };
    for (&id, pixel) in ids.iter().zip(output) {
        *pixel = mask.sample(id);
    }
}
