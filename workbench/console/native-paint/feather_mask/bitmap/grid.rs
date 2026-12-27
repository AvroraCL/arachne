//! A small preview or a brush window only needs a few taps from a large
//! raster mask. Walk destination rows in PNG order, retaining at most two
//! source rows. The resulting grid is the raw
//! input to the usual gradient, stroke, feather and density replay.
use super::{taps, texel, wide, Record, Result};
use crate::document_png::{rgba8, RasterReader};
use crate::feather_mask::{AuthoredMask, DEFAULT_MASK_SPACE};
use crate::sampling::{from_space, to_space, MaskProjection};

pub(super) fn read(
    reader: &mut RasterReader,
    mask: &AuthoredMask,
    grid: [usize; 4],
    record: Record<'_>,
) -> Result<Vec<f32>> {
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
    let mut out = vec![mask.base as f32; side * side];
    let normalize = |a: f32, b: f32, t: f32| {
        let value = (a + (b - a) * t) / if wide { 65535. } else { 255. };
        if record.inverted {
            1. - value
        } else {
            value
        }
    };
    let uv = |x: usize, y: usize| {
        let (u, v) = texel(grid, x, y);
        if mask.current == DEFAULT_MASK_SPACE {
            return (u, v);
        }
        // Same order of operations as MaskProjection::coordinates without
        // mesh warp steps. A mask's original space is always the identity.
        let (u, v) = to_space(u, v, mask.current);
        from_space(u, v, DEFAULT_MASK_SPACE)
    };
    let mut next = 0;
    let mut through = |a: usize, b: usize, visit: &mut dyn FnMut(usize, &[u8])| -> Result<()> {
        while next <= b {
            let line = reader.next_row()?.ok_or("蒙版缺少像素行")?;
            if next >= a {
                visit(next % 2, line.data());
            }
            next += 1;
        }
        Ok(())
    };
    let horizontal = |row: &[u8], (l, r, t): (usize, usize, f32)| {
        let p = |i: usize| weight(&row[i * bpp..(i + 1) * bpp]);
        let first = p(l);
        first + (p(r) - first) * t
    };
    if mask.warps.is_empty() && mask.current[1] == 0. && mask.current[2] == 0. {
        // A negative Y scale reverses the order of the projected rows.
        let columns: Vec<_> = (0..side)
            .filter_map(|x| {
                let u = uv(x, 0).0;
                (left..right)
                    .contains(&u)
                    .then(|| (x, taps((u - left) / (right - left), width)))
            })
            .collect();
        let mut rows = [vec![0.; side], vec![0.; side]];
        for n in 0..side {
            let y = if mask.current[3] < 0. {
                n
            } else {
                side - 1 - n
            };
            let v = uv(0, y).1;
            if !(top..bottom).contains(&v) || columns.is_empty() {
                continue;
            }
            let (a, b, t) = taps((v - top) / (bottom - top), height);
            through(a, b, &mut |line, row| {
                for &(x, px) in &columns {
                    rows[line][x] = horizontal(row, px);
                }
            })?;
            for &(x, _) in &columns {
                out[y * side + x] = normalize(rows[a % 2][x], rows[b % 2][x], t);
            }
        }
    } else {
        // Evaluate a linked warp just once, in destination order. Re-use
        // those coordinates after reordering taps for the PNG scan.
        let mut projected = Vec::new();
        if !mask.warps.is_empty() {
            projected.reserve_exact(side * side);
            let steps = mask.packed_steps();
            // The packed descriptors borrow mask until the projection ends.
            let mut projection =
                unsafe { MaskProjection::new(grid, mask.current, DEFAULT_MASK_SPACE, &steps) };
            projection.coordinates(0..(side * side) as isize, |_, point| projected.push(point));
        }
        let point = |id: usize| {
            if projected.is_empty() {
                uv(id % side, id / side)
            } else {
                projected[id]
            }
        };
        // Skewed / rotated taps aren't separable. Group destination IDs
        // by the top source row instead of retaining the whole image.
        let mut bins = vec![Vec::<u32>::new(); height];
        for id in 0..side * side {
            let (u, v) = point(id);
            if (left..right).contains(&u) && (top..bottom).contains(&v) {
                let (a, _, _) = taps((v - top) / (bottom - top), height);
                bins[a].push(id as u32);
            }
        }
        let mut rows = [vec![0; width * bpp], vec![0; width * bpp]];
        for (a, ids) in bins.into_iter().enumerate() {
            if ids.is_empty() {
                continue;
            }
            let b = (a + 1).min(height - 1);
            through(a, b, &mut |line, row| rows[line].copy_from_slice(row))?;
            for index in ids {
                let id = index as usize;
                let (u, v) = point(id);
                let px = taps((u - left) / (right - left), width);
                let (_, _, t) = taps((v - top) / (bottom - top), height);
                out[id] = normalize(
                    horizontal(&rows[a % 2], px),
                    horizontal(&rows[b % 2], px),
                    t,
                );
            }
        }
    }
    // Check the complete payload even for clipped or fully transparent masks.
    while reader.next_row()?.is_some() {}
    reader.finish()?;
    Ok(out)
}
