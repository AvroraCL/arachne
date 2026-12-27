//! A tile can re-use packed rows across columns and overlapping layer effects.
//! Multiple layers with the same PNG share one decoder, even after transforms.
use super::*;
use crate::document_png::strips::Source;
use crate::document_png::strips::Stamp;
use std::cell::RefCell;
use std::collections::hash_map::Entry;
use std::rc::Rc;

pub(in crate::document_raster) enum CachedImage {
    Rows(RefCell<Source>),
    Legacy([usize; 2], Vec<Pixel>),
}
pub(in crate::document_raster) struct Cache {
    layers: HashMap<String, CachedImage>,
    // A stroke can straddle several tiles. Never accumulate stamp sources
    // across an entire history of retouches.
    stamp: RefCell<Option<(String, Rc<Stamp>)>>,
}

impl Cache {
    pub(in crate::document_raster) fn get(&self, id: &str) -> Option<&CachedImage> {
        self.layers.get(id)
    }

    pub(in crate::document_raster) fn stamp(
        &self,
        id: &str,
        path: &std::path::Path,
        space: &str,
    ) -> Result<Option<Rc<Stamp>>> {
        let mut last = self.stamp.borrow_mut();
        if let Some((key, source)) = last.as_ref() {
            if key == id {
                return Ok(Some(source.clone()));
            }
        }
        *last = None;
        let stamp = Stamp::open(path, space, EDITING_SIDE)?.map(Rc::new);
        *last = stamp.as_ref().map(|s| (id.to_owned(), s.clone()));
        Ok(stamp)
    }
}

pub(super) fn prepare(
    sources: &[&Value],
    assets: &IndexMap<String, PathBuf>,
    space: &str,
    res: usize,
    side: usize,
) -> Result<Option<Cache>> {
    let mut plan = HashMap::new();
    for &layer in sources {
        let checkpoint = layer["kind"] == "pixel";
        let key = if checkpoint { "raster" } else { "asset" };
        let asset = layer[key].as_str().ok_or("图像素材缺失")?;
        let authored =
            !checkpoint && (!layer["text"].is_null() || layer["writeChannel"].is_string());
        let [_, y, scale, rotation, _, stretch] = if checkpoint {
            [0.5, 0.5, 1., 0., 1., 1.]
        } else {
            Placement::deserialize(layer)?.values()
        };
        // A projective or triangular tile can return to any input row.
        let forward = (layer["warp"].is_null() && rotation == 0. && scale * stretch > 0.)
            .then_some([y, scale, stretch]);
        match plan.entry(asset) {
            Entry::Vacant(e) => {
                e.insert((authored, forward));
            }
            Entry::Occupied(mut e) => {
                let (other, pos) = e.get_mut();
                if *other != authored {
                    return Ok(None);
                }
                if *pos != forward {
                    *pos = None;
                }
            }
        }
    }
    // Keep descriptors bounded even for large imported layer stacks.
    if plan.len() > 64 {
        return Ok(None);
    }
    let budget = (96 << 20) / plan.len().max(1);
    let mut layers = HashMap::new();
    for (asset, (authored, forward)) in plan {
        let path = assets.get(asset).ok_or("图像素材缺失")?;
        let span = forward.map(|[_, scale, stretch]| side as f64 / res as f64 / scale / stretch);
        let image = match Source::open(path, space, authored, span, budget)? {
            Some(s) => CachedImage::Rows(RefCell::new(s)),
            None if sources.len() == 1 => {
                let (size, pixels) = document_raster_plane(path, space, authored, None)?;
                CachedImage::Legacy(size, pixels)
            }
            None => return Ok(None),
        };
        layers.insert(asset.to_owned(), image);
    }
    Ok(Some(Cache {
        layers,
        stamp: RefCell::default(),
    }))
}
pub(super) fn finish(cache: Cache) -> Result<()> {
    for image in cache.layers.into_values() {
        if let CachedImage::Rows(rows) = image {
            rows.into_inner().finish()?;
        }
    }
    Ok(())
}

