//! Apply and sample sparse masks without materializing index gathers.

use crate::pixel_index::{lower_bound, lower_bound_by};
use std::ffi::c_void;
use std::slice::{from_raw_parts, from_raw_parts_mut};

pub(crate) struct Mask<'a> {
    pub(crate) ids: &'a [i32],
    pub(crate) alpha: &'a [f32],
    pub(crate) value: &'a [f32],
}

impl Mask<'_> {
    fn lookup(&self, key: i32, previous: &mut usize) -> Option<(f32, f32)> {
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

/// # Safety
/// The authored mask buffers contain mask_len values and IDs in sorted
/// order. The borrowed target IDs and writable values contain count
/// elements and do not overlap each other or the mask.
#[no_mangle]
pub unsafe extern "C" fn arachne_apply_sparse_mask_v1(
    ids: *const i32,
    alpha: *const f32,
    value: *const f32,
    mask_len: usize,
    queries: *const i32,
    output: *mut f32,
    count: usize,
) {
    let (mask, queries, output) = unsafe {
        (
            Mask {
                ids: from_raw_parts(ids, mask_len),
                alpha: from_raw_parts(alpha, mask_len),
                value: from_raw_parts(value, mask_len),
            },
            from_raw_parts(queries, count),
            from_raw_parts_mut(output, count),
        )
    };
    let mut previous = 0;
    for (&query, base) in queries.iter().zip(output) {
        if let Some((alpha, value)) = mask.lookup(query, &mut previous) {
            *base = *base * (1.0 - alpha) + value;
        }
    }
}

fn replay_material_mask<I: Copy + Into<i64>, T>(
    mask: &Mask<'_>, queries: &[I], output: &mut [T], blend: impl Fn(&mut T, f32, f32),
) {
    let (Some(&first), Some(&last)) = (queries.first(), queries.last()) else { return };
    let (first, last) = (first.into(), last.into());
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
        row = lower_bound_by(queries, row, |&query| query.into() < key);
        if queries.get(row).is_some_and(|&query| query.into() == key) {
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
                replay_material_mask(&mask, queries, output, |base, inverse, value| {
                    *base = *base * f64::from(inverse) + f64::from(value);
                });
            } else {
                let output = unsafe { from_raw_parts_mut(coverage.cast::<f32>(), count) };
                replay_material_mask(&mask, queries, output, |base, inverse, value| {
                    *base = *base * inverse + value;
                });
            }
        }};
    }
    if wide_ids { replay!(i64) } else { replay!(i32) }
}

/// # Safety
/// The three authored buffers share mask_len and sorted IDs. Coordinates
/// and independent writable outputs have count elements. The finite UV
/// inputs are normalized against the raster, with a possibly cropped
/// source of size * size whose local origin is offset by left and bottom.
#[no_mangle]
pub unsafe extern "C" fn arachne_sample_sparse_mask_v1(
    ids: *const i32,
    alpha: *const f32,
    value: *const f32,
    mask_len: usize,
    size: usize,
    raster: usize,
    left: usize,
    bottom: usize,
    u: *const f64,
    v: *const f64,
    count: usize,
    out_alpha: *mut f32,
    out_value: *mut f32,
) {
    let (mask, us, vs, out_alpha, out_value) = unsafe {
        (
            Mask {
                ids: from_raw_parts(ids, mask_len),
                alpha: from_raw_parts(alpha, mask_len),
                value: from_raw_parts(value, mask_len),
            },
            from_raw_parts(u, count),
            from_raw_parts(v, count),
            from_raw_parts_mut(out_alpha, count),
            from_raw_parts_mut(out_value, count),
        )
    };
    let mut cursors = [[0; 2]; 2];
    for index in 0..count {
        (out_alpha[index], out_value[index]) =
            mask.sample([size, raster, left, bottom], (us[index], vs[index]), &mut cursors);
    }
}

/// Rasterize a translated uniform rectangle from its two bilinear axes.
///
/// # Safety
/// Width and height are positive. The axes contain width and height pairs.
/// The writable output contains width * height floats and does not alias them.
#[no_mangle]
pub unsafe extern "C" fn arachne_translated_rect_mask_v1(
    columns: *const [f64; 2],
    rows: *const [f64; 2],
    width: usize,
    height: usize,
    base: f32,
    opacity: f32,
    value: f32,
    output: *mut f32,
) {
    let (columns, rows, output) = unsafe {
        (
            from_raw_parts(columns, width),
            from_raw_parts(rows, height),
            from_raw_parts_mut(output, width * height),
        )
    };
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
