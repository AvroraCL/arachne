//! Straight RGBA and coverage resize with the document's existing 8-bit rounding.

use std::collections::VecDeque;
#[path = "resize_windows.rs"]
mod weights;
pub(crate) use weights::{windows, Kernel, Window};
use std::mem::MaybeUninit;
use std::slice::{from_raw_parts, from_raw_parts_mut};

const BITS: u32 = 22;
const UNIT: i32 = 1 << BITS;
const HALF: i32 = UNIT / 2;
type Pixel<const N: usize> = [u8; N];

pub(crate) fn fit_square([width, height]: [usize; 2], side: usize) -> [usize; 2] {
    if width <= side && height <= side {
        return [width, height];
    }
    let aspect = width as f64 / height as f64;
    let closest = |value: f64, error: &dyn Fn(f64) -> f64| {
        let (lo, hi) = (value.floor(), value.ceil());
        (if error(lo) <= error(hi) { lo } else { hi }).max(1.0) as usize
    };
    let bound = side as f64;
    if width <= height {
        [closest(bound * aspect, &|w| (aspect - w / bound).abs()), side]
    } else {
        [side, closest(bound / aspect, &|h| if h == 0.0 { 0.0 } else { (aspect - bound / h).abs() })]
    }
}

#[repr(C)]
pub struct PreviewFrame {
    pub(crate) origin: [usize; 2],
    pub(crate) shape: [usize; 2],
    pub(crate) target: [usize; 2],
    pub(crate) region: [f32; 4],
    pub(crate) resize: bool,
}

/// An integral crop clamps samples at its edge. Fractional framing retains
/// the original grid so its filter can sample across the crop boundary.
impl PreviewFrame {
    pub(crate) fn new(size: usize, [width, height]: [usize; 2], [x, y, w, h]: [f64; 4], limit: usize) -> Option<Self> {
        Self::for_document([size; 2], [width, height], [x, y, w, h], limit, None, None)
    }

    pub(crate) fn for_document(
        [source_w, source_h]: [usize; 2], [width, height]: [usize; 2], [x, y, w, h]: [f64; 4],
        limit: usize, target: Option<[usize; 2]>, window: Option<[usize; 2]>,
    ) -> Option<Self> {
        let (factor, [ox, oy]) = match window {
            Some(origin) => (1.0, origin.map(|value| value as f64)),
            None => (source_h as f64 / crate::document_dimensions::GRID, [0.0; 2]),
        };
        let bounds = [(x * factor - ox).max(0.0), (y * factor - oy).max(0.0),
                      ((x + w) * factor - ox).min(source_w as f64),
                      ((y + h) * factor - oy).min(source_h as f64)];
        if !(bounds[0] < bounds[2] && bounds[1] < bounds[3] && width > 0 && height > 0) {
            return None;
        }
        let target = target.unwrap_or_else(|| {
            let scale = (limit as f64 / width.max(height) as f64).min(1.0);
            crate::document_dimensions::scale_for_bake([width, height], scale)
        });
        if target.contains(&0) {
            return None;
        }
        if bounds.iter().all(|value| value.fract() == 0.0) {
            let [left, top, right, bottom] = bounds.map(|value| value as usize);
            let shape = [right - left, bottom - top];
            Some(Self { origin: [left, top], shape, target, region: [0., 0., shape[0] as f32, shape[1] as f32],
                        resize: shape != target })
        } else {
            Some(Self { origin: [0, 0], shape: [source_w, source_h], target, region: bounds.map(|value| value as f32), resize: true })
        }
    }
}

#[inline]
fn rounded<const N: usize>(sums: [i32; N]) -> Pixel<N> {
    sums.map(|n| (n >> BITS).clamp(0, 255) as u8)
}

#[inline]
pub(crate) fn premultiply<const N: usize>(mut pixel: Pixel<N>) -> Pixel<N> {
    if N == 4 {
        let alpha = u32::from(pixel[3]);
        for channel in &mut pixel[..3] {
            *channel = ((u32::from(*channel) * alpha + 127) / 255) as u8;
        }
    }
    pixel
}

#[inline]
pub(crate) fn unpremultiply<const N: usize>(mut pixel: Pixel<N>) -> Pixel<N> {
    if N == 4 && pixel[3] != 0 && pixel[3] != 255 {
        let alpha = u32::from(pixel[3]);
        for channel in &mut pixel[..3] {
            *channel = (u32::from(*channel) * 255 / alpha).min(255) as u8;
        }
    }
    pixel
}

