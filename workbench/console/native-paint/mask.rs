//! Apply and sample sparse masks without materializing index gathers.

use crate::pixel_index::{lower_bound, lower_bound_by};
use std::ffi::c_void;
use std::slice::{from_raw_parts, from_raw_parts_mut};

pub(crate) const DOCUMENT_TILE_PIXELS: usize = 131_072;

pub(crate) fn occupied_ids(tile: &[[f32; 4]], offset: usize, output: &mut Vec<isize>) {
    output.clear();
    // Gather positive alpha in document order. Full groups emit a
    // contiguous range; partially covered groups visit only the set bits.
    let (groups, tail) = tile.as_chunks::<8>();
    for (i, pixels) in groups.iter().enumerate() {
        let mut flags = 0_u8;
        for (bit, rgba) in pixels.iter().enumerate() {
            flags |= u8::from(rgba[3] > 0.0) << bit;
        }
        let start = offset + 8 * i;
        if flags == u8::MAX {
            output.extend((start..start + 8).map(|i| i as isize));
        } else {
            while flags != 0 {
                output.push((start + flags.trailing_zeros() as usize) as isize);
                flags &= flags - 1;
            }
        }
    }
    let end = offset + 8 * groups.len();
    for (i, rgba) in tail.iter().enumerate() {
        if rgba[3] > 0.0 {
            output.push((end + i) as isize);
        }
    }
}

#[test]
fn occupied_groups_preserve_document_offsets_and_positive_alpha_order() {
    let alpha = [0., 1., f32::NAN, -0., 0.125, -1., f32::from_bits(1), 0.];
    let mut pixels = [[0.; 4]; 27];
    for (i, pixel) in pixels.iter_mut().enumerate() {
        pixel[3] = if (8..16).contains(&i) { 1. } else { alpha[i % 8] };
    }
    let offset = DOCUMENT_TILE_PIXELS + 5;
    let mut actual = vec![-1];
    for len in (0..=pixels.len()).rev() {
        occupied_ids(&pixels[..len], offset, &mut actual);
        let expected: Vec<_> = (0..len)
            .filter(|&i| pixels[i][3] > 0.)
            .map(|i| (offset + i) as isize)
            .collect();
        assert_eq!(actual, expected);
    }
}

pub(crate) struct Mask<'a> {
    pub(crate) ids: &'a [i32],
    pub(crate) alpha: &'a [f32],
    pub(crate) value: &'a [f32],
}

impl Mask<'_> {
    pub(crate) fn lookup(&self, key: i32, previous: &mut usize) -> Option<(f32, f32)> {
        *previous = lower_bound(self.ids, key, *previous);
        let index = *previous;
        if self.ids.get(index) == Some(&key) {
            Some((self.alpha[index], self.value[index]))
        } else {
            None
        }
    }

    #[inline]
    pub(crate) fn sample(
        &self,
        [size, raster, left, bottom]: [usize; 4],
        (u, v): (f64, f64),
        cursors: &mut [[usize; 2]; 2],
    ) -> (f32, f32) {
        let x = u * raster as f64 - 0.5 - left as f64;
        let y = (1.0 - v) * raster as f64 - 0.5 - bottom as f64;
        let (col, row) = (x.floor() as isize, y.floor() as isize);
        let (fx, fy) = (x - col as f64, y - row as f64);
        let mut opacity = 0.0_f32;
        let mut coverage = 0.0_f32;
        for (dy, wy) in [1.0 - fy, fy].into_iter().enumerate() {
            let y = (row + dy as isize) as usize;
            if y >= size {
                continue;
            }
            for (dx, wx) in [1.0 - fx, fx].into_iter().enumerate() {
                let x = (col + dx as isize) as usize;
                if x >= size {
                    continue;
                }
                let key = (y * size + x) as i32;
                if let Some((a, b)) = self.lookup(key, &mut cursors[dy][dx]) {
                    opacity = (f64::from(opacity) + f64::from(a) * wx * wy) as f32;
                    coverage = (f64::from(coverage) + f64::from(b) * wx * wy) as f32;
                }
            }
        }
        (opacity, coverage)
    }
}

pub(crate) fn replay_material_mask<I: Copy, T>(
    mask: &Mask<'_>, queries: &[I], output: &mut [T], key_of: impl Fn(I) -> i64,
    blend: impl Fn(&mut T, f32, f32),
) {
    let (Some(&first), Some(&last)) = (queries.first(), queries.last()) else { return };
    let (first, last) = (key_of(first), key_of(last));
    let start = mask.ids.partition_point(|&id| i64::from(id) < first);
    let mut row = 0;
    for index in start..mask.ids.len() {
        let id = mask.ids[index];
        let key = i64::from(id);
        if key > last {
            break;
        }
        // NumPy writes the last authored entry to the first matching query.
        if mask.ids.get(index + 1) == Some(&id) {
            continue;
        }
        row = lower_bound_by(queries, row, |&query| key_of(query) < key);
        if queries.get(row).is_some_and(|&query| key_of(query) == key) {
            blend(&mut output[row], 1.0 - mask.alpha[index], mask.value[index]);
        }
    }
}

/// Replay accumulated material mask strokes on the intersecting tile samples.
///
/// # Safety
/// The three mask buffers have mask_len entries, and IDs in both inputs are
/// sorted. Queries has count i32 or i64 entries. Output has count aligned
/// f32 or f64 entries, initialized and disjoint from all inputs.
#[no_mangle]
pub unsafe extern "C" fn arachne_apply_material_mask_strokes_v1(
    ids: *const i32, alpha: *const f32, value: *const f32, mask_len: usize,
    queries: *const c_void, count: usize, wide_ids: bool, coverage: *mut c_void, wide_coverage: bool,
) {
    let mask = unsafe { Mask {
        ids: from_raw_parts(ids, mask_len),
        alpha: from_raw_parts(alpha, mask_len),
        value: from_raw_parts(value, mask_len),
    } };
    macro_rules! replay {
        ($id:ty) => {{
            let queries = unsafe { from_raw_parts(queries.cast::<$id>(), count) };
            if wide_coverage {
                let output = unsafe { from_raw_parts_mut(coverage.cast::<f64>(), count) };
                replay_material_mask(&mask, queries, output, i64::from, |base, inverse, value| {
                    *base = *base * f64::from(inverse) + f64::from(value);
                });
            } else {
                let output = unsafe { from_raw_parts_mut(coverage.cast::<f32>(), count) };
                replay_material_mask(&mask, queries, output, i64::from, |base, inverse, value| {
                    *base = *base * inverse + value;
                });
            }
        }};
    }
    if wide_ids { replay!(i64) } else { replay!(i32) }
}

pub(crate) fn rasterize_translated_rectangle(
    columns: &[[f64; 2]],
    rows: &[[f64; 2]],
    base: f32,
    opacity: f32,
    value: f32,
    output: &mut [f32],
) {
    let width = columns.len();
    let authored = f64::from(value * opacity);
    let opacity = f64::from(opacity);
    for (row, y) in output.chunks_exact_mut(width).zip(rows) {
        for (pixel, x) in row.iter_mut().zip(columns) {
            let mut alpha = 0_f32;
            let mut ink = 0_f32;
            // Preserve the corner order and intermediate f32 rounding of
            // the sparse mask sampler.
            for &wy in y {
                for &wx in x {
                    alpha = (f64::from(alpha) + opacity * wx * wy) as f32;
                    ink = (f64::from(ink) + authored * wx * wy) as f32;
                }
            }
            *pixel = base * (1.0 - alpha) + ink;
        }
    }
}
