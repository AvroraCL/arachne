//! Sampling and inverse UV transforms of sparse, premultiplied paint.

use crate::paint_batch::{PaintChannel, SparsePaint};
use crate::paint_replay::{
    merge_sparse_transform, write_sparse_clear, write_sparse_transform, AllocatePaint, Erase,
    PaintSource, Plane, Samples,
};
use crate::pixel_index::lower_bound;
use crate::sampling::sample_transparent;
use crate::uv_selection::{SelectionShape, UvMask};
use serde::Deserialize;
use std::ffi::c_void;
use std::mem::MaybeUninit;
use std::slice::{from_raw_parts, from_raw_parts_mut};

/// Composite one prepared batch after the entire clone stroke has sampled.
///
/// # Safety
/// `affected` has source_len sorted unique IDs. Alpha and premultiplied
/// values hold source_len pixels each. Targets, opacity and color hold
/// count entries, with each target unique within the batch. Outputs may
/// not alias any other buffer. Color contains three f64 or f32 components
/// per pixel depending on wide. The destination channels are always f32.
#[no_mangle]
pub unsafe extern "C" fn arachne_apply_clone_batch_v2(
    affected: *const i32, alpha: *mut f32, premult: *mut [f32; 3], source_len: usize,
    targets: *const i32, opacity: *const f32, color: *const c_void, count: usize,
    preserve_alpha: bool, wide: bool,
) {
    let (affected, alpha, premult, targets, opacity) = unsafe {
        (from_raw_parts(affected, source_len), from_raw_parts_mut(alpha, source_len),
         from_raw_parts_mut(premult, source_len), from_raw_parts(targets, count),
         from_raw_parts(opacity, count))
    };
    macro_rules! apply {
        ($float:ty) => {{
            let colors = unsafe { from_raw_parts(color.cast::<[$float; 3]>(), count) };
            let mut cursor = 0;
            for ((&id, &opacity), &color) in targets.iter().zip(opacity).zip(colors) {
                cursor = lower_bound(affected, id, cursor);
                if affected.get(cursor) != Some(&id) {
                    continue;
                }
                let rest = 1.0 - opacity;
                let scale = if preserve_alpha { alpha[cursor] } else { 1.0 };
                for (part, src) in premult[cursor].iter_mut().zip(color) {
                    *part = ((*part * rest) as $float + src * scale as $float) as f32;
                }
                if !preserve_alpha {
                    alpha[cursor] = alpha[cursor] * rest + opacity;
                }
            }
        }};
    }
    if wide { apply!(f64) } else { apply!(f32) }
}

#[repr(C)]
pub struct PaintFrame {
    pub(crate) width: usize,
    pub(crate) height: usize,
    raster_width: usize,
    raster_height: usize,
    left: usize,
    bottom: usize,
}

impl PaintFrame {
    pub(crate) fn from_grid([side, raster, left, bottom]: [usize; 4]) -> Self {
        Self { width: side, height: side, raster_width: raster, raster_height: raster, left, bottom }
    }

    pub(crate) fn raster_window(&self) -> [usize; 4] {
        [self.raster_width, self.raster_height, self.left, self.bottom]
    }

    pub(crate) fn uv(&self, col: usize, row: usize) -> (f64, f64) {
        (((col + self.left) as f64 + 0.5) / self.raster_width as f64,
         1.0 - ((row + self.bottom) as f64 + 0.5) / self.raster_height as f64)
    }
}

pub(crate) fn clear_coverage<'a>(
    frame: &'a PaintFrame, rectangle: [f64; 4], mask: Option<&'a UvMask<'a>>, weighted: bool,
) -> impl Fn(i32) -> f32 + 'a {
    move |id| {
        let (x, y) = (id as usize % frame.width, id as usize / frame.width);
        if let Some(mask) = mask {
            let value = mask.at(x, y);
            if weighted {
                return (f64::from(value) / 255.0) as f32;
            }
            return u8::from(value != 0) as f32;
        }
        let [left, low, right, high] = rectangle;
        let (u, v) = frame.uv(x, y);
        u8::from(u >= left && u < right && v >= low && v < high) as f32
    }
}

/// Apply a clear command directly to borrowed sparse paint planes.
/// # Safety
/// Source describes sorted in-frame IDs and initialized channels. Mask is
/// null or packed to mask_window. Allocated outputs must be disjoint from input.
#[no_mangle]
pub unsafe extern "C" fn arachne_clear_paint_selection_v1(
    frame: &PaintFrame, rectangle: &[f64; 4], source: &PaintSource, plane_count: usize,
    mask: *const u8, mask_window: &[usize; 4], weighted: bool, allocate: AllocatePaint,
) {
    let source = unsafe { Samples::read(source, plane_count) };
    let mask = unsafe { UvMask::from_raw(mask, mask_window) };
    let coverage = clear_coverage(frame, *rectangle, mask.as_ref(), weighted);
    unsafe { write_sparse_clear(&source, coverage, allocate); }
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
        let alpha = blend_taps(self.alpha, 1, 0, taps);
        let start = destination * self.components;
        for (channel, output) in self.out_pixels[start..start + self.components].iter_mut().enumerate() {
            output.write(blend_taps(self.pixels, self.components, channel, taps));
        }
        self.out_alpha[destination].write(alpha);
    }


}

