//! Small drawing previews with large placed PNGs. Group destination pixels
//! by the upper source tap so even rotations need just two consecutive PNG
//! rows. Keep the compositor's full-precision mapping and bilinear weights.
use super::{LayerPaint, Result};
use crate::document_png::strips::Source;
use crate::sampling::{affine_axis, affine_channel, affine_multiply_add};

pub(super) fn draw(
    mut source: Source,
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
    let mut batch = Vec::with_capacity(8192);
    for (y, ids) in bins.into_iter().enumerate() {
        if ids.is_empty() {
            continue;
        }
        let pixel = source.preview_rows(y)?;
        for id in ids {
            let (u, v) = project(id as usize);
            let (left, right, dx) = affine_axis(u, width);
            let (top, bottom, dy) = affine_axis(v, height);
            let p = [
                pixel(left, top),
                pixel(right, top),
                pixel(left, bottom),
                pixel(right, bottom),
            ];
            let sample = |channel: usize| affine_channel(p.map(|rgba| rgba[channel]), dx, dy);
            let alpha = sample(3);
            if alpha > 0. {
                batch.push((id as usize, [sample(0), sample(1), sample(2), alpha]));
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
