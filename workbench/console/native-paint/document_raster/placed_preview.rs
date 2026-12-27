//! Small drawing previews with large placed PNGs. Group destination pixels
//! by the upper source tap so even rotations need just two consecutive PNG
//! rows. Keep the compositor's full-precision mapping and bilinear weights.
use super::{AuthoredWarp, Canvas, LayerPaint, Pixel, Result};
use crate::document_png::{strips::Source, tile_cache, RasterReader};
use crate::file_stamp::FileStamp;
use crate::sampling::{
    affine_axis, affine_channel, affine_multiply_add, bilinear_taps, sample_axis, visit_image_warp,
};

pub(super) fn draw(
    source: Source,
    [a, b, c, d, e, f]: [f64; 6],
    side: usize,
    [lo, hi]: [usize; 2],
    paint: &mut LayerPaint<'_>,
) -> Result<()> {
    let [width, height] = source.size;
    let project = |id: usize| {
        let x = (id % side) as f64 + 0.5;
        let y = (side - 1 - id / side) as f64 + 0.5;
        (
            affine_multiply_add(a, x, b * y) + c,
            affine_multiply_add(d, x, e * y) + f,
        )
    };
    let mut bins = vec![Vec::<u32>::new(); height];
    for id in lo * side..hi * side {
        let (x, y) = project(id);
        if (0.0..width as f64).contains(&x) && (0.0..height as f64).contains(&y) {
            let (first, _, _) = affine_axis(y, height);
            bins[first].push(id as u32);
        }
    }
    paint_rows(source, bins, paint, false, |id| {
        let (u, v) = project(id as usize);
        (id as usize, u, v)
    })
}

pub(super) fn warped(
    canvas: &Canvas<'_>,
    reader: RasterReader,
    stamp: Option<FileStamp>,
    authored: bool,
    placement: [f64; 6],
    warp: &AuthoredWarp,
    paint: &mut LayerPaint<'_>,
) -> Result<()> {
    let size @ [width, height] = [reader.info().width as usize, reader.info().height as usize];
    let [mut left, mut top, mut right, mut bottom] = [width, height, 0, 0];
    let mut bins = vec![Vec::new(); height];
    let sample = paint.local_pixel();
    // Record the original f64 coordinates once. Smooth mesh lookups use
    // neighbouring cell hints and cannot be re-run in arbitrary PNG order.
    visit_image_warp(canvas.grid, placement, warp, size, |id, u, v| {
        if sample.is_none_or(|i| i == id) {
            let (first, last, _) = sample_axis(v, height);
            if stamp.is_some() {
                let (x, x1, _) = sample_axis(u, width);
                left = left.min(x);
                top = top.min(first);
                right = right.max(x1);
                bottom = bottom.max(last);
            }
            bins[first].push((id, u, v));
        }
    })?;
    // Only cache source pixels: any later placement, warp or mask change
    // must still sample its own coordinates. Fall back to sequential rows
    // when even a tiny viewport covers a large, minified source.
    if let Some(stamp) = stamp.filter(|_| left <= right && top <= bottom) {
        let rect = [left, top, right - left + 1, bottom - top + 1];
        if tile_cache::fits_color(size, rect) {
            let (pixels, [x, y, stride]) =
                tile_cache::read(reader, Some(stamp), canvas.space, authored, rect)?;
            let pixel = |col: usize, row: usize| pixels[(row - y) * stride + col - x];
            paint.draw(
                bins.iter()
                    .flatten()
                    .filter_map(|&tap| interpolate(size, tap, true, &pixel)),
            );
            return Ok(());
        }
    }
    let source = Source::preview(reader, canvas.space, authored)?;
    paint_rows(source, bins, paint, true, |tap| tap)
}

fn paint_rows<T>(
    mut source: Source,
    bins: Vec<Vec<T>>,
    paint: &mut LayerPaint<'_>,
    warped: bool,
    project: impl Fn(T) -> (usize, f64, f64),
) -> Result<()> {
    let [width, height] = source.size;
    let mut batch = Vec::with_capacity(8192);
    for (y, ids) in bins.into_iter().enumerate() {
        if ids.is_empty() {
            continue;
        }
        let pixel = source.preview_rows(y)?;
        for tap in ids {
            if let Some(sample) = interpolate([width, height], project(tap), warped, &pixel) {
                batch.push(sample);
                if batch.len() == batch.capacity() {
                    paint.draw(batch.iter().copied());
                    batch.clear();
                }
            }
        }
    }
    source.finish()?;
    if !batch.is_empty() {
        paint.draw(batch.iter().copied());
    }
    Ok(())
}

#[inline]
fn interpolate(
    [width, height]: [usize; 2],
    (id, u, v): (usize, f64, f64),
    warped: bool,
    pixel: &impl Fn(usize, usize) -> Pixel,
) -> Option<(usize, Pixel)> {
    let axis = |coord, size| {
        if warped {
            sample_axis(coord, size)
        } else {
            affine_axis(coord, size)
        }
    };
    let (left, right, dx) = axis(u, width);
    let (top, bottom, dy) = axis(v, height);
    let p = [
        pixel(left, top),
        pixel(right, top),
        pixel(left, bottom),
        pixel(right, bottom),
    ];
    if warped {
        let (rgba, keep) = bilinear_taps(p, dx, dy);
        return keep.then_some((id, rgba));
    }
    let sample = |channel: usize| affine_channel(p.map(|rgba| rgba[channel]), dx, dy);
    let alpha = sample(3);
    (alpha > 0.).then(|| (id, [sample(0), sample(1), sample(2), alpha]))
}