fn blend_taps(values: &[f32], stride: usize, channel: usize, taps: &[(usize, f32)]) -> f32 {
    taps.iter().fold(0.0, |sum, &(row, weight)| sum + values[row * stride + channel] * weight)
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

enum Membership<'a> {
    Mask(&'a [u8]),
    PositiveAlpha(&'a [f32]),
}

impl Membership<'_> {
    fn includes(&self, index: usize) -> bool {
        match self {
            Self::Mask(flags) => flags[index] != 0,
            Self::PositiveAlpha(alpha) => alpha[index] > 0.0,
        }
    }
}

struct Selection<'a> {
    frame: &'a PaintFrame,
    texels: &'a [i32],
    selected: Membership<'a>,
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
        if self.texels.get(*cursor) == Some(&key) && self.selected.includes(*cursor) {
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
    let selection = Selection { frame, texels, selected: Membership::Mask(selected), coverage };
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
pub struct CloneSamples {
    pub(crate) texels: *mut MaybeUninit<i32>,
    pub(crate) alpha: *mut MaybeUninit<f32>,
    pub(crate) color: *mut c_void,
}

/// # Safety
/// Source targets, weights and destination buffers have count entries;
/// output color elements contain three values of T.
pub(crate) unsafe fn stage_samples<T>(
    frame: &PaintFrame,
    targets: *const i32,
    coverage: *const f32,
    count: usize,
    output: &CloneSamples,
    mut sample: impl FnMut(f64, f64, f32) -> Option<(f32, [T; 3])>,
) -> usize {
    let (targets, coverage, out_texels, out_alpha, out_color) = unsafe {
        (from_raw_parts(targets, count), from_raw_parts(coverage, count),
         from_raw_parts_mut(output.texels, count), from_raw_parts_mut(output.alpha, count),
         from_raw_parts_mut(output.color.cast::<MaybeUninit<[T; 3]>>(), count))
    };
    let mut used = 0;
    for (&id, &weight) in targets.iter().zip(coverage) {
        let i = id as usize;
        let (u, v) = frame.uv(i % frame.width, i / frame.width);
        if let Some((alpha, color)) = sample(u, v, weight) {
            out_texels[used].write(id);
            out_alpha[used].write(alpha);
            out_color[used].write(color);
            used += 1;
        }
    }
    used
}

fn weight_clone([r, g, b, alpha]: [f32; 4], weight: f32) -> Option<(f32, [f32; 3])> {
    (alpha > 0.0).then(|| (alpha * weight, [r * weight, g * weight, b * weight]))
}

/// Stage the entire clone stroke against a single unchanged source.
///
/// # Safety
/// Targets and coverage contain count initialized entries and each target
/// addresses a texel in the frame. The three output arrays have count
/// writable slots, disjoint from the sources. A non-null frozen buffer holds
/// width * height packed float RGBA pixels in frame row order. Otherwise
/// source_len sorted texels, alpha and premultiplied RGB are borrowed.
#[no_mangle]
pub unsafe extern "C" fn arachne_stage_clone_v1(
    frame: &PaintFrame,
    offset: &[f64; 2],
    targets: *const i32,
    coverage: *const f32,
    count: usize,
    frozen: *const [f32; 4],
    texels: *const i32,
    alpha: *const f32,
    color: *const [f32; 3],
    source_len: usize,
    output: &CloneSamples,
) -> usize {
    let frozen = (!frozen.is_null()).then(|| {
        let pixels = unsafe { from_raw_parts(frozen, frame.width * frame.height) };
        (move |row: usize, col: usize| pixels[row * frame.width + col], [frame.width, frame.height])
    });
    unsafe {stage_transformed_clone(frame,offset,None,targets,coverage,count,frozen,texels,alpha,color,source_len,output)}
}

/// Destination to source, also used to bound the dependency of a cropped
/// current-layer clone on its earlier strokes.
pub(crate) fn clone_coordinates(
    offset: [f64; 2],
    transform: Option<[f64; 4]>,
) -> impl Fn(f64, f64) -> (f64, f64) {
    let [sx, sy, scale, degrees] = transform.unwrap_or([0., 0., 1., 0.]);
    let (sin, cos) = degrees.to_radians().sin_cos();
    move |u, v| {
        let (u, v) = (u + offset[0], v + offset[1]);
        if transform.is_none() { return (u, v); }
        let (x, y) = ((u - sx) / scale, (v - sy) / scale);
        (sx + cos * x + sin * y, sy - sin * x + cos * y)
    }
}

pub(crate) unsafe fn stage_transformed_clone(
    frame: &PaintFrame,
    offset: &[f64; 2],
    transform: Option<[f64; 4]>,
    targets: *const i32,
    coverage: *const f32,
    count: usize,
    frozen: Option<(impl Fn(usize, usize) -> [f32; 4], [usize; 2])>,
    texels: *const i32,
    alpha: *const f32,
    color: *const [f32; 3],
    source_len: usize,
    output: &CloneSamples,
) -> usize {
    let source = clone_coordinates(*offset, transform);
    // A frozen source describes the full editing grid, not the destination
    // tile. Resolve its own pixel centers *after* applying the clone transform.
    if let Some((read, [w, h])) = frozen {
        return unsafe { stage_samples(frame, targets, coverage, count, output, |u, v, weight| {
            let (u, v) = source(u,v);
            let rgba = sample_transparent(u * w as f64 - 0.5, (1.0 - v) * h as f64 - 0.5, w, h, &read);
            weight_clone(rgba, weight)
        }) };
    }
    let (texels, alpha, color) = unsafe {
        (from_raw_parts(texels, source_len), from_raw_parts(alpha, source_len), from_raw_parts(color, source_len))
    };
    let selection = Selection { frame, texels, selected: Membership::PositiveAlpha(alpha), coverage: None };
    let mut cursors = [[0; 2]; 2];
    unsafe { stage_samples(frame, targets, coverage, count, output, |u, v, coverage| {
        let (u,v)=source(u,v);
        let (taps, count) = selection.bilinear(u, v, &mut cursors);
        let mut rgba = [0.0; 4];
        for &(i, weight) in &taps[..count] {
            for (part, value) in rgba[..3].iter_mut().zip(color[i]) {
                *part += value * weight;
            }
            rgba[3] += alpha[i] * weight;
        }
        weight_clone(rgba, coverage)
    }) }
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
    pub(crate) fn new(
        pivot: [f64; 2], offset: [f64; 2], scale: [f64; 2], angle: f64,
        nearest_bounds: [f64; 4],
    ) -> Self {
        let angle = angle.to_radians();
        Self { pivot, offset, scale, cos: angle.cos(), sin: angle.sin(), nearest_bounds }
    }

    fn inverse(&self, frame: &PaintFrame, col: usize, row: usize) -> (f64, f64) {
        let [cx, cy] = self.pivot;
        let [dx, dy] = self.offset;
        let [sx, sy] = self.scale;
        let (u, v) = frame.uv(col, row);
        let (u, v) = (u - cx - dx, v - cy - dy);
        ((u * self.cos + v * self.sin) / sx + cx, (-u * self.sin + v * self.cos) / sy + cy)
    }

    fn window(&self, frame: &PaintFrame, extent: [usize; 4], linear: bool) -> [usize; 4] {
        let [col_min, col_max, row_min, row_max] = extent;
        let (left, high_v) = frame.uv(col_min, row_min);
        let (right, low_v) = frame.uv(col_max, row_max);
        let (rx, ry) = (frame.raster_width as f64, frame.raster_height as f64);
        let pad = if linear { 1.0 } else { 0.5 };
        let mut minimum = [f64::INFINITY; 2];
        let mut maximum = [f64::NEG_INFINITY; 2];
        let ([cx, cy], [dx, dy], [sx, sy]) = (self.pivot, self.offset, self.scale);
        for u in [left - pad / rx, right + pad / rx] {
            for v in [low_v - pad / ry, high_v + pad / ry] {
                let corner = [(u - cx) * sx * self.cos - (v - cy) * sy * self.sin + cx + dx,
                              (u - cx) * sx * self.sin + (v - cy) * sy * self.cos + cy + dy];
                for (axis, value) in corner.into_iter().enumerate() {
                    minimum[axis] = minimum[axis].min(value);
                    maximum[axis] = maximum[axis].max(value);
                }
            }
        }
        let col = |x: f64| (x as isize - frame.left as isize).clamp(0, frame.width as isize) as usize;
        let row = |y: f64| (y as isize - frame.bottom as isize).clamp(0, frame.height as isize) as usize;
        [col((minimum[0] * rx).floor()), col((maximum[0] * rx).ceil()),
         row(((1.0 - maximum[1]) * ry).floor()), row(((1.0 - minimum[1]) * ry).ceil())]
    }

    fn prepare(
        &self, frame: &PaintFrame, ids: &[i32], alpha: &[&[f32]], mask: Option<&UvMask<'_>>,
        linear: bool, mut write: impl FnMut(usize, u8, bool),
    ) -> Option<[usize; 4]> {
        let [left, low_v, right, high_v] = self.nearest_bounds;
        let [mut min_col, mut max_col, mut min_row, mut max_row] = [usize::MAX, 0, usize::MAX, 0];
        for (index, &id) in ids.iter().enumerate() {
            let (col, row) = (id as usize % frame.width, id as usize / frame.width);
            let value = if let Some(mask) = mask {
                mask.at(col, row)
            } else {
                let (u, v) = frame.uv(col, row);
                u8::from(u >= left && u < right && v >= low_v && v < high_v)
            };
            let has_paint = value != 0 && alpha.iter().any(|plane| plane[index] > 0.0);
            write(index, value, has_paint);
            if has_paint {
                min_col = min_col.min(col);
                max_col = max_col.max(col);
                min_row = min_row.min(row);
                max_row = max_row.max(row);
            }
        }
        (min_col != usize::MAX).then(|| self.window(frame, [min_col, max_col, min_row, max_row], linear))
    }

    fn visit_tile(
        &self, selection: &Selection<'_>, allowed: Option<&[u8]>, [x0,x1,y0,y1]: [usize; 4],
        linear: bool, mut write: impl FnMut(i32, Taps<'_>),
    ) {
        let frame = selection.frame;
        let mut cursors = [[0; 2]; 2];
        for row in y0..y1 {
            for col in x0..x1 {
                let id = row * frame.width + col;
                if allowed.is_some_and(|mask| mask[id] == 0) { continue; }
                let (u, v) = self.inverse(frame, col, row);
                if linear {
                    let (taps, count) = selection.bilinear(u, v, &mut cursors);
                    if count != 0 { write(id as i32, Taps::Linear(&taps[..count])); }
                } else if let Some((source, weight)) =
                    selection.nearest(u, v, &self.nearest_bounds, &mut cursors[0][0])
                {
                    write(id as i32, Taps::Nearest(source, weight));
                }
            }
        }
    }

    fn move_whole_color_layer(
        &self, source: &Samples<'_>, frame: &PaintFrame, linear: bool,
    ) -> Option<SparsePaint> {
        let plane = &source.planes[0];
        let bounds = self.prepare(frame, source.ids, &[plane.alpha], None, linear, |_, _, _| {})?;
        let selection = Selection {
            frame, texels: source.ids, selected: Membership::PositiveAlpha(plane.alpha), coverage: None,
        };
        let [left, right, top, bottom] = bounds;
        let height = bottom.saturating_sub(top);
        let area = right.saturating_sub(left) * height;
        let sample_rows = |first, last, capacity| {
            let mut ids = Vec::with_capacity(capacity);
            let mut colors = PaintChannel::with_capacity(capacity, plane.components);
            self.visit_tile(&selection, None, [left, right, first, last], linear, |id, taps| {
                let alpha = taps.component(plane.alpha, 1, 0);
                if alpha > 0.0 {
                    ids.push(id);
                    colors.alpha.push(alpha);
                    for component in 0..plane.components {
                        colors.values.push(taps.component(plane.pixels, plane.components, component));
                    }
                }
            });
            (ids, colors)
        };
        // Each row band reads the same immutable source. Joining in scan order
        // preserves sorted IDs and the sampler's exact per-pixel rounding.
        let bands = (area / (128 * 1024)).min(height).min(8);
        let workers = if bands > 1 {
            std::thread::available_parallelism().map_or(1, |n| n.get().min(bands))
        } else {
            1
        };
        let capacity = source.ids.len().min(area);
        let (ids, moved) = if workers == 1 {
            sample_rows(top, bottom, capacity)
        } else {
            std::thread::scope(|scope| {
                let rows = height.div_ceil(workers);
                let sample = &sample_rows;
                let jobs: Vec<_> = (top..bottom).step_by(rows).map(|first| {
                    let last = (first + rows).min(bottom);
                    scope.spawn(move || sample(first, last, capacity.div_ceil(workers)))
                }).collect();
                let mut ids = Vec::with_capacity(capacity);
                let mut colors = PaintChannel::with_capacity(capacity, plane.components);
                for job in jobs {
                    let (part, band) = job.join().expect("pixel translation worker panicked");
                    ids.extend(part);
                    colors.alpha.extend(band.alpha);
                    colors.values.extend(band.values);
                }
                (ids, colors)
            })
        };
        let mut paint = SparsePaint { ids, ..SparsePaint::default() };
        paint.channels[0] = Some(moved);
        Some(paint)
    }
}

enum Taps<'a> {
    Linear(&'a [(usize, f32)]),
    Nearest(usize, f32),
}

impl Taps<'_> {
    fn component(&self, values: &[f32], stride: usize, channel: usize) -> f32 {
        match self {
            Self::Linear(taps) => blend_taps(values, stride, channel, taps),
            Self::Nearest(row, weight) => values[row * stride + channel] * weight,
        }
    }
}

#[derive(Deserialize)]
pub(crate) struct AuthoredTransform {
    pub(crate) rect: [f64; 4],
    pivot: Option<[f64; 2]>,
    pub(crate) offset: [f64; 2],
    pub(crate) scale: [f64; 2],
    pub(crate) angle: f64,
    #[serde(default)]
    copy: bool,
    interpolation: Option<Interpolation>,
    #[serde(flatten)]
    pub(crate) selection: SelectionShape,
}

#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
enum Interpolation {
    Nearest,
    Linear,
}

impl AuthoredTransform {
    pub(crate) fn is_whole_layer(&self) -> bool {
        self.rect == [0.0, 0.0, 1.0, 1.0]
            && !self.copy
            && self.selection == Default::default()
    }

    pub(crate) fn whole_translation(&self) -> bool {
        self.is_whole_layer() && self.scale == [1.0; 2] && self.angle == 0.0
    }

    pub(crate) fn apply(
        &self,
        paint: &mut SparsePaint,
        frame: &PaintFrame,
        allowed: Option<&[u8]>,
        selection: &crate::uv_selection::Selection,
    ) -> Result<(), &'static str> {
        if self.scale.iter().any(|axis| !(0.05..=8.0).contains(&axis.abs())) {
            return Err("选区变换缩放无效");
        }
        let [left, low_v, right, high_v] = self.rect;
        let pivot = self.pivot.unwrap_or([(left + right) / 2.0, (low_v + high_v) / 2.0]);
        let bounds = if selection.weighted() { [0.0, 0.0, 1.0, 1.0] } else { self.rect };
        let transform = PaintTransform::new(pivot, self.offset, self.scale, self.angle, bounds);
        let present: Vec<_> = paint.channels.iter().enumerate()
            .filter_map(|(index, channel)| channel.is_some().then_some(index)).collect();
        let source = Samples::borrow(paint, &present);
        let linear = matches!(self.interpolation, Some(Interpolation::Linear));
        if present.as_slice() == [0] && allowed.is_none() && self.whole_translation()
            && !selection.weighted() && selection.mask().is_none()
            && frame.left + frame.width <= frame.raster_width
            && frame.bottom + frame.height <= frame.raster_height
        {
            if let Some(moved) = transform.move_whole_color_layer(&source, frame, linear) {
                *paint = moved;
            }
            return Ok(());
        }
        if let Some(placed) = transform_sparse_paint(
            &source, frame, allowed, &transform, selection.mask().as_ref(),
            selection.weighted(), linear,
        ) {
            *paint = merge_sparse_transform(&source, &placed.samples(&source), placed.erase(self.copy), &present);
        }
        Ok(())
    }
}

/// Signed virtual raster frame allowing pixel layers to retain off-canvas ink
/// across moves, scales, rotations, and subsequent strokes without clipping.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct VirtualFrame {
    pub(crate) width: usize,
    pub(crate) height: usize,
    pub(crate) raster_width: usize,
    pub(crate) raster_height: usize,
    pub(crate) left: isize,
    pub(crate) bottom: isize,
}

