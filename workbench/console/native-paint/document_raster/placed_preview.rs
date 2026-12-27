//! Small drawing previews with large placed PNGs. Group destination pixels
//! by the upper source tap so even rotations need just two consecutive PNG
//! rows. Keep the compositor's full-precision mapping and bilinear weights.
use super::{AuthoredWarp, LayerPaint, Result};
use crate::document_png::strips::Source;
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
    source: Source,
    grid: [usize; 4],
    placement: [f64; 6],
    warp: &AuthoredWarp,
    paint: &mut LayerPaint<'_>,
) -> Result<()> {
    let height = source.size[1];
    let mut bins = vec![Vec::new(); height];
    let sample = paint.local_pixel();
    // Record the original f64 coordinates once. Smooth mesh lookups use
    // neighbouring cell hints and cannot be re-run in arbitrary PNG order.
    visit_image_warp(grid, placement, warp, source.size, |id, u, v| {
        if sample.is_none_or(|i| i == id) {
            let (first, _, _) = sample_axis(v, height);
            bins[first].push((id, u, v));
        }
    })?;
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
            let (id, u, v) = project(tap);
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
            let (rgba, keep) = if warped {
                bilinear_taps(p, dx, dy)
            } else {
                let sample = |channel: usize| affine_channel(p.map(|rgba| rgba[channel]), dx, dy);
                let alpha = sample(3);
                if alpha <= 0. {
                    continue;
                }
                ([sample(0), sample(1), sample(2), alpha], true)
            };
            if keep {
                batch.push((id, rgba));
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
