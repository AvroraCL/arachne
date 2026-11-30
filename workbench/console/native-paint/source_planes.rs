//! Draw image and paint source planes without building Python RGBA tiles.

use crate::composite::{draw_source, TileBlend};
use crate::feather_mask::DrawingMask;
use crate::mask::DOCUMENT_TILE_PIXELS;
use std::slice::{from_raw_parts, from_raw_parts_mut};

/// Draw a dense source, including a strided crop of a top-down image.
/// # Safety
/// Target holds width * rows writable pixels. Source spans at least
/// (rows - 1) * stride + width initialized pixels and does not alias target.
/// Width and rows are positive, stride is at least width. Options and mask
/// borrow valid data as specified by the drawing tile ABI.
#[no_mangle]
pub unsafe extern "C" fn arachne_draw_dense_plane_v2(
    target: *mut [f32; 4], source: *const [f32; 4], width: usize, rows: usize, stride: usize,
    reverse: bool, local: bool, store: bool, options: &TileBlend, mask: Option<&DrawingMask>,
) -> f32 {
    let Ok(mut gates) = (unsafe { options.tone_gates() }) else { return f32::NAN };
    let target = unsafe { from_raw_parts_mut(target, width * rows) };
    let sample = options.sample as usize;
    let input = unsafe { from_raw_parts(source, (rows - 1) * stride + width) };
    if local {
        if sample >= target.len() {
            return -1.0;
        }
        let row = sample / width;
        let src_row = if reverse { rows - 1 - row } else { row };
        let ink = input[src_row * stride + sample % width];
        let pixel = (ink[3] > 0.0).then_some((sample, ink));
        return draw_source(target, pixel.into_iter(), options, mask, store, gates.as_mut());
    }
    let tile_rows = (DOCUMENT_TILE_PIXELS / width).max(1);
    let mut picked = -1.0;
    for first in (0..rows).step_by(tile_rows) {
        let last = (first + tile_rows).min(rows);
        let tile = (first..last).flat_map(|row| {
            let src_row = if reverse { rows - 1 - row } else { row };
            input[src_row * stride..][..width].iter().copied().enumerate()
                .filter(|(_, ink)| ink[3] > 0.0).map(move |(col, ink)| (row * width + col, ink))
        });
        let hit = draw_source(target, tile, options, mask, store, gates.as_mut());
        if hit >= 0.0 {
            picked = hit;
        }
    }
    picked
}

#[repr(C)]
pub struct PaintWindow {
    grid: usize,
    x: usize,
    y: usize,
    side: usize,
}

/// Draw the sorted IDs, alpha, and premultiplied RGB produced by paint replay.
/// # Safety
/// The input planes have count initialized entries and cannot alias the
/// writable target. IDs are sorted, distinct and nonnegative. Without a
/// window, they index the target directly. A window must fit the source grid
/// and its side squared must match the target length. Options and mask
/// borrow valid data as specified by the drawing tile ABI.
#[no_mangle]
pub unsafe extern "C" fn arachne_draw_sparse_plane_v2(
    target: *mut [f32; 4], length: usize, ids: *const i32, alpha: *const f32,
    rgb: *const [f32; 3], count: usize, window: Option<&PaintWindow>,
    local: bool, store: bool, options: &TileBlend, mask: Option<&DrawingMask>,
) -> f32 {
    if count == 0 {
        return -1.0;
    }
    let Ok(mut gates) = (unsafe { options.tone_gates() }) else { return f32::NAN };
    let (target, ids, alpha, rgb) = unsafe {
        (from_raw_parts_mut(target, length), from_raw_parts(ids, count),
         from_raw_parts(alpha, count), from_raw_parts(rgb, count))
    };
    let pixel = |i| {
        let [r, g, b]: [f32; 3] = rgb[i];
        [r, g, b, alpha[i]]
    };
    let sample = options.sample as usize;
    if local {
        if sample >= length {
            return -1.0;
        }
        let id = window.map_or(sample, |w| (sample / w.side + w.y) * w.grid + w.x + sample % w.side);
        let ink = ids.binary_search(&(id as i32)).ok().map(|i| (sample, pixel(i)));
        return draw_source(target, ink.into_iter(), options, mask, store, gates.as_mut());
    }
    let mut picked = -1.0;
    let mut draw = |hit: f32| {
        if hit >= 0.0 {
            picked = hit;
        }
    };
    if let Some(w) = window {
        let first = ids.partition_point(|&id| (id as usize) < w.y * w.grid);
        let last = ids.partition_point(|&id| (id as usize) < (w.y + w.side) * w.grid);
        for start in (first..last).step_by(DOCUMENT_TILE_PIXELS) {
            let tile = (start..(start + DOCUMENT_TILE_PIXELS).min(last)).filter_map(|i| {
                let id = ids[i] as usize;
                let col = (id % w.grid).checked_sub(w.x)?;
                (col < w.side).then(|| ((id / w.grid - w.y) * w.side + col, pixel(i)))
            });
            draw(draw_source(target, tile, options, mask, store, gates.as_mut()));
        }
    } else {
        for start in (0..count).step_by(DOCUMENT_TILE_PIXELS) {
            let tile = (start..(start + DOCUMENT_TILE_PIXELS).min(count))
                .map(|i| (ids[i] as usize, pixel(i)));
            draw(draw_source(target, tile, options, mask, store, gates.as_mut()));
        }
    }
    picked
}

/// Count occupied checkpoint pixels, or seed the sparse paint replay planes.
/// # Safety
/// Source contains length initialized pixels and fits i32 indices. If ids
/// is null, the output pointers are unused. Otherwise each output has room
/// for every occupied pixel and all writable buffers are disjoint.
#[no_mangle]
pub unsafe extern "C" fn arachne_seed_drawing_plane_v1(
    source: *const [f32; 4], length: usize, ids: *mut i32, alpha: *mut f32, rgb: *mut [f32; 3],
) -> usize {
    let source = unsafe { from_raw_parts(source, length) };
    if ids.is_null() {
        return source.iter().filter(|pixel| pixel[3] != 0.0).count();
    }
    let mut count = 0;
    for (index, &[r, g, b, a]) in source.iter().enumerate() {
        if a != 0.0 {
            unsafe {
                ids.add(count).write(index as i32);
                alpha.add(count).write(a);
                rgb.add(count).write([r, g, b]);
            }
            count += 1;
        }
    }
    count
}