impl VirtualFrame {
    pub(crate) fn from_grid([side, raster, left, bottom]: [usize; 4]) -> Self {
        Self {
            width: side,
            height: side,
            raster_width: raster,
            raster_height: raster,
            left: left as isize,
            bottom: bottom as isize,
        }
    }

    pub(crate) fn uv(&self, col: usize, row: usize) -> (f64, f64) {
        (
            ((col as isize + self.left) as f64 + 0.5) / self.raster_width as f64,
            1.0 - ((row as isize + self.bottom) as f64 + 0.5) / self.raster_height as f64,
        )
    }

    pub(crate) fn atlas_len(&self) -> usize {
        self.width * self.height
    }

    pub(crate) fn contains(&self, other: Self) -> bool {
        other.left >= self.left
            && other.bottom >= self.bottom
            && other.left + other.width as isize <= self.left + self.width as isize
            && other.bottom + other.height as isize <= self.bottom + self.height as isize
    }

    pub(crate) fn union(&self, other: Self) -> Option<Self> {
        let left = self.left.min(other.left);
        let bottom = self.bottom.min(other.bottom);
        let right = (self.left + self.width as isize).max(other.left + other.width as isize);
        let top = (self.bottom + self.height as isize).max(other.bottom + other.height as isize);
        let width = (right - left) as usize;
        let height = (top - bottom) as usize;
        let area = width.checked_mul(height)?;
        if area > (i32::MAX as usize / 2) {
            return None;
        }
        Some(Self {
            width,
            height,
            raster_width: self.raster_width,
            raster_height: self.raster_height,
            left,
            bottom,
        })
    }

