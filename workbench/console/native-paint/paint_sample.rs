//! Sampling and inverse UV transforms of sparse, premultiplied paint.

use crate::pixel_index::lower_bound;
use std::mem::MaybeUninit;
use std::slice::{from_raw_parts, from_raw_parts_mut};

#[repr(C)]
pub struct PaintFrame {
    width: usize,
    height: usize,
    raster_width: usize,
    raster_height: usize,
    left: usize,
    bottom: usize,
}

#[repr(C)]
pub struct PaintPlane {
    alpha: *const f32,
    pixels: *const f32,
    components: usize,
    out_alpha: *mut f32,
    out_pixels: *mut f32,
}

struct PlaneBuffers<'a> {
    alpha: &'a [f32],
    pixels: &'a [f32],
    components: usize,
    out_alpha: &'a mut [MaybeUninit<f32>],
    out_pixels: &'a mut [MaybeUninit<f32>],
}

impl PlaneBuffers<'_> {
    fn sample(&mut self, destination: usize, taps: &[(usize, f32)]) {
        let alpha = taps.iter().fold(0.0, |sum, &(row, weight)| sum + self.alpha[row] * weight);
        let start = destination * self.components;
        for (channel, output) in self.out_pixels[start..start + self.components].iter_mut().enumerate() {
            output.write(taps.iter().fold(0.0, |sum, &(row, weight)| {
                sum + self.pixels[row * self.components + channel] * weight
            }));
        }
        self.out_alpha[destination].write(alpha);
    }

    fn nearest(&mut self, destination: usize, source: usize, weight: f32) {
        let input = source * self.components;
        let output = destination * self.components;
        for (channel, part) in self.out_pixels[output..output + self.components].iter_mut().enumerate() {
            part.write(self.pixels[input + channel] * weight);
        }
        self.out_alpha[destination].write(self.alpha[source] * weight);
    }
}

unsafe fn plane_buffers(planes: &[PaintPlane], source_len: usize, capacity: usize) -> Vec<PlaneBuffers<'_>> {
    planes.iter().map(|plane| unsafe {
        PlaneBuffers {
            alpha: from_raw_parts(plane.alpha, source_len),
            pixels: from_raw_parts(plane.pixels, source_len * plane.components),
            components: plane.components,
            out_alpha: from_raw_parts_mut(plane.out_alpha.cast(), capacity),
            out_pixels: from_raw_parts_mut(plane.out_pixels.cast(), capacity * plane.components),
        }
    }).collect()
}

struct Selection<'a> {
    frame: &'a PaintFrame,
    texels: &'a [i32],
    selected: &'a [u8],
    coverage: Option<&'a [f32]>,
}

impl Selection<'_> {
    fn tap(&self, col: isize, row: isize, weight: f32, cursor: &mut usize) -> Option<(usize, f32)> {
        let (col, row) = (col as usize, row as usize);
        if col >= self.frame.width || row >= self.frame.height {
            return None;
        }
        let key = (row * self.frame.width + col) as i32;
        *cursor = lower_bound(self.texels, key, *cursor);
        if self.texels.get(*cursor) == Some(&key) && self.selected[*cursor] != 0 {
            Some((*cursor, weight * self.coverage.map_or(1.0, |values| values[*cursor])))
        } else {
            None
        }
    }

    fn bilinear(&self, u: f64, v: f64, cursors: &mut [[usize; 2]; 2]) -> ([(usize, f32); 4], usize) {
        let frame = self.frame;
        let x = u * frame.raster_width as f64 - 0.5 - frame.left as f64;
        let y = (1.0 - v) * frame.raster_height as f64 - 0.5 - frame.bottom as f64;
        let (col, row) = (x.floor() as isize, y.floor() as isize);
        let (fx, fy) = (x - col as f64, y - row as f64);
        let mut taps = [(0, 0.0); 4];
        let mut count = 0;
        // Columns are the outer loop in the original compositor. Keep that
        // accumulation order and round each contribution to f32 first.
        for (dx, wx) in [1.0 - fx, fx].into_iter().enumerate() {
            for (dy, wy) in [1.0 - fy, fy].into_iter().enumerate() {
                let weight = wx * wy;
                if weight > 1e-6 {
                    let x = col.saturating_add(dx as isize);
                    let y = row.saturating_add(dy as isize);
                    if let Some(tap) = self.tap(x, y, weight as f32, &mut cursors[dx][dy]) {
                        taps[count] = tap;
                        count += 1;
                    }
                }
            }
        }
        (taps, count)
    }

    fn nearest(&self, u: f64, v: f64, clip: &[f64; 4], cursor: &mut usize) -> Option<(usize, f32)> {
        let [left, low_v, right, high_v] = *clip;
        if !(u >= left && u < right && v >= low_v && v < high_v) {
            return None;
        }
        let frame = self.frame;
        let x = (u * frame.raster_width as f64) as isize - frame.left as isize;
        let y = (((1.0 - v) * frame.raster_height as f64) as isize)
            .min(frame.raster_height as isize - 1) - frame.bottom as isize;
        self.tap(x, y, 1.0, cursor)
    }
}