/// Pixel checkpoints live on the original 4096 grid, even after a board
/// grows. Preserve every old sample in its exact 2x2 output footprint. Read
/// only the source footprint, accounting for odd offsets and inverted rows.
pub(in crate::document_raster) fn checkpoint(
    canvas: &Canvas<'_>,
    id: &Value,
) -> Result<Vec<Pixel>> {
    let [side, resolution, left, bottom] = canvas.grid;
    let path = canvas.asset(id)?;
    if resolution != 2 * EDITING_SIDE {
        return Ok(
            document_raster_plane(path, canvas.space, false, Some((side, canvas.window)))?.1,
        );
    }
    let top = resolution - bottom - side;
    let x = left / 2;
    let y = top / 2;
    let width = (left + side).div_ceil(2) - x;
    let height = (top + side).div_ceil(2) - y;
    let rect = [x, y, width, height];
    let expected = [EDITING_SIDE; 2];
    let source = match canvas.image_cache.and_then(|cache| cache.get(id.as_str()?)) {
        Some(CachedImage::Rows(rows)) if rows.borrow().size == expected => {
            rows.borrow_mut().crop(rect)?
        }
        Some(CachedImage::Legacy(size, pixels)) if *size == expected => pixels
            .chunks_exact(EDITING_SIDE)
            .skip(y)
            .take(height)
            .flat_map(|row| row[x..x + width].iter().copied())
            .collect(),
        None => {
            let png = crate::document_png::open_raster(path)?;
            if [png.info().width as usize, png.info().height as usize] != expected {
                return Err("像素快照的尺寸与画布不一致".into());
            }
            crate::document_png::placed_image_pixels(png, canvas.space, false, rect)?
        }
        _ => return Err("像素快照的尺寸与画布不一致".into()),
    };
    let mut out = Vec::new();
    out.try_reserve_exact(side * side)?;
    for row in (top..top + side).rev() {
        let start = (row / 2 - y) * width;
        out.extend((left..left + side).map(|col| source[start + col / 2 - x]));
    }
    Ok(out)
}

/// One output tile can cover a full minified, projectively warped image.
/// Bin its exact inverse coordinates by 512² input blocks. Only request the
/// occupied rectangle plus the second bilinear tap within each block.
pub(in crate::document_raster) fn draw_warped(
    source: &mut Source,
    grid: [usize; 4],
    placement: [f64; 6],
    warp: &AuthoredWarp,
    paint: &mut LayerPaint<'_>,
) -> Result<()> {
    use crate::sampling::{bilinear_taps, sample_axis, visit_image_warp};
    const BLOCK: usize = 512;
    let [width, height] = source.size;
    let columns = width.div_ceil(BLOCK);
    // Source axes are bounded by 8192, tile IDs by 2048². Keep the exact
    // subpixel weights so the inverse map and floor run only once per tap.
    struct Tap {
        id: u32,
        x: u16,
        y: u16,
        dx: f64,
        dy: f64,
    }
    // The projected area of each source block is highly variable. Use
    // equal-sized chunks so a growing block never copies or doubles a
    // multi-megabyte allocation, and the next tile can reuse those pages.
    const CHUNK: usize = 2048;
    let mut bins: Vec<_> = (0..columns * height.div_ceil(BLOCK))
        .map(|_| ([width, height, 0, 0], Vec::<Vec<Tap>>::new()))
        .collect();
    visit_image_warp(grid, placement, warp, source.size, |id, u, v| {
        let (x, x1, dx) = sample_axis(u, width);
        let (y, y1, dy) = sample_axis(v, height);
        let ([left, top, right, bottom], taps) = &mut bins[(y / BLOCK) * columns + x / BLOCK];
        *left = (*left).min(x);
        *top = (*top).min(y);
        *right = (*right).max(x1);
        *bottom = (*bottom).max(y1);
        if taps.last().is_none_or(|v| v.len() == CHUNK) {
            taps.push(Vec::with_capacity(CHUNK));
        }
        taps.last_mut().unwrap().push(Tap {
            id: id as u32,
            x: x as u16,
            y: y as u16,
            dx,
            dy,
        });
    })?;
    let mut batch = Vec::with_capacity(8192);
    let mut pixels = Vec::new();
    pixels.try_reserve_exact((BLOCK + 1).min(width) * (BLOCK + 1).min(height))?;
    for ([left, top, right, bottom], taps) in bins {
        if taps.is_empty() {
            continue;
        }
        let stride = right - left + 1;
        source.crop_into([left, top, stride, bottom - top + 1], &mut pixels)?;
        let read = |x: usize, y: usize| pixels[(y - top) * stride + x - left];
        for Tap { id, x, y, dx, dy } in taps.into_iter().flatten() {
            let (x, y) = (usize::from(x), usize::from(y));
            let (x1, y1) = ((x + 1).min(right), (y + 1).min(bottom));
            let (sample, keep) =
                bilinear_taps([read(x, y), read(x1, y), read(x, y1), read(x1, y1)], dx, dy);
            if keep {
                batch.push((id as usize, sample));
                if batch.len() == batch.capacity() {
                    paint.draw(batch.iter().copied());
                    batch.clear();
                }
            }
        }
    }
    if !batch.is_empty() {
        paint.draw(batch.iter().copied());
    }
    Ok(())
}