    /// Remap sorted pixel IDs from `self` into a strictly containing frame `next`.
    pub(crate) fn remap_paint(&self, paint: &mut SparsePaint, next: Self) {
        if *self == next || paint.ids.is_empty() {
            return;
        }
        let dx = self.left - next.left;
        let dy = self.bottom - next.bottom;
        let sw = self.width as isize;
        let nw = next.width as isize;
        for id in &mut paint.ids {
            let v = *id as isize;
            let col = v % sw + dx;
            let row = v / sw + dy;
            *id = (row * nw + col) as i32;
        }
    }

    /// Remap pixel IDs generated on `src` into `self` (`self.contains(src)`).
    pub(crate) fn remap_ids(&self, ids: &mut [i32], src: Self) {
        if *self == src || ids.is_empty() {
            return;
        }
        let dx = src.left - self.left;
        let dy = src.bottom - self.bottom;
        let sw = src.width as isize;
        let nw = self.width as isize;
        for id in ids {
            let v = *id as isize;
            let col = v % sw + dx;
            let row = v / sw + dy;
            *id = (row * nw + col) as i32;
        }
    }

    /// Filter a sparse paint down to `target`, discarding pixels outside `target`.
    pub(crate) fn clip_paint(&self, paint: &mut SparsePaint, target: Self) {
        if *self == target || paint.ids.is_empty() {
            return;
        }
        let sw = self.width as isize;
        let tw = target.width as isize;
        let th = target.height as isize;
        let dx = self.left - target.left;
        let dy = self.bottom - target.bottom;
        let mut keep = Vec::with_capacity(paint.ids.len());
        let mut next_ids = Vec::with_capacity(paint.ids.len());
        for (i, &id) in paint.ids.iter().enumerate() {
            let v = id as isize;
            let col = v % sw + dx;
            let row = v / sw + dy;
            if (0..tw).contains(&col) && (0..th).contains(&row) {
                keep.push(i);
                next_ids.push((row * tw + col) as i32);
            }
        }
        paint.ids = next_ids;
        for (slot, channel) in paint.channels.iter_mut().enumerate() {
            let Some(channel) = channel else { continue; };
            let comps = crate::paint_batch::COMPONENTS[slot];
            let mut next_alpha = Vec::with_capacity(keep.len());
            let mut next_values = Vec::with_capacity(keep.len() * comps);
            for &i in &keep {
                next_alpha.push(channel.alpha[i]);
                next_values.extend_from_slice(&channel.values[i * comps..(i + 1) * comps]);
            }
            channel.alpha = next_alpha;
            channel.values = next_values;
        }
    }
}