fn horizontal<const N: usize>(
    row: &[Pixel<N>], axis: &[Window<i32>], mut write: impl FnMut(usize, Pixel<N>),
) {
    if axis.is_empty() {
        for (x, &pixel) in row.iter().enumerate() {
            write(x, pixel);
        }
        return;
    }
    for (x, window) in axis.iter().enumerate() {
        let mut sum = [HALF; N];
        for (pixel, &weight) in row[window.start..][..window.weights.len()].iter().zip(&window.weights) {
            for channel in 0..N {
                sum[channel] += i32::from(pixel[channel]) * weight;
            }
        }
        write(x, rounded(sum));
    }
}

/// Accumulate each vertical convolution over contiguous rows, retaining only
/// first-pass rows that overlap the next output row.
fn vertical<const N: usize>(
    axis: &[Window<i32>],
    width: usize,
    mut prepare: impl FnMut(usize, &mut [Pixel<N>]),
    mut write: impl FnMut(usize, &[[i32; N]]),
) {
    let mut scratch = vec![[0; N]; width];
    let mut sums = vec![[HALF; N]; width];
    let mut rows: VecDeque<(usize, Vec<Pixel<N>>)> = VecDeque::new();
    let mut spare = Vec::new();
    for (y, window) in axis.iter().enumerate() {
        sums.fill([HALF; N]);
        let next = axis.get(y + 1).map_or(usize::MAX, |window| window.start);
        for (row, &weight) in (window.start..).zip(&window.weights) {
            let retain = row >= next;
            if rows.front().is_some_and(|(index, _)| *index == row) {
                let (_, mut cached) = rows.pop_front().unwrap();
                std::mem::swap(&mut scratch, &mut cached);
                spare.push(cached);
            } else {
                prepare(row, &mut scratch);
            }
            for (accum, pixel) in sums.iter_mut().zip(&scratch) {
                for channel in 0..N {
                    accum[channel] += i32::from(pixel[channel]) * weight;
                }
            }
            if retain {
                let replacement = spare.pop().unwrap_or_else(|| vec![[0; N]; width]);
                let kept = std::mem::replace(&mut scratch, replacement);
                rows.push_back((row, kept));
            }
        }
        write(y, &sums);
    }
}

fn fixed(weight: f64) -> i32 {
    (weight * f64::from(UNIT)).round() as i32
}

// Pillow 13 chooses pass order from the original dimensions. Rounding
// after each pass means even a one-pixel probe must retain that order.
fn vertical_first([w, h]: [usize; 2], [out_w, out_h]: [usize; 2]) -> bool {
    let dy = h as isize - out_h as isize;
    let dx = w as isize - out_w as isize;
    dy > 0 && dy > 2 * dx
}

pub(crate) fn resize<const N: usize>(
    prepare: impl FnMut(usize, &mut [Pixel<N>]),
    [width, height]: [usize; 2],
    [out_w, out_h]: [usize; 2],
    [left, top, right, bottom]: [f32; 4],
    kernel: Kernel,
    write: impl FnMut(usize, Pixel<N>),
) {
    let need_x = width != out_w || left != 0.0 || right != width as f32;
    let need_y = height != out_h || top != 0.0 || bottom != height as f32;
    let x = if need_x { windows(width, out_w, left, right, kernel, fixed) } else { Vec::new() };
    let y = if need_y { windows(height, out_h, top, bottom, kernel, fixed) } else { Vec::new() };
    passes(prepare, width, [out_w, out_h], &x, &y,
           vertical_first([width, height], [out_w, out_h]), write);
}

fn passes<const N: usize>(
    mut prepare: impl FnMut(usize, &mut [Pixel<N>]),
    width: usize, [out_w, out_h]: [usize; 2],
    x: &[Window<i32>], y: &[Window<i32>], y_first: bool,
    mut write: impl FnMut(usize, Pixel<N>),
) {
    let mut source = vec![[0; N]; width];
    if y.is_empty() {
        for i in 0..out_h {
            prepare(i, &mut source);
            horizontal(&source, x, |j, pixel| { write(i * out_w + j, pixel); });
        }
    } else if !x.is_empty() && y_first {
        vertical(y, width, prepare, |i, sums| {
            for (dst, &sum) in source.iter_mut().zip(sums) {
                *dst = rounded(sum);
            }
            horizontal(&source, x, |j, pixel| { write(i * out_w + j, pixel); });
        });
    } else {
        vertical(y, out_w, |i, line| {
            prepare(i, &mut source);
            horizontal(&source, x, |j, pixel| { line[j] = pixel; });
        }, |i, sums| {
            for (j, &sum) in sums.iter().enumerate() {
                write(i * out_w + j, rounded(sum));
            }
        });
    }
}

