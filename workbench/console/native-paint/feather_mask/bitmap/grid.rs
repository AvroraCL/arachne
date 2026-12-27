//! A small preview or a brush window only needs a few taps from a large
//! raster mask. Walk destination rows in PNG order, retaining at most two
//! rows of horizontally interpolated values. The resulting grid is the raw
//! input to the usual gradient, stroke, feather and density replay.
use super::{taps, texel, wide, Record, Result};
use crate::document_png::{rgba8, RasterReader};
use crate::feather_mask::AuthoredMask;

pub(super) fn read(
    reader: &mut RasterReader,
    mask: &AuthoredMask,
    record: Record<'_>,
) -> Result<Vec<f32>> {
    let grid = mask.grid;
    let side = grid[0];
    let [left, top, right, bottom] = record.rect;
    let width = reader.info().width as usize;
    let height = reader.info().height as usize;
    let (color, depth) = reader.output_color_type();
    let wide = depth == png::BitDepth::Sixteen;
    let bpp = color.samples() * if wide { 2 } else { 1 };
    let key = reader.info().trns.as_deref().map(ToOwned::to_owned);
    let weight = |p: &[u8]| -> f32 {
        if wide {
            return wide::coverage(p, record.channel, key.as_deref()) as f32;
        }
        let pixel = match bpp {
            1 => rgba8::<1>(p, 0),
            2 => rgba8::<2>(p, 0),
            3 => rgba8::<3>(p, 0),
            _ => rgba8::<4>(p, 0),
        };
        f32::from(record.channel.coverage(pixel))
    };
    let columns: Vec<_> = (0..side)
        .filter_map(|x| {
            let u = texel(grid, x, 0).0;
            (left..right)
                .contains(&u)
                .then(|| (x, taps((u - left) / (right - left), width)))
        })
        .collect();
    let mut out = vec![mask.base as f32; side * side];
    let mut rows = [vec![0.; side], vec![0.; side]];
    let mut next = 0;
    for y in (0..side).rev() {
        let v = texel(grid, 0, y).1;
        if !(top..bottom).contains(&v) || columns.is_empty() {
            continue;
        }
        let (a, b, t) = taps((v - top) / (bottom - top), height);
        while next <= b {
            let line = reader.next_row()?.ok_or("蒙版缺少像素行")?;
            if next >= a {
                let p = |i: usize| weight(&line.data()[i * bpp..(i + 1) * bpp]);
                for &(x, (l, r, dx)) in &columns {
                    let first = p(l);
                    rows[next % 2][x] = first + (p(r) - first) * dx;
                }
            }
            next += 1;
        }
        for &(x, _) in &columns {
            let first = rows[a % 2][x];
            let value = (first + (rows[b % 2][x] - first) * t) / if wide { 65535. } else { 255. };
            out[y * side + x] = if record.inverted { 1. - value } else { value };
        }
    }
    // Check the complete payload even for clipped or fully transparent masks.
    while reader.next_row()?.is_some() {}
    reader.finish()?;
    Ok(out)
}