/// Composable 2D UV affine transform for non-destructive whole-layer moves,
/// scales, and rotations.
#[derive(Clone, Copy, Debug)]
pub(crate) struct AffineUv {
    /// Forward matrix `[a, b, c, d, tx, ty]`:
    /// `u' = a*u + b*v + tx`, `v' = c*u + d*v + ty`.
    matrix: [f64; 6],
    pub(crate) linear: bool,
}

impl AffineUv {
    pub(crate) fn from_authored(uv: &AuthoredTransform) -> Result<Self, &'static str> {
        if uv.scale.iter().any(|axis| !(0.05..=8.0).contains(&axis.abs())) {
            return Err("选区变换缩放无效");
        }
        let [left, low_v, right, high_v] = uv.rect;
        let [cx, cy] = uv.pivot.unwrap_or([(left + right) / 2.0, (low_v + high_v) / 2.0]);
        let [dx, dy] = uv.offset;
        let [sx, sy] = uv.scale;
        let rad = uv.angle.to_radians();
        let (cos, sin) = (rad.cos(), rad.sin());
        let a = sx * cos;
        let b = -sy * sin;
        let c = sx * sin;
        let d = sy * cos;
        let tx = cx + dx - a * cx - b * cy;
        let ty = cy + dy - c * cx - d * cy;
        Ok(Self {
            matrix: [a, b, c, d, tx, ty],
            linear: matches!(uv.interpolation, Some(Interpolation::Linear)),
        })
    }

    pub(crate) fn compose(&self, next: &Self) -> Self {
        let [a1, b1, c1, d1, tx1, ty1] = self.matrix;
        let [a2, b2, c2, d2, tx2, ty2] = next.matrix;
        Self {
            matrix: [
                a2 * a1 + b2 * c1,
                a2 * b1 + b2 * d1,
                c2 * a1 + d2 * c1,
                c2 * b1 + d2 * d1,
                a2 * tx1 + b2 * ty1 + tx2,
                c2 * tx1 + d2 * ty1 + ty2,
            ],
            linear: self.linear || next.linear,
        }
    }

    pub(crate) fn is_identity(&self) -> bool {
        let [a, b, c, d, tx, ty] = self.matrix;
        (a - 1.0).abs() < 1e-12
            && b.abs() < 1e-12
            && c.abs() < 1e-12
            && (d - 1.0).abs() < 1e-12
            && tx.abs() < 1e-12
            && ty.abs() < 1e-12
    }

    pub(crate) fn is_translation_only(&self) -> bool {
        let [a, b, c, d, _, _] = self.matrix;
        (a - 1.0).abs() < 1e-12
            && b.abs() < 1e-12
            && c.abs() < 1e-12
            && (d - 1.0).abs() < 1e-12
    }

    pub(crate) fn translation(&self) -> [f64; 2] {
        [self.matrix[4], self.matrix[5]]
    }

    fn transform_point(&self, u: f64, v: f64) -> (f64, f64) {
        let [a, b, c, d, tx, ty] = self.matrix;
        (a * u + b * v + tx, c * u + d * v + ty)
    }

    fn inverse(&self) -> Option<[f64; 6]> {
        let [a, b, c, d, tx, ty] = self.matrix;
        let det = a * d - b * c;
        if !det.is_finite() || det.abs() < 1e-15 {
            return None;
        }
        let ia = d / det;
        let ib = -b / det;
        let ic = -c / det;
        let id = a / det;
        let itx = -(ia * tx + ib * ty);
        let ity = -(ic * tx + id * ty);
        Some([ia, ib, ic, id, itx, ity])
    }

    /// Destination UV to authored UV in the column-major convention used
    /// by the shared sampling footprint planner. Keep the replay's inverse.
    pub(crate) fn source_space(&self) -> Option<[f64; 6]> {
        let [a, b, c, d, tx, ty] = self.inverse()?;
        let space = [a, c, b, d, tx, ty];
        space.iter().all(|n| n.is_finite()).then_some(space)
    }

    pub(crate) fn apply_virtual(
        &self,
        paint: &mut SparsePaint,
        src_frame: VirtualFrame,
        clip_frame: Option<VirtualFrame>,
        allowed: Option<&[u8]>,
    ) -> Result<VirtualFrame, &'static str> {
        let present: Vec<_> = paint
            .channels
            .iter()
            .enumerate()
            .filter_map(|(index, channel)| channel.is_some().then_some(index))
            .collect();
        if paint.ids.is_empty() || present.is_empty() {
            return Ok(clip_frame.unwrap_or(src_frame));
        }
        if self.is_identity() && allowed.is_none() {
            if let Some(target) = clip_frame {
                src_frame.clip_paint(paint, target);
                return Ok(target);
            }
            return Ok(src_frame);
        }
        let inv = self.inverse().ok_or("选区变换缩放无效")?;
        let source = Samples::borrow(paint, &present);
        let [mut min_col, mut max_col, mut min_row, mut max_row] = [usize::MAX, 0, usize::MAX, 0];
        for (index, &id) in source.ids.iter().enumerate() {
            if source.planes.iter().any(|plane| plane.alpha[index] > 0.0) {
                let col = id as usize % src_frame.width;
                let row = id as usize / src_frame.width;
                min_col = min_col.min(col);
                max_col = max_col.max(col);
                min_row = min_row.min(row);
                max_row = max_row.max(row);
            }
        }
        if min_col == usize::MAX {
            *paint = SparsePaint::default();
            return Ok(clip_frame.unwrap_or(src_frame));
        }
        let (left_u, high_v) = src_frame.uv(min_col, min_row);
        let (right_u, low_v) = src_frame.uv(max_col, max_row);
        let (rx, ry) = (src_frame.raster_width as f64, src_frame.raster_height as f64);
        let pad = if self.linear { 1.0 } else { 0.5 };
        let mut minimum = [f64::INFINITY; 2];
        let mut maximum = [f64::NEG_INFINITY; 2];
        for u in [left_u - pad / rx, right_u + pad / rx] {
            for v in [low_v - pad / ry, high_v + pad / ry] {
                let (tu, tv) = self.transform_point(u, v);
                minimum[0] = minimum[0].min(tu);
                maximum[0] = maximum[0].max(tu);
                minimum[1] = minimum[1].min(tv);
                maximum[1] = maximum[1].max(tv);
            }
        }
        let dest_rx0 = (minimum[0] * rx).floor() as isize;
        let dest_rx1 = (maximum[0] * rx).ceil() as isize;
        let dest_ry0 = ((1.0 - maximum[1]) * ry).floor() as isize;
        let dest_ry1 = ((1.0 - minimum[1]) * ry).ceil() as isize;

        let (out_frame, x0, x1, y0, y1) = if let Some(target) = clip_frame {
            let x0 = (dest_rx0 - target.left).clamp(0, target.width as isize) as usize;
            let x1 = (dest_rx1 - target.left).clamp(0, target.width as isize) as usize;
            let y0 = (dest_ry0 - target.bottom).clamp(0, target.height as isize) as usize;
            let y1 = (dest_ry1 - target.bottom).clamp(0, target.height as isize) as usize;
            (target, x0, x1, y0, y1)
        } else {
            let limit_x = (src_frame.raster_width as isize) * 8;
            let limit_y = (src_frame.raster_height as isize) * 8;
            let rx0 = dest_rx0.clamp(-limit_x, limit_x);
            let rx1 = dest_rx1.clamp(-limit_x, limit_x);
            let ry0 = dest_ry0.clamp(-limit_y, limit_y);
            let ry1 = dest_ry1.clamp(-limit_y, limit_y);
            if rx0 >= rx1 || ry0 >= ry1 {
                *paint = SparsePaint::default();
                return Ok(src_frame);
            }
            let width = (rx1 - rx0) as usize;
            let height = (ry1 - ry0) as usize;
            if width.checked_mul(height).is_none_or(|a| a > (i32::MAX as usize / 2)) {
                return Err("选区变换超出画布范围");
            }
            let tight = VirtualFrame {
                width,
                height,
                raster_width: src_frame.raster_width,
                raster_height: src_frame.raster_height,
                left: rx0,
                bottom: ry0,
            };
            (tight, 0, width, 0, height)
        };

        if x0 >= x1 || y0 >= y1 {
            *paint = SparsePaint::default();
            return Ok(out_frame);
        }

        let height = y1 - y0;
        let width = x1 - x0;
        let area = width * height;
        let linear = self.linear;
        let texels = source.ids;
        let planes = &source.planes;

        let sample_rows = |first: usize, last: usize, capacity: usize| {
            let mut ids = Vec::with_capacity(capacity);
            let mut out_channels: Vec<_> = planes
                .iter()
                .map(|p| PaintChannel::with_capacity(capacity, p.components))
                .collect();
            let mut cursors = [[0usize; 2]; 2];
            let [ia, ib, ic, id_m, itx, ity] = inv;
            let tap_at = |col: isize, row: isize, weight: f32, cursor: &mut usize| -> Option<(usize, f32)> {
                if col < 0 || row < 0 {
                    return None;
                }
                let (col, row) = (col as usize, row as usize);
                if col >= src_frame.width || row >= src_frame.height {
                    return None;
                }
                let key = (row * src_frame.width + col) as i32;
                *cursor = lower_bound(texels, key, *cursor);
                if texels.get(*cursor) == Some(&key)
                    && planes.iter().any(|p| p.alpha[*cursor] > 0.0)
                {
                    Some((*cursor, weight))
                } else {
                    None
                }
            };
            for row in first..last {
                for col in x0..x1 {
                    let out_id = row * out_frame.width + col;
                    if allowed.is_some_and(|mask| mask[out_id] == 0) {
                        continue;
                    }
                    let (u, v) = out_frame.uv(col, row);
                    let su = ia * u + ib * v + itx;
                    let sv = ic * u + id_m * v + ity;
                    if linear {
                        let sx = su * rx - 0.5 - src_frame.left as f64;
                        let sy = (1.0 - sv) * ry - 0.5 - src_frame.bottom as f64;
                        let (scol, srow) = (sx.floor() as isize, sy.floor() as isize);
                        let (fx, fy) = (sx - scol as f64, sy - srow as f64);
                        let mut taps = [(0usize, 0.0f32); 4];
                        let mut count = 0;
                        for (dx, wx) in [1.0 - fx, fx].into_iter().enumerate() {
                            for (dy, wy) in [1.0 - fy, fy].into_iter().enumerate() {
                                let weight = wx * wy;
                                if weight > 1e-6 {
                                    if let Some(tap) = tap_at(
                                        scol.saturating_add(dx as isize),
                                        srow.saturating_add(dy as isize),
                                        weight as f32,
                                        &mut cursors[dx][dy],
                                    ) {
                                        taps[count] = tap;
                                        count += 1;
                                    }
                                }
                            }
                        }
                        if count != 0 {
                            let taps = &taps[..count];
                            let any_alpha = planes.iter().any(|p| blend_taps(p.alpha, 1, 0, taps) > 0.0);
                            if any_alpha {
                                ids.push(out_id as i32);
                                for (src_plane, dst_plane) in planes.iter().zip(&mut out_channels) {
                                    dst_plane.alpha.push(blend_taps(src_plane.alpha, 1, 0, taps));
                                    for c in 0..src_plane.components {
                                        dst_plane.values.push(blend_taps(src_plane.pixels, src_plane.components, c, taps));
                                    }
                                }
                            }
                        }
                    } else {
                        let scol = (su * rx).floor() as isize - src_frame.left;
                        let srow = ((1.0 - sv) * ry).floor() as isize - src_frame.bottom;
                        if let Some((src_idx, _)) = tap_at(scol, srow, 1.0, &mut cursors[0][0]) {
                            ids.push(out_id as i32);
                            for (src_plane, dst_plane) in planes.iter().zip(&mut out_channels) {
                                dst_plane.alpha.push(src_plane.alpha[src_idx]);
                                let start = src_idx * src_plane.components;
                                dst_plane.values.extend_from_slice(&src_plane.pixels[start..start + src_plane.components]);
                            }
                        }
                    }
                }
            }
            (ids, out_channels)
        };

        let bands = (area / (128 * 1024)).min(height).min(8);
        let workers = if bands > 1 {
            std::thread::available_parallelism().map_or(1, |n| n.get().min(bands))
        } else {
            1
        };
        let capacity = source.ids.len().min(area);
        let (ids, out_channels) = if workers == 1 {
            sample_rows(y0, y1, capacity)
        } else {
            std::thread::scope(|scope| {
                let rows = height.div_ceil(workers);
                let sample = &sample_rows;
                let jobs: Vec<_> = (y0..y1)
                    .step_by(rows)
                    .map(|first| {
                        let last = (first + rows).min(y1);
                        scope.spawn(move || sample(first, last, capacity.div_ceil(workers)))
                    })
                    .collect();
                let mut ids = Vec::with_capacity(capacity);
                let mut merged: Vec<_> = planes
                    .iter()
                    .map(|p| PaintChannel::with_capacity(capacity, p.components))
                    .collect();
                for job in jobs {
                    let (part_ids, part_channels) = job.join().expect("affine paint worker panicked");
                    ids.extend(part_ids);
                    for (dst, src) in merged.iter_mut().zip(part_channels) {
                        dst.alpha.extend(src.alpha);
                        dst.values.extend(src.values);
                    }
                }
                (ids, merged)
            })
        };

        let mut next_paint = SparsePaint { ids, ..SparsePaint::default() };
        for (slot, channel) in present.into_iter().zip(out_channels) {
            next_paint.channels[slot] = Some(channel);
        }
        *paint = next_paint;
        Ok(out_frame)
    }
}