/// A sample region with coefficients computed on the original canvas.
/// Rebuilding a fractional crop around the selection would lose f32 precision.
pub(crate) struct SampleFilter {
    axes: [Vec<Window<i32>>; 2],
    bounds: [usize; 4],
    size: [usize; 2],
    y_first: bool,
    resize: bool,
}

impl SampleFilter {
    pub(crate) fn new(frame: &PreviewFrame, region: [usize; 4]) -> Option<Self> {
        let mut bounds = region;
        let mut axis = |i: usize| {
            let length = frame.shape[i];
            let output = frame.target[i];
            let (start, end) = (frame.region[i], frame.region[i + 2]);
            let (first, count) = (region[i], region[i + 2]);
            if !(1..=101).contains(&count) || first.saturating_add(count) > output {
                return None;
            }
            if length == output && start == 0. && end == length as f32 {
                return Some(Vec::new());
            }
            let mut windows: Vec<_> = weights::axis(length, output, start, end, Kernel::Bicubic, fixed)
                .skip(first).take(count).collect();
            let origin = windows.first()?.start;
            let last = windows.last()?;
            bounds[i] = origin;
            bounds[i + 2] = last.start + last.weights.len() - origin;
            for window in &mut windows {
                window.start -= origin;
            }
            Some(windows)
        };
        Some(Self {
            axes: [axis(0)?, axis(1)?],
            bounds,
            size: [region[2], region[3]],
            y_first: vertical_first(frame.shape, frame.target),
            resize: frame.resize,
        })
    }

    pub(crate) fn bounds(&self) -> [usize; 4] {
        self.bounds
    }

    /// The supplied rows are already cropped to bounds().
    pub(crate) fn sample(self, mut read: impl FnMut(usize, &mut [[u8; 4]])) -> Vec<[u8; 4]> {
        let [width, height] = self.size;
        let mut result = vec![[0; 4]; width * height];
        if !self.resize {
            for (y, row) in result.chunks_exact_mut(width).enumerate() {
                read(y, row);
            }
            return result;
        }
        let [x, y] = &self.axes;
        passes(|row, pixels| {
            read(row, pixels);
            for pixel in pixels {
                *pixel = premultiply(*pixel);
            }
        }, self.bounds[2], self.size, x, y, self.y_first, |i, pixel| result[i] = unpremultiply(pixel));
        result
    }
}

pub(crate) fn bicubic_rgba_rows(
    mut read: impl FnMut(usize, &mut [[u8; 4]]), shape: [usize; 2], target: [usize; 2], region: [f32; 4],
) -> Vec<[u8; 4]> {
    let mut output = vec![[0; 4]; target[0] * target[1]];
    resize(|y, row| {
        read(y, row);
        for pixel in row {
            *pixel = premultiply(*pixel);
        }
    }, shape, target, region, Kernel::Bicubic, |index, pixel| output[index] = unpremultiply(pixel));
    output
}

pub(crate) fn lanczos_rgba(
    source: &[[u8; 4]], shape: [usize; 2], target: [usize; 2], region: [f32; 4],
) -> Vec<[u8; 4]> {
    let [width, _] = shape;
    let mut output = vec![[0; 4]; target[0] * target[1]];
    resize(|y, row| row.copy_from_slice(&source[y * width..(y + 1) * width]), shape, target,
        region, Kernel::Lanczos, |index, pixel| output[index] = pixel);
    output
}

#[cfg(test)]
pub(crate) fn bilinear_rgb(
    source: &[[u8; 4]], shape: [usize; 2], target: [usize; 2],
) -> Vec<[u8; 3]> {
    bilinear_rgb_pixels(shape,target,|x,y| {
        let [r,g,b,_] = source[y*shape[0]+x];
        [r,g,b]
    })
}

pub(crate) fn bilinear_rgb_pixels(
    shape: [usize; 2], target: [usize; 2], pixel: impl Fn(usize,usize) -> [u8; 3],
) -> Vec<[u8; 3]> {
    let [width, height] = shape;
    let mut output = vec![[0; 3]; target[0] * target[1]];
    resize(|y, row| {
        for (x,p) in row.iter_mut().enumerate() {
            *p = pixel(x,y);
        }
    }, shape, target, [0.0, 0.0, width as f32, height as f32], Kernel::Bilinear,
        |index, pixel| output[index] = pixel);
    output
}

