//! Straight RGBA and coverage resize with the document's existing 8-bit rounding.

use std::collections::VecDeque;
use std::mem::MaybeUninit;
use std::slice::{from_raw_parts, from_raw_parts_mut};

const BITS: u32 = 22;
const UNIT: i32 = 1 << BITS;
const HALF: i32 = UNIT / 2;
type Pixel<const N: usize> = [u8; N];

struct Window {
    start: usize,
    weights: Vec<i32>,
}

fn cubic(distance: f64) -> f64 {
    let d = distance.abs();
    if d < 1.0 {
        (1.5 * d - 2.5) * d * d + 1.0
    } else if d < 2.0 {
        -0.5 * (((d - 5.0) * d + 8.0) * d - 4.0)
    } else {
        0.0
    }
}

fn windows(length: usize, output: usize, start: f32, end: f32) -> Vec<Window> {
    let scale = f64::from(end - start) / output as f64;
    let inverse = 1.0 / scale.max(1.0);
    let radius = 2.0 * scale.max(1.0);
    (0..output)
        .map(|p| {
            let center = f64::from(start) + (p as f64 + 0.5) * scale;
            let first = (center - radius + 0.5) as usize;
            let last = length.min((center + radius + 0.5) as usize);
            let weights: Vec<_> = (first..last)
                .map(|i| cubic((i as f64 - center + 0.5) * inverse))
                .collect();
            let total: f64 = weights.iter().sum();
            let weights = weights.into_iter()
                .map(|value| ((value / total) * f64::from(UNIT)).round() as i32)
                .collect();
            Window { start: first, weights }
        })
        .collect()
}

#[inline]
fn rounded<const N: usize>(sums: [i32; N]) -> Pixel<N> {
    sums.map(|n| (n >> BITS).clamp(0, 255) as u8)
}

#[inline]
fn premultiply<const N: usize>(mut pixel: Pixel<N>) -> Pixel<N> {
    if N == 4 {
        let alpha = u32::from(pixel[3]);
        for channel in &mut pixel[..3] {
            *channel = ((u32::from(*channel) * alpha + 127) / 255) as u8;
        }
    }
    pixel
}

#[inline]
fn unpremultiply<const N: usize>(mut pixel: Pixel<N>) -> Pixel<N> {
    if N == 4 && pixel[3] != 0 && pixel[3] != 255 {
        let alpha = u32::from(pixel[3]);
        for channel in &mut pixel[..3] {
            *channel = (u32::from(*channel) * 255 / alpha).min(255) as u8;
        }
    }
    pixel
}

fn horizontal<const N: usize>(
    row: &[Pixel<N>], axis: &[Window], mut write: impl FnMut(usize, Pixel<N>),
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
    axis: &[Window],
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

fn resize<const N: usize>(
    row_at: impl Fn(usize) -> *const Pixel<N>,
    [width, height]: [usize; 2],
    [out_w, out_h]: [usize; 2],
    [left, top, right, bottom]: [f32; 4],
    output: &mut [MaybeUninit<Pixel<N>>],
) {
    // The caller guarantees width initialized pixels in each logical row.
    let row = |y| unsafe { from_raw_parts(row_at(y), width) };
    let need_x = width != out_w || left != 0.0 || right != width as f32;
    let need_y = height != out_h || top != 0.0 || bottom != height as f32;
    let x = if need_x { windows(width, out_w, left, right) } else { Vec::new() };
    let y = if need_y { windows(height, out_h, top, bottom) } else { Vec::new() };
    let mut source = vec![[0; N]; width];
    let prepare = |i, line: &mut [Pixel<N>]| {
        for (dst, &pixel) in line.iter_mut().zip(row(i)) {
            *dst = premultiply(pixel);
        }
    };
    let dy = height as isize - out_h as isize;
    let dx = width as isize - out_w as isize;
    // Pillow 13 chooses pass order from the source and target dimensions.
    // Each pass rounds to bytes, so exchanging the passes changes pixels.
    if !need_y {
        for (i, target) in output.chunks_exact_mut(out_w).enumerate() {
            prepare(i, &mut source);
            horizontal(&source, &x, |j, pixel| { target[j].write(unpremultiply(pixel)); });
        }
    } else if need_x && dy > 0 && dy > 2 * dx {
        vertical(&y, width, prepare, |i, sums| {
            for (dst, &sum) in source.iter_mut().zip(sums) {
                *dst = rounded(sum);
            }
            let target = &mut output[i * out_w..(i + 1) * out_w];
            horizontal(&source, &x, |j, pixel| { target[j].write(unpremultiply(pixel)); });
        });
    } else {
        vertical(&y, out_w, |i, line| {
            prepare(i, &mut source);
            horizontal(&source, &x, |j, pixel| { line[j] = pixel; });
        }, |i, sums| {
            for (dst, &sum) in output[i * out_w..(i + 1) * out_w].iter_mut().zip(sums) {
                dst.write(unpremultiply(rounded(sum)));
            }
        });
    }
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
    let count = target[0] * target[1];
    if channels == 1 {
        let row = |y: usize| unsafe { input.offset(y as isize * pitch).cast::<[u8; 1]>() };
        let output = unsafe { from_raw_parts_mut(output.cast(), count) };
        resize(row, *shape, *target, *region, output);
    } else {
        let row = |y: usize| unsafe { input.offset(y as isize * pitch).cast::<[u8; 4]>() };
        let output = unsafe { from_raw_parts_mut(output.cast(), count) };
        resize(row, *shape, *target, *region, output);
    }
}