/// # Safety
/// The sorted texels, selection flags and optional coverage have source_len
/// entries. u, v and occupied have count entries. Each plane reads source_len
/// alpha values and source_len * components premultiplied values, and writes
/// count alpha values and count * components values. All mutable buffers are
/// disjoint and all borrowed buffers are aligned and retained during the call.
#[no_mangle]
pub unsafe extern "C" fn arachne_sample_paint_selection_v1(
    frame: *const PaintFrame,
    texels: *const i32,
    selected: *const u8,
    coverage: *const f32,
    source_len: usize,
    u: *const f64,
    v: *const f64,
    count: usize,
    planes: *const PaintPlane,
    plane_count: usize,
    occupied: *mut u8,
) {
    let (frame, texels, selected, coverage, u, v, planes, occupied) = unsafe {
        (
            &*frame,
            from_raw_parts(texels, source_len),
            from_raw_parts(selected, source_len),
            (!coverage.is_null()).then(|| from_raw_parts(coverage, source_len)),
            from_raw_parts(u, count),
            from_raw_parts(v, count),
            from_raw_parts(planes, plane_count),
            from_raw_parts_mut(occupied, count),
        )
    };
    let selection = Selection { frame, texels, selected, coverage };
    let mut buffers = unsafe { plane_buffers(planes, source_len, count) };
    let mut cursors = [[0; 2]; 2];
    for (index, ((&u, &v), flag)) in u.iter().zip(v).zip(occupied).enumerate() {
        let (taps, count) = selection.bilinear(u, v, &mut cursors);
        *flag = (count > 0) as u8;
        for plane in &mut buffers {
            plane.sample(index, &taps[..count]);
        }
    }
}

#[repr(C)]
pub struct PaintTransform {
    pivot: [f64; 2],
    offset: [f64; 2],
    scale: [f64; 2],
    cos: f64,
    sin: f64,
    nearest_bounds: [f64; 4],
}

impl PaintTransform {
    fn inverse(&self, frame: &PaintFrame, col: usize, row: usize) -> (f64, f64) {
        let [cx, cy] = self.pivot;
        let [dx, dy] = self.offset;
        let [sx, sy] = self.scale;
        let u = ((col + frame.left) as f64 + 0.5) / frame.raster_width as f64 - cx - dx;
        let v = 1.0 - ((row + frame.bottom) as f64 + 0.5) / frame.raster_height as f64 - cy - dy;
        ((u * self.cos + v * self.sin) / sx + cx, (-u * self.sin + v * self.cos) / sy + cy)
    }
}

/// Invert an affine UV transform and write only destination texels that sample paint.
///
/// # Safety
/// Selection and plane inputs satisfy the contracts of arachne_sample_paint_selection_v1.
/// Window is [x0, x1, y0, y1] inside the frame. Allowed is null or has one byte
/// per atlas texel. IDs and plane outputs have room for the window's entire
/// area, and only the returned number of records in each output is initialized.
#[no_mangle]
pub unsafe extern "C" fn arachne_transform_paint_selection_v1(
    frame: &PaintFrame, transform: &PaintTransform, window: &[usize; 4], linear: bool,
    texels: *const i32, selected: *const u8, coverage: *const f32, source_len: usize,
    allowed: *const u8, planes: *const PaintPlane, plane_count: usize, ids: *mut MaybeUninit<i32>,
) -> usize {
    let [x0, x1, y0, y1] = *window;
    let capacity = (x1 - x0) * (y1 - y0);
    let (selection, allowed, planes, ids) = unsafe {
        (Selection {
            frame,
            texels: from_raw_parts(texels, source_len),
            selected: from_raw_parts(selected, source_len),
            coverage: (!coverage.is_null()).then(|| from_raw_parts(coverage, source_len)),
        }, (!allowed.is_null()).then(|| from_raw_parts(allowed, frame.width * frame.height)),
           from_raw_parts(planes, plane_count), from_raw_parts_mut(ids, capacity))
    };
    let mut buffers = unsafe { plane_buffers(planes, source_len, capacity) };
    let mut cursors = [[0; 2]; 2];
    let mut used = 0;
    for row in y0..y1 {
        for col in x0..x1 {
            let id = row * frame.width + col;
            if allowed.is_some_and(|mask| mask[id] == 0) {
                continue;
            }
            let (u, v) = transform.inverse(frame, col, row);
            if linear {
                let (taps, count) = selection.bilinear(u, v, &mut cursors);
                if count == 0 {
                    continue;
                }
                for plane in &mut buffers {
                    plane.sample(used, &taps[..count]);
                }
            } else {
                let Some((source, weight)) = selection.nearest(u, v, &transform.nearest_bounds, &mut cursors[0][0])
                    else { continue };
                for plane in &mut buffers {
                    plane.nearest(used, source, weight);
                }
            }
            ids[used].write(id as i32);
            used += 1;
        }
    }
    used
}