struct PaintTile {
    ids: Vec<i32>,
    channels: Vec<PaintChannel>,
}

struct TransformedPaint {
    tiles: Vec<PaintTile>,
    selected: Vec<u8>,
    coverage: Option<Vec<f32>>,
}

impl TransformedPaint {
    fn samples(&self, source: &Samples<'_>) -> Vec<Samples<'_>> {
        self.tiles.iter().map(|tile| Samples {
            ids: &tile.ids,
            planes: tile.channels.iter().zip(&source.planes).map(|(plane, original)| Plane {
                alpha: &plane.alpha, pixels: &plane.values, components: original.components,
            }).collect(),
        }).collect()
    }

    fn erase(&self, copy: bool) -> Erase<'_> {
        (!copy).then_some((self.selected.as_slice(), self.coverage.as_deref()))
    }
}

fn transform_sparse_paint(
    source: &Samples<'_>, frame: &PaintFrame, allowed: Option<&[u8]>, transform: &PaintTransform,
    mask: Option<&UvMask<'_>>, weighted: bool, linear: bool,
) -> Option<TransformedPaint> {
    if source.ids.is_empty() || source.planes.is_empty() {
        return None;
    }
    let alphas: Vec<_> = source.planes.iter().map(|plane| plane.alpha).collect();
    let mut selected = Vec::with_capacity(source.ids.len());
    let mut coverage = weighted.then(|| Vec::with_capacity(source.ids.len()));
    let [x0, x1, y0, y1] = transform.prepare(frame, source.ids, &alphas, mask, linear, |_, value, has_paint| {
        selected.push(u8::from(has_paint));
        if let Some(coverage) = &mut coverage {
            coverage.push((f64::from(value) / 255.0) as f32);
        }
    })?;
    let selection = Selection {
        frame, texels: source.ids, selected: Membership::Mask(&selected), coverage: coverage.as_deref(),
    };
    let mut tiles = Vec::new();
    if x0 < x1 {
        for y in (y0..y1).step_by(64) {
            let mut tile = PaintTile {
                ids: Vec::new(),
                channels: source.planes.iter()
                    .map(|plane| PaintChannel::with_capacity(0, plane.components)).collect(),
            };
            transform.visit_tile(&selection, allowed, [x0,x1,y,(y+64).min(y1)], linear, |id, taps| {
                tile.ids.push(id);
                for (original, target) in source.planes.iter().zip(&mut tile.channels) {
                    target.alpha.push(taps.component(original.alpha, 1, 0));
                    for part in 0..original.components {
                        target.values.push(taps.component(original.pixels, original.components, part));
                    }
                }
            });
            if !tile.ids.is_empty() {
                tile.ids.shrink_to_fit();
                for channel in &mut tile.channels {
                    channel.alpha.shrink_to_fit();
                    channel.values.shrink_to_fit();
                }
                tiles.push(tile);
            }
        }
    }
    Some(TransformedPaint { tiles, selected, coverage })
}