pub(crate) fn bilinear_gray(
    shape: [usize; 2], target: [usize; 2], pixel: impl Fn(usize, usize) -> u8,
) -> Vec<u8> {
    let [width, height] = shape;
    let mut output = vec![0; target[0] * target[1]];
    resize(|y, row: &mut [[u8; 1]]| {
        for (x, value) in row.iter_mut().enumerate() {
            *value = [pixel(x, y)];
        }
    }, shape, target, [0.0, 0.0, width as f32, height as f32], Kernel::Bilinear,
        |index, [value]| output[index] = value);
    output
}

pub(crate) fn bicubic_gray<'pixels>(
    shape: [usize; 2], target: [usize; 2], region: [f32; 4],
    row_at: impl Fn(usize) -> &'pixels [u8],
) -> Vec<u8> {
    let mut output = vec![0; target[0] * target[1]];
    resize(|y, row: &mut [[u8; 1]]| {
        for (value, &sample) in row.iter_mut().zip(row_at(y)) {
            *value = [sample];
        }
    }, shape, target, region, Kernel::Bicubic,
        |index, [value]| output[index] = value);
    output
}

/// Reduce a material preview with the same aspect and straight-alpha
/// conventions used when opening that artwork in the workbench.
pub(crate) fn bilinear_thumbnail<const N: usize>(
    mut pixels: Vec<Pixel<N>>, shape: [usize; 2], target: [usize; 2],
) -> Vec<Pixel<N>> {
    if shape == target {
        return pixels;
    }
    if N == 4 {
        for pixel in &mut pixels {
            *pixel = premultiply(*pixel);
        }
    }
    let [width, height] = shape;
    // A large reduction first averages source blocks, including partial
    // blocks at the right and bottom. The final filter uses the original
    // bounds divided by the block dimensions, including fractional edges.
    let fx = (width / target[0] / 2).max(1);
    let fy = (height / target[1] / 2).max(1);
    let reduced = [width.div_ceil(fx), height.div_ceil(fy)];
    if shape != reduced {
        let mut blocks = Vec::with_capacity(reduced[0] * reduced[1]);
        for y in (0..height).step_by(fy) {
            let end_y = (y + fy).min(height);
            for x in (0..width).step_by(fx) {
                let end_x = (x + fx).min(width);
                let count = ((end_y - y) * (end_x - x)) as u32;
                let mut sums = [count / 2; N];
                for row in pixels.chunks_exact(width).take(end_y).skip(y) {
                    for pixel in &row[x..end_x] {
                        for i in 0..N {
                            sums[i] += u32::from(pixel[i]);
                        }
                    }
                }
                let reciprocal = (16_777_216.0_f32 / count as f32) as u32;
                blocks.push(sums.map(|sum| ((u64::from(sum) * u64::from(reciprocal)) >> 24) as u8));
            }
        }
        pixels = blocks;
    }
    let mut output = vec![[0; N]; target[0] * target[1]];
    resize(|y, row| row.copy_from_slice(&pixels[y * reduced[0]..(y + 1) * reduced[0]]),
        reduced, target, [0., 0., width as f32 / fx as f32, height as f32 / fy as f32],
        Kernel::Bilinear, |index, pixel| output[index] = unpremultiply(pixel));
    output
}

unsafe fn resize_document<const N: usize>(
    input: *const u8, pitch: isize, shape: [usize; 2], target: [usize; 2], region: [f32; 4], output: *mut u8,
) {
    let output = unsafe { from_raw_parts_mut(output.cast::<MaybeUninit<Pixel<N>>>(), target[0] * target[1]) };
    let prepare = |y, row: &mut [Pixel<N>]| {
        let source = unsafe { from_raw_parts(input.offset(y as isize * pitch).cast::<Pixel<N>>(), shape[0]) };
        for (dst, &pixel) in row.iter_mut().zip(source) {
            *dst = premultiply(pixel);
        }
    };
    resize(prepare, shape, target, region, Kernel::Bicubic, |index, pixel| {
        output[index].write(unpremultiply(pixel));
    });
}

/// # Safety
/// Input addresses height initialized logical rows via byte pitch; each row
/// holds width * channels bytes, with channels either 1 or 4. Dimensions
/// are positive, box is finite and inside the image, and output has room
/// for out width * out height * channels bytes disjoint from the source.
#[no_mangle]
pub unsafe extern "C" fn arachne_bicubic_resize_v1(
    input: *const u8,
    pitch: isize,
    shape: &[usize; 2],
    target: &[usize; 2],
    region: &[f32; 4],
    channels: u8,
    output: *mut u8,
) {
    if channels == 1 {
        unsafe { resize_document::<1>(input, pitch, *shape, *target, *region, output) };
    } else {
        unsafe { resize_document::<4>(input, pitch, *shape, *target, *region, output) };
    }
}