// A postage-stamp-sized copy of an 8K image can fit in a single output
// tile. Split the output until its *input* footprint also fits in 16 MiB.
// Keep the affine transform and sample coordinates unchanged at every split.
pub(in crate::document_raster) const MAX_FLOAT_PIXELS: usize = 1024 * 1024;
pub(in crate::document_raster) fn draw_minified(
    source: &mut Source,
    matrix: [f64; 6],
    side: usize,
    window @ [l, t, r, b]: [usize; 4],
    paint: &mut LayerPaint<'_>,
) -> Result<()> {
    let rect @ [x, y, w, h] = crate::sampling::affine_window_footprint(source.size, matrix, window);
    if w * h > MAX_FLOAT_PIXELS {
        if r - l <= 1 && b - t <= 1 {
            return Err("置入图像变换无效".into());
        }
        let (first, second) = if r - l >= b - t {
            let m = (r + l) / 2;
            ([l, t, m, b], [m, t, r, b])
        } else {
            let m = (b + t) / 2;
            ([l, t, r, m], [l, m, r, b])
        };
        draw_minified(source, matrix, side, first, paint)?;
        draw_minified(source, matrix, side, second, paint)?;
    } else {
        let pixels = source.crop(rect)?;
        Canvas::draw_image_bands(
            paint,
            source.size,
            &pixels,
            [x, y, w],
            matrix,
            side,
            l..r,
            [side - b, side - t],
        );
    }
    Ok(())
}

// At exact 1:1 pixel centers Canvas::image does not need the second tap.
// Exclude that tap to keep a 1024² tile on the direct row-copy path.
pub(in crate::document_raster) fn footprint(
    size: [usize; 2],
    matrix @ [a, b, x, d, e, y]: [f64; 6],
    side: usize,
) -> [usize; 4] {
    if [a, b, d, e] != [1., 0., 0., 1.] || x.fract() != 0. || y.fract() != 0. {
        return affine_footprint(size, matrix, side);
    }
    let clip = |offset: f64, len: usize| {
        let start = offset.clamp(0., len as f64) as usize;
        let end = (offset + side as f64).clamp(0., len as f64) as usize;
        (start, end - start)
    };
    let (x, w) = clip(x, size[0]);
    let (y, h) = clip(y, size[1]);
    [x, y, w, h]
}

#[cfg(test)]
mod tests {
    use super::*;
    fn target(pixels: &mut [Pixel]) -> LayerPaint<'_> {
        LayerPaint {
            channel: None,
            target: pixels,
            measure: None,
            touched: None,
            options: TileBlend::drawing(1., NORMAL, false, None),
            mask: None,
            store: false,
            gates: None,
            local: false,
            picked: 0.,
        }
    }
    #[test]
    fn minified_windows_match_full_bilinear_samples() -> Result<()> {
        let path =
            std::env::temp_dir().join(format!("arachne-minify-{}.png", uuid::Uuid::new_v4()));
        let len = 1171;
        let pixels = (0..len * len * 4)
            .map(|i| (i * 101 + i / 11) as u8)
            .collect::<Vec<_>>();
        {
            let mut png = png::Encoder::new(std::fs::File::create_new(&path)?, len, len);
            png.set_color(png::ColorType::Rgba);
            png.write_header()?.write_image_data(&pixels)?;
        }
        let (size, full) = document_raster_plane(&path, "srgb", false, None)?;
        let side = 49;
        for matrix in [
            [26.04, 0., -32.1, 0., 24.51, -5.13],
            [17.31, 11.7, -121.66, -11.7, 17.31, 382.64],
        ] {
            let mut expected = vec![[0.; 4]; side * side];
            Canvas::draw_image_bands(
                &mut target(&mut expected),
                size,
                &full,
                [0, 0, size[0]],
                matrix,
                side,
                0..side,
                [0, side],
            );
            assert!(expected.iter().any(|p| p[3] > 0.));
            let mut actual = vec![[0.; 4]; side * side];
            let mut source = Source::open(&path, "srgb", false, Some(1.), 8 << 20)?.unwrap();
            let rect = footprint(size, matrix, side);
            assert!(rect[2] * rect[3] > MAX_FLOAT_PIXELS);
            source.prepare(rect)?;
            draw_minified(
                &mut source,
                matrix,
                side,
                [0, 0, side, side],
                &mut target(&mut actual),
            )?;
            source.finish()?;
            assert!(actual == expected);
        }
        std::fs::remove_file(path)?;
        Ok(())
    }
}