/// Apply a saved selection transform from borrowed sparse planes and allocate final output once.
/// # Safety
/// Source has sorted unique in-frame IDs and plane_count initialized planes.
/// Mask and allowed follow the frame layout and may be null. The allocation
/// callback must return writable output planes disjoint from the input.
#[no_mangle]
pub unsafe extern "C" fn arachne_replay_paint_transform_v1(
    frame: &PaintFrame, pose: &[f64; 11], source: &PaintSource, plane_count: usize,
    mask: *const u8, mask_window: &[usize; 4], allowed: *const u8,
    weighted: bool, linear: bool, copy: bool, allocate: AllocatePaint,
) {
    let [left, low, right, high, x, y, dx, dy, sx, sy, angle] = *pose;
    let bounds = if weighted { [0.0, 0.0, 1.0, 1.0] } else { [left, low, right, high] };
    let transform = PaintTransform::new([x, y], [dx, dy], [sx, sy], angle, bounds);
    let source = unsafe { Samples::read(source, plane_count) };
    let mask = unsafe { UvMask::from_raw(mask, mask_window) };
    let allowed = (!allowed.is_null()).then(|| unsafe { from_raw_parts(allowed, frame.width * frame.height) });
    if let Some(placed) = transform_sparse_paint(&source, frame, allowed, &transform, mask.as_ref(), weighted, linear) {
        unsafe { write_sparse_transform(&source, &placed.samples(&source), placed.erase(copy), allocate); }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn whole_layer_move_matches_sparse_merge() {
        for grid in [[80, 80, 0, 0], [80, 128, 29, 17], [641, 641, 0, 0]] {
            let frame = PaintFrame::from_grid(grid);
            let mut paint = SparsePaint::default();
            let mut channel = PaintChannel::with_capacity(0, 3);
            for row in 4..frame.height - 4 {
                for col in 1..frame.width - 27 {
                    if (row + col) % 7 == 0 {
                        continue;
                    }
                    let alpha = [0.0, 0.43, 0.75, 1.0][(row * col) % 4];
                    paint.ids.push((row * frame.width + col) as i32);
                    channel.alpha.push(alpha);
                    channel.values.extend_from_slice(&[0.8 * alpha, 0.43 * alpha, 0.28 * alpha]);
                }
            }
            paint.channels[0] = Some(channel);
            let source = Samples::borrow(&paint, &[0]);
            for offset in [[0.0, 0.0], [0.0231, -0.0184], [-0.1735, 0.2693], [2.0, 0.0]] {
                let transform = PaintTransform::new([0.305, 0.748], offset, [1.0; 2], 0.0, [0.0, 0.0, 1.0, 1.0]);
                for linear in [false, true] {
                    let placed = transform_sparse_paint(&source, &frame, None, &transform, None, false, linear).unwrap();
                    let expected = merge_sparse_transform(&source, &placed.samples(&source), placed.erase(false), &[0]);
                    let actual = transform.move_whole_color_layer(&source, &frame, linear).unwrap();
                    assert_eq!(actual.ids, expected.ids);
                    let (actual, expected) = (actual.channels[0].as_ref().unwrap(), expected.channels[0].as_ref().unwrap());
                    assert_eq!(actual.alpha, expected.alpha);
                    assert_eq!(actual.values, expected.values);
                }
            }
        }
    }

    #[test]
    fn off_canvas_whole_layer_roundtrip_preserves_all_pixels() {
        let grid = [64, 64, 0, 0];
        let real = VirtualFrame::from_grid(grid);
        let mut paint = SparsePaint::default();
        let mut channel = PaintChannel::with_capacity(0, 3);
        for row in 16..48 {
            for col in 16..48 {
                paint.ids.push((row * 64 + col) as i32);
                channel.alpha.push(1.0);
                channel.values.extend_from_slice(&[0.2, 0.5, 0.9]);
            }
        }
        paint.channels[0] = Some(channel);
        let original_ids = paint.ids.clone();
        let original_alpha = paint.channels[0].as_ref().unwrap().alpha.clone();

        // 1. Consecutive moves off canvas (+0.75) and back (-0.75) compose to identity.
        let out: AuthoredTransform = serde_json::from_value(serde_json::json!({
            "rect": [0, 0, 1, 1], "pivot": [0.5, 0.5], "offset": [0.75, 0.0],
            "scale": [1, 1], "angle": 0, "interpolation": "linear"
        })).unwrap();
        let back: AuthoredTransform = serde_json::from_value(serde_json::json!({
            "rect": [0, 0, 1, 1], "pivot": [0.5, 0.5], "offset": [-0.75, 0.0],
            "scale": [1, 1], "angle": 0, "interpolation": "linear"
        })).unwrap();
        let a_out = AffineUv::from_authored(&out).unwrap();
        let a_back = AffineUv::from_authored(&back).unwrap();
        assert!(a_out.compose(&a_back).is_identity());

        // 2. Non-consecutive off-canvas move -> virtual frame -> move back preserves every pixel.
        let mut staged = SparsePaint {
            ids: original_ids.clone(),
            ..SparsePaint::default()
        };
        let src_ch = paint.channels[0].as_ref().unwrap();
        let mut ch_copy = PaintChannel::with_capacity(src_ch.alpha.len(), 3);
        ch_copy.alpha.extend_from_slice(&src_ch.alpha);
        ch_copy.values.extend_from_slice(&src_ch.values);
        staged.channels[0] = Some(ch_copy);
        let off_frame = a_out.apply_virtual(&mut staged, real, None, None).unwrap();
        assert!(off_frame.left + off_frame.width as isize > 64);
        assert!(!staged.ids.is_empty());
        let restored_frame = a_back.apply_virtual(&mut staged, off_frame, Some(real), None).unwrap();
        assert_eq!(restored_frame, real);
        assert_eq!(staged.ids, original_ids);
        assert_eq!(staged.channels[0].as_ref().unwrap().alpha, original_alpha);
    }
}
