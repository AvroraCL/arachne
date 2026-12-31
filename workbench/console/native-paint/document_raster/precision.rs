// High resolution documents keep the editable stroke coordinates and rasterize
// directly at the delivery density. No 8-bit staging image for 16-bit PNGs.
use super::*;
pub(crate) mod leaf;
pub(super) mod sources;
mod tiles;
mod reconstruction;
use reconstruction::LinearRegion;
use crate::document_png::{document_png_info, working_png_tags};
use crate::document_exr::ExrOutput;
use crate::document_proof::{ProfileOutput, Proof};
use crate::icc::{profile, profile_bytes};
use crate::transfer::gray_space;
use lcms2::{Flags, Intent, PixelFormat, Transform};
use std::io::Write;

struct Encoder {
    linear_exr: bool,
    transfer: WorkingTransfer,
    gray: bool,
    wide: bool,
}
impl Encoder {
    fn row<const N: usize>(&self, source: &[Pixel], out: &mut [[u8; N]]) {
        // Equal premultiplied samples quantize identically. Linear EXR
        // bypasses this shortcut to preserve all four f32 bit patterns.
        for (pixels, dst) in source.chunks(32).zip(out.chunks_mut(32)) {
            if pixels[0] == pixels[pixels.len() - 1]
                && pixels.iter().all(|&p| p == pixels[0])
            {
                let mut sample = [0; N];
                self.store(pixels[0], &mut sample);
                dst.fill(sample);
            } else {
                for (&pixel, sample) in pixels.iter().zip(dst) {
                    self.store(pixel, sample);
                }
            }
        }
    }

    fn samples(&self, source: &[Pixel], bpp: usize, out: &mut [u8]) {
        match bpp {
            2 => self.row(source, out.as_chunks_mut::<2>().0),
            4 => self.row(source, out.as_chunks_mut::<4>().0),
            8 => self.row(source, out.as_chunks_mut::<8>().0),
            _ => {
                for (&pixel, sample) in source.iter().zip(out.chunks_exact_mut(bpp)) {
                    self.store(pixel, sample);
                }
            }
        }
    }

    // The tile is composited before conversion. Split only the delivery
    // strip, while its ICC transform and PNG writer stay on the caller.
    fn write_tile(
        &self,
        pixels: &[Pixel],
        [side, left, top]: [usize; 3],
        rows: &mut [u8],
        [width, offset, cols]: [usize; 3],
        bpp: usize,
    ) {
        let stride = width * bpp;
        let count = rows.len() / stride;
        let write = |first: usize, band: &mut [u8]| {
            for (j, row) in band.chunks_exact_mut(stride).enumerate() {
                let src = (side - 1 - (top + first + j)) * side + left;
                let dst = &mut row[offset * bpp..][..cols * bpp];
                self.samples(&pixels[src..src + cols], bpp, dst);
            }
        };
        let budget = (cols * count / (128 * 1024)).min(4);
        if budget < 2 {
            return write(0, rows);
        }
        let workers = crate::pixel_bands::worker_count(budget.min(crate::pixel_bands::bake_limit()));
        if workers == 1 {
            return write(0, rows);
        }
        let height = count.div_ceil(workers);
        let mut bands: Vec<_> = rows.chunks_mut(height * stride).collect();
        crate::pixel_bands::for_each_task(&mut bands, workers, |i, band| write(i * height, band));
    }

    fn store(&self, px: Pixel, out: &mut [u8]) {
        if self.linear_exr {
            out.copy_from_slice(px.map(f32::to_ne_bytes).as_flattened());
            return;
        }
        let a = px[3].clamp(0., 1.);
        if a == 0. {
            out.fill(0);
            return;
        }
        let [r, g, b] = self.transfer.encode([px[0] / a, px[1] / a, px[2] / a]);
        let channels = if self.gray {
            [r, a, 0., 0.]
        } else {
            [r, g, b, a]
        };
        if self.wide {
            for (bytes, v) in out.chunks_exact_mut(2).zip(channels) {
                bytes.copy_from_slice(
                    &((f64::from(v.clamp(0., 1.)) * 65535.).round() as u16).to_be_bytes(),
                );
            }
        } else {
            for (byte, v) in out.iter_mut().zip(channels) {
                *byte = (v.clamp(0., 1.) * 255.).round() as u8
            }
        }
    }
}

// Native detail is a 1:1 crop. Match the PNG encoder, including half-way
// alpha rounding, and only keep one output row for the preview stream.
pub(super) fn write_detail(
    pixels: &[Pixel], side: usize, frame: &PreviewFrame, working: &str, mut out: impl Write,
) -> Result<()> {
    if frame.resize {
        return Err("原生预览需按原始像素对齐".into());
    }
    let [width, height] = frame.target;
    let [left, top] = frame.origin;
    let encoder = Encoder { transfer: WorkingTransfer::new(working), gray: false, wide: false, linear_exr: false };
    let mut row = vec![[0u8; 4]; width];
    let mut previous = [0.0; 4];
    let mut sample = [0u8; 4];
    for y in top..top + height {
        let first = (side - 1 - y) * side + left;
        for (&pixel, target) in pixels[first..first + width].iter().zip(&mut row) {
            if pixel != previous {
                encoder.store(pixel, &mut sample);
                previous = pixel;
            }
            *target = sample;
        }
        out.write_all(row.as_flattened())?;
    }
    Ok(())
}

// Precision rows already contain big-endian PNG samples. Convert directly
// between those layouts, keeping the original alpha and all 16 bits.
fn png_format(gray: bool) -> PixelFormat {
    match (gray, cfg!(target_endian = "little")) {
        (true, true) => PixelFormat::GRAYA_16_SE,
        (true, false) => PixelFormat::GRAYA_16,
        (false, true) => PixelFormat::RGBA_16_SE,
        (false, false) => PixelFormat::RGBA_16,
    }
}

pub(crate) fn write_png(
    input: &DocumentInput,
    wide: bool,
    target: Option<&str>,
    out: impl Write,
) -> Result<bool> {
    // Explicit 8-bit delivery in the original profile goes through the
    // legacy framed encoder. Keep its ties-to-even quantization.
    if !wide && target.is_some_and(|target| {
        input.embedded_documents.get(&input.image_document_id)
            .is_none_or(|doc| doc["colorSpace"].as_str().unwrap_or("srgb") == target)
    }) {
        return Ok(false);
    }
    write_png_region(input, wide, target, None, out)
}

// Deliver only a leaf's occupied rectangle without moving the canvas or the
// tile lattice. Re-basing affine sampling can change edge pixels by one LSB.
pub(crate) fn write_png_region(
    input: &DocumentInput,
    wide: bool,
    target: Option<&str>,
    region: Option<[usize; 4]>,
    out: impl Write,
) -> Result<bool> {
    write_output(input, wide, target, region, Delivery::Png, out)
}

pub(crate) fn write_channel(input: &DocumentInput, channel: usize, out: impl Write) -> Result<bool> {
    write_output(input, false, None, None, Delivery::Channel(channel), out)
}

pub(crate) fn write_exr(input: &DocumentInput, exr: &ExrOutput, path: &std::path::Path) -> Result<()> {
    if !write_output(input, true, None, None, Delivery::Exr(exr, path), std::io::sink())? {
        return Err("无法以原生精度导出 OpenEXR".into());
    }
    Ok(())
}

pub(crate) fn write_profile(
    input: &DocumentInput, profile: &ProfileOutput, proof: Option<&Proof>, out: impl Write,
) -> Result<bool> {
    write_output(input, false, None, None, Delivery::Profile(profile, proof), out)
}

enum Delivery<'a> {
    Png,
    Channel(usize),
    Exr(&'a ExrOutput, &'a std::path::Path),
    Placed(&'a mut Vec<Pixel>),
    Texture { pixels: &'a mut Vec<Pixel>, size: [usize; 2], density: usize },
    Clipboard(&'a Selection),
    Profile(&'a ProfileOutput, Option<&'a Proof>),
}

// Resized boards have an output lattice independent of the authored grid.
// Keep the export frame intact and crop after its reconstruction filter.
pub(crate) fn write_board_clipboard(
    input: &DocumentInput, crop: [usize; 4], rect: [f64; 4], shape: SelectionShape,
    wide: bool, mut out: impl Write,
) -> Result<()> {
    let raw = input.embedded_documents.get(&input.image_document_id).ok_or("缺少图像文档")?;
    let ([bw, bh], [x, y, w, h]) = Document::deserialize(raw)?.canvas()?;
    let [left, top, width, height] = crop;
    if width == 0 || height == 0 || width > bw || height > bh || left > bw - width || top > bh - height {
        return Err("选区内没有可复制的像素".into());
    }
    let du = w / (bw * EDITING_SIDE) as f64;
    let dv = h / (bh * EDITING_SIDE) as f64;
    let origin = [x / EDITING_SIDE as f64 + left as f64 * du, y / EDITING_SIDE as f64 + top as f64 * dv];
    let native = bw.max(bh) > EDITING_SIDE;
    let side = if native { EDITING_SIDE * 2 } else { EDITING_SIDE };
    let weighted = if shape.coverage.is_some() || shape.feather > 0.0 {
        Some(clipboard_selection(side, rect, &shape, &input.assets)?)
    } else {
        None
    };
    let mask = shape.board_window([width, height], origin, [du, dv], weighted.as_ref().map(|m| (side, m)))?;
    if wide || native {
        if !write_output(input, wide, None, Some(crop), Delivery::Clipboard(&mask), &mut out)? {
            return Err("无法以原生精度复制选区".into());
        }
        return Ok(());
    }
    render_document(
        &input.image_document_id, &input.embedded_documents, &input.assets, OutputFrame::Canvas,
        |pixels, side, frame, space| {
            crate::framed_document::write_clipboard(pixels, side, frame, space, &mask, crop, &mut out)?;
            Ok(())
        },
    )
}

pub(crate) fn write_clipboard(
    input: &mut DocumentInput, side: usize, crop: [usize; 4], mask: &Selection, wide: bool,
    out: impl Write,
) -> Result<()> {
    // Clipboard rectangles (including feather margins) are in full-grid
    // coordinates. Only the request snapshot is rebased, never the project.
    let board = input.embedded_documents.get_mut(&input.image_document_id)
        .and_then(Value::as_object_mut).ok_or("缺少图像文档")?;
    board.insert("width".into(), side.into());
    board.insert("height".into(), side.into());
    board.remove("frame");
    if !write_output(input, wide, None, Some(crop), Delivery::Clipboard(mask), out)? {
        return Err("无法以原生精度复制选区".into());
    }
    Ok(())
}

// The packed samples are straight-alpha PNG bytes. Apply the selection
// once, at its native density, to the last sample of each RGBA or gray pixel.
fn mask_clipboard_rows(
    rows: &mut [u8], y: usize, width: usize, bpp: usize, wide: bool, mask: &Selection,
) -> bool {
    let mut visible = false;
    let [left, _, _, top] = mask.window();
    for (row, line) in rows.chunks_exact_mut(width * bpp).enumerate() {
        for (col, pixel) in line.chunks_exact_mut(bpp).enumerate() {
            let coverage = mask.coverage(left + col, top - 1 - y - row);
            let alpha = if wide {
                u16::from_be_bytes([pixel[bpp - 2], pixel[bpp - 1]])
            } else {
                pixel[bpp - 1] as u16
            };
            let value = (alpha as f32 * coverage).round() as u16;
            if value == 0 {
                pixel.fill(0);
            } else {
                visible = true;
                if wide {
                    pixel[bpp - 2..].copy_from_slice(&value.to_be_bytes());
                } else {
                    pixel[bpp - 1] = value as u8;
                }
            }
        }
    }
    visible
}

fn write_output(
    input: &DocumentInput, wide: bool, target: Option<&str>, region: Option<[usize; 4]>,
    delivery: Delivery<'_>, out: impl Write,
) -> Result<bool> {
    let mut renderer = embedded::Renderer::new(&input.embedded_documents, &input.assets);
    let raw = renderer.prepare_document(&input.image_document_id)?;
    let _paths = pixels::export_paths();
    write_prepared(&mut renderer, raw, wide, target, region, delivery, out)
}

// A linked document already belongs to the renderer's dependency graph.
// Reuse the native tile planner and the same premultiplied rows as EXR.
pub(super) fn placed<'a>(
    renderer: &mut embedded::Renderer<'a>, raw: &'a Value,
) -> Result<Vec<Pixel>> {
    let mut pixels = Vec::new();
    write_prepared(renderer, raw, true, None, None, Delivery::Placed(&mut pixels), std::io::sink())?;
    Ok(pixels)
}

// A square proxy can miss a strip between two sample centers entirely.
// Composite the authored frame in native tiles first, then filter just that
// rectangle. A texture preview must never fall back to a full 8K composite.
pub(super) fn narrow_texture<'a>(
    renderer: &mut embedded::Renderer<'a>, raw: &'a Value, limit: usize,
) -> Result<Option<Raster>> {
    let document = Document::deserialize(raw)?;
    let (dimensions, bounds) = document.canvas()?;
    let (target, resolution) = texture_sample(dimensions, bounds, limit);
    if bounds[2].min(bounds[3]) * resolution as f64 >= EDITING_SIDE as f64 {
        return Ok(None);
    }
    let density = if dimensions.iter().any(|&n| n > EDITING_SIDE)
        || bounds.iter().any(|v| v.fract() != 0.) { 2 } else { 1 };
    let [_, _, w, h] = bounds.map(|v| v * density as f64);
    if w.min(h) < 1. || w.min(h) > 64. || w.max(h) > (EDITING_SIDE * density) as f64 {
        return Ok(None);
    }
    let size @ [width, height] = [w as usize, h as usize];
    let mut strip = Vec::new();
    let delivery = Delivery::Texture { pixels: &mut strip, size, density };
    if !write_prepared(renderer, raw, true, None, None, delivery, std::io::sink())? {
        return Ok(None);
    }
    let color = crate::color_pixels::ColorEncoding::working(document.color_space);
    let pixels = crate::bicubic_resize::bicubic_rgba_rows(
        |y, row| color.write(&strip[y * width..][..width], row, |out, rgba| *out = rgba),
        size, target, [0., 0., width as f32, height as f32],
    );
    Ok(Some(Raster { size: target, pixels }))
}

fn write_prepared<'a>(
    renderer: &mut embedded::Renderer<'a>, raw: &'a Value, wide: bool, target: Option<&str>,
    region: Option<[usize; 4]>, delivery: Delivery<'_>, mut out: impl Write,
) -> Result<bool> {
    let channel = if let Delivery::Channel(index) = delivery { Some(index) } else { None };
    let linear_exr = matches!(delivery, Delivery::Exr(..) | Delivery::Placed(..) | Delivery::Texture { .. });
    let profiled = matches!(delivery, Delivery::Profile(..));
    let document = Document::deserialize(raw)?;
    let (size, bounds) = document.canvas()?;
    let ([bw, bh], density) = match &delivery {
        Delivery::Texture { size, density, .. } => (*size, *density),
        _ => (size, if size[0].max(size[1]) > EDITING_SIDE { 2 } else { 1 }),
    };
    // The ordinary 8-bit exporter already handles small windows. Keep its
    // custom-profile and isolated-layer paths, including any explicit crop.
    let editing_png = !wide && bw.max(bh) <= EDITING_SIDE;
    if editing_png && (bw.max(bh) <= 2048 || target.is_some() || region.is_some()) {
        return Ok(false);
    }
    let [ox, oy, w, h] = region.unwrap_or([0, 0, bw, bh]);
    if w == 0 || h == 0 || w > bw || h > bh || ox > bw - w || oy > bh - h {
        return Err("图层输出范围无效".into());
    }
    let layers = embedded::layers(raw)?;
    let prepared = prepare_layers(layers, document.color_space)?;
    let space = document.color_space;
    let gray = gray_space(space);
    let encoder = Encoder {
        linear_exr,
        transfer: WorkingTransfer::new(space),
        gray,
        wide,
    };
    let target = target.unwrap_or(space);
    let target_gray = gray_space(target);
    // Converted 8-bit copies used to materialize a complete floating-point
    // canvas before write_frame_png. Keep its quantizer, ICC transform and
    // adaptive filter, but transform complete rows directly in the tile band.
    let convert_bytes = !wide && target != space;
    if convert_bytes && (gray || target_gray) {
        return Ok(false);
    }
    let conversion: Option<Transform<u8, u8>> = if wide && target != space {
        Some(Transform::new_flags(
            &profile(profile_bytes(space)?)?,
            png_format(gray),
            &profile(profile_bytes(target)?)?,
            png_format(target_gray),
            Intent::RelativeColorimetric,
            Flags::COPY_ALPHA,
        )?)
    } else {
        None
    };
    let bpp = if linear_exr { 16 } else if profiled { 4 } else if channel.is_some() { 1 } else {
        (if wide { 2 } else { 1 }) * (if gray { 2 } else { 4 })
    };
    let [x, y, width, height] = bounds.map(|v| v * density as f64);
    let indices: Vec<_> = crate::document_stack::drawn_layers(&prepared).collect();
    let drawn = indices.iter().map(|&index| &layers[index]);
    let sources: Vec<_> = drawn.clone()
        .filter(|l| (l["kind"] == "image" && l["asset"].is_string())
            || (density == 2 && l["kind"] == "pixel" && l["raster"].is_string()))
        .collect();
    const PROBE: usize = 512;
    // A tile writes only its center. Evaluate the full neighborhood required
    // by masks and styles, in native pixels, and reuse the scratch plane.
    let active = indices.iter().copied().zip(drawn.clone());
    let halo = padded_window_at([0, 0, PROBE / density], active, &prepared, density, WindowPurpose::Export)
        .map(|window| ((window.bounds[2] * density - PROBE) / 2, window.max_side));
    // Legacy 4K transforms used full rows. A fractional box blur is
    // mathematically local, but re-starting its prefix sum can change the
    // unassociated RGB of pixels whose alpha rounds to zero in a PNG.
    let use_editing_color = editing_png || convert_bytes || channel.is_some() || profiled;
    let preserve_blur_rows = (density == 1 || use_editing_color) && drawn.clone().any(|l| matches!(
        l["adjustment"]["type"].as_str(), Some("gaussianBlur" | "unsharpMask")
    ));
    if use_editing_color && preserve_blur_rows {
        return Ok(false);
    }
    let local = width == bw as f64
        && height == bh as f64
        && x.fract() == 0.
        && y.fract() == 0.
        && drawn.clone().all(|l| {
            (density == 2 || l["raster"].is_null())
                && (!preserve_blur_rows || !pixel_strokes(l).iter().any(|s| s.get("transformUV").is_some()))
                // Smooth mesh inversions retain a cell hint within each band;
                // a changed tile boundary could alter their chosen solution.
                && (l["warp"].is_null() || (l["kind"] == "image" && l["asset"].is_string()
                    && matches!(l["warp"]["mode"].as_str(), Some("perspective" | "distort" | "skew" | "mesh"))))
                && l["edgeDecontaminate"].is_null()
        })
        && x >= 0. && y >= 0.
        && x + width <= (EDITING_SIDE * density) as f64
        && y + height <= (EDITING_SIDE * density) as f64;
    let res = EDITING_SIDE * density;
    let tiles = if let Some((pad, limit)) = halo.filter(|(pad, _)| local && PROBE + 2 * pad <= 2048) {
        let mut tile = tiles::core_size(
            crate::capacity::memory_mib(),
            [bw, bh],
            bw * bpp,
            pad,
            !sources.is_empty(),
            pad != 0 || drawn.len() > 1,
        );
        while tile > PROBE && tile + 2 * pad > limit {
            tile /= 2;
        }
        let side = tile + 2 * pad;
        // Large, almost-square boards without placed images are faster
        // with the original single pass. Count partial tiles and overlap
        // as real work. Placed images benefit from row decoding even on
        // full 4K boards, so retain tiling there.
        if editing_png && channel.is_none() && sources.is_empty()
            && w.div_ceil(tile) * h.div_ceil(tile) * side * side > EDITING_SIDE * EDITING_SIDE / 2
        {
            return Ok(false);
        }
        sources::prepare(&sources, renderer.assets, space, res, side)?
            .map(|cache| (tile, pad, side, cache))
    } else {
        None
    };
    // Decide on the fallback before writing a PNG header. Editing PNGs
    // round ties to even, unlike high-resolution output. Reuse the original
    // quantizer and adaptive filter so saved bytes stay identical.
    if tiles.is_none() && (use_editing_color || matches!(delivery, Delivery::Texture { .. })) {
        return Ok(false);
    }
    let editing_color = use_editing_color.then(|| crate::color_pixels::ColorEncoding::working(space));
    let output_icc = if convert_bytes {
        Some((profile_bytes(space)?, profile_bytes(target)?))
    } else {
        None
    };
    let compose_to = |mut placed: Option<&mut Vec<Pixel>>,
                      write_rows: &mut dyn FnMut(&[u8]) -> std::io::Result<()>| -> Result<()> {
        if let Some((tile, pad, side, cached)) = tiles {
            let start = |pos: usize| pos.saturating_sub(pad).min(res - side);
            let masks = std::cell::RefCell::new(crate::feather_mask::BitmapCache::new());
            let mut canvas = Canvas {
                native_preview: false,
                image_cache: Some(&cached),
                mask_cache: Some(&masks),
                tile_cache: None,
                grid: [side, res, 0, 0],
                window: None,
                space,
                transfer: WorkingTransfer::new(space),
                assets: renderer.assets,
                embedded: renderer.prepare(drawn, space)?,
            };
            let mut scratch = DrawingScratch::anonymous(side * side)?;
            // Linked rasters already own all their rows. Avoid allocating an
            // additional full-width strip of 32-bit samples for every nesting level.
            let mut rows = if let Some(pixels) = &mut placed {
                pixels.try_reserve_exact(w * h)?;
                pixels.resize(w * h, [0.; 4]);
                Vec::new()
            } else {
                vec![0; tile.min(h) * w * bpp]
            };
            for row in (oy / tile * tile..oy + h).step_by(tile) {
                let first_y = row.max(oy);
                let n = (row + tile).min(oy + h) - first_y;
                let top = start(y as usize + row);
                for col in (ox / tile * tile..ox + w).step_by(tile) {
                    let first_x = col.max(ox);
                    let cols = (col + tile).min(ox + w) - first_x;
                    let left = start(x as usize + col);
                    canvas.grid = [side, res, left, res - top - side];
                    let pixels = scratch.pixels();
                    pixels.fill([0.; 4]);
                    canvas.composite(layers, &prepared, pixels)?;
                    if placed.is_none() && editing_color.is_none() {
                        encoder.write_tile(
                            pixels, [side, x as usize + first_x - left, y as usize + first_y - top],
                            &mut rows[..n * w * bpp], [w, first_x - ox, cols], bpp,
                        );
                        continue;
                    }
                    for j in 0..n {
                        let src = (side - 1 - (y as usize + first_y + j - top)) * side
                            + (x as usize + first_x - left);
                        if let Some(output) = &mut placed {
                            let dst = (first_y + j) * w + first_x;
                            output[dst..dst + cols].copy_from_slice(&pixels[src..src + cols]);
                            continue;
                        }
                        let dst = (j * w + first_x - ox) * bpp;
                        let output = &mut rows[dst..dst + bpp * cols];
                        if let Some(color) = &editing_color {
                            let row = &pixels[src..src + cols];
                            if let Some(channel) = channel {
                                color.write(row, output, |out, rgba| *out = rgba[channel]);
                            } else if gray && !profiled {
                                color.write(row, output.as_chunks_mut::<2>().0,
                                    |out, [v, _, _, a]| *out = [v, a]);
                            } else {
                                color.write(row, output.as_chunks_mut::<4>().0,
                                    |out, rgba| *out = rgba);
                            }
                        }
                    }
                }
                if placed.is_some() {
                    continue;
                }
                let band = &mut rows[..n * w * bpp];
                if let Some((source, target)) = output_icc {
                    // Borrow the cached transform only after compositing. An
                    // image inside a tile may use the same ICC cache itself.
                    crate::icc_pixels::with_rgba_conversion(source, target, w, |convert| {
                        for row in band.as_chunks_mut::<4>().0.chunks_exact_mut(w) {
                            convert(row);
                        }
                    })?;
                }
                write_rows(band)?;
            }
            sources::finish(cached)?;
        } else {
            // Global effects, resampling and unprojected transforms need the complete canvas.
            render(
                renderer,
                raw,
                OutputFrame::Canvas,
                |px, side, frame, _| {
                    let sample = LinearRegion::new(frame, [ox, oy, w, h]);
                    let [x, y, _, _] = sample.bounds();
                    let origin = [frame.origin[0] + x, frame.origin[1] + y];
                    if let Some(pixels) = &mut placed {
                        pixels.try_reserve_exact(w * h)?;
                        sample.encode(px, side, origin, &encoder, bpp, |rows| {
                            pixels.extend(rows.as_chunks::<16>().0.iter().map(|pixel|
                                std::array::from_fn(|i| f32::from_ne_bytes(pixel.as_chunks::<4>().0[i]))));
                            Ok(())
                        })?;
                    } else {
                        sample.encode(px, side, origin, &encoder, bpp, &mut *write_rows)?;
                    }
                    Ok(())
                },
            )?;
        }
        Ok(())
    };
    if let Delivery::Placed(pixels) | Delivery::Texture { pixels, .. } = delivery {
        compose_to(Some(pixels), &mut |_| Ok(()))?;
        return Ok(true);
    }
    let compose = |rows: &mut dyn FnMut(&[u8]) -> std::io::Result<()>| compose_to(None, rows);
    if let Delivery::Profile(profile, proof) = delivery {
        profile.write_bands([w, h], space, proof, &mut out, |sink| {
            compose(&mut |rows| sink(rows.as_chunks::<4>().0))
        })?;
        return Ok(true);
    }
    if let Delivery::Exr(exr, path) = delivery {
        exr.write_linear(path, [w, h], compose)?;
        return Ok(true);
    }
    if channel.is_some() {
        // Keep the one-channel scanline ordering and original PNG encoder.
        // No full RGBA frame or 8K floating-point workspace is retained.
        let mut plane = Vec::with_capacity(w * h);
        compose(&mut |rows| plane.write_all(rows))?;
        crate::framed_document::write_channel_png(&plane, [w, h], out)?;
        return Ok(true);
    }
    let channels = if target_gray {
        png::ColorType::GrayscaleAlpha
    } else {
        png::ColorType::Rgba
    };
    let (tag, profile) = working_png_tags(target);
    let mut info = document_png_info(w as u32, h as u32, channels, tag, profile);
    if wide {
        info.bit_depth = png::BitDepth::Sixteen;
    }
    let mut png = png::Encoder::with_info(out, info)?;
    png.set_filter(if editing_png || convert_bytes { png::Filter::Adaptive } else { png::Filter::Sub });
    png.set_deflate_compression(png::DeflateCompression::Level(3));
    let mut writer = png.write_header()?;
    let mut stream = writer.stream_writer()?;
    let mut converted = Vec::new();
    let mut clipboard_rows = 0;
    let mut visible = false;
    let mut write_rows = |rows: &[u8]| -> std::io::Result<()> {
        if let Delivery::Clipboard(mask) = delivery {
            for row in rows.chunks_exact(w * bpp) {
                converted.clear();
                converted.extend_from_slice(row);
                visible |= mask_clipboard_rows(&mut converted, clipboard_rows, w, bpp, wide, mask);
                stream.write_all(&converted)?;
                clipboard_rows += 1;
            }
            return Ok(());
        }
        if let Some(transform) = &conversion {
            converted.resize(w * if target_gray { 4 } else { 8 }, 0);
            for row in rows.chunks_exact(w * bpp) {
                transform.transform_pixels(row, &mut converted);
                stream.write_all(&converted)?;
            }
            Ok(())
        } else {
            stream.write_all(rows)
        }
    };
    compose(&mut write_rows)?;
    stream.finish()?;
    writer.finish()?;
    if matches!(delivery, Delivery::Clipboard(_)) && !visible {
        return Err("选区内没有可复制的像素".into());
    }
    Ok(true)
}

// Explicit samples only. Zoom previews must never trigger a full composition.
pub(crate) fn sample(input: &DocumentInput, region: [usize; 4], mut out: impl Write) -> Result<()> {
    // Resized editing boards use the framed PNG's byte bicubic filter.
    // The high-resolution encoder below instead interpolates linear colors.
    if let Some(board) = input.embedded_documents.get(&input.image_document_id) {
        let ([w, h], _) = drawing_canvas(board)?;
        if w.max(h) <= EDITING_SIDE {
            let (pixels, _) = sample_document(input, region)?;
            out.write_all(b"N")?;
            return Ok(out.write_all(pixels.as_flattened())?);
        }
    }
    detail::render_probe(input, region,
        |frame| {
            let sample = LinearRegion::new(frame, region);
            Ok((sample.bounds(), sample))
        },
        |pixels, side, frame, space, sample| {
            let encoder = Encoder {
                linear_exr: false,
                transfer: WorkingTransfer::new(space),
                gray: false,
                wide: false,
            };
            out.write_all(b"N")?;
            sample.encode(pixels, side, frame.origin, &encoder, 4, |row| out.write_all(row))
        },
    )?;
    Ok(())
}

#[cfg(test)]
mod texture_tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn native_tiles_match_per_pixel_conversion_across_crop_edges() {
        let (side, left, top, cols, height) = (531, 7, 11, 515, 513);
        let (width, offset) = (541, 13);
        let pixels: Vec<Pixel> = (0..side * side)
            .map(|i| {
                let x = i % side;
                let alpha = (i / side % 17) as f32 / 16.;
                let f = (i % 257) as f32 / 256.;
                match x {
                    0..=98 => [if i % 2 == 0 { -0.0 } else { 0. }, 0.3, 0.1, alpha],
                    99..=130 if x != 109 => [0.25, 0.5, 0.25, 0.75],
                    _ => [f, alpha * f, 0.7 - f, alpha],
                }
            })
            .collect();
        for (space, wide, linear_exr, bpp) in [
            ("srgb", true, false, 8),
            ("rec709", false, false, 4),
            ("gray-g22", true, false, 4),
            ("gray-linear", false, false, 2),
            ("acescg", true, true, 16),
        ] {
            let encoder = Encoder {
                transfer: WorkingTransfer::new(space),
                gray: gray_space(space),
                linear_exr,
                wide,
            };
            let mut reference = vec![0xcd; width * height * bpp];
            let mut actual = reference.clone();
            for row in 0..height {
                for x in 0..cols {
                    let src = (side - 1 - (top + row)) * side + left + x;
                    let dst = ((row * width) + offset + x) * bpp;
                    encoder.store(pixels[src], &mut reference[dst..dst + bpp]);
                }
            }
            encoder.write_tile(&pixels, [side, left, top], &mut actual, [width, offset, cols], bpp);
            assert!(actual == reference, "in {space}");
        }
    }

    #[test]
    fn one_pixel_material_strips_keep_native_coverage_in_both_axes_after_resize() {
        // Top edge at 2047 on the editing grid, with two samples per unit.
        for (size, rect, expected, shape) in [
            ([8192, 1], [0., 2047., 4096., 2047.5], [255, 0, 0, 255], [256, 1]),
            ([1, 8192], [2047., 0., 2047.5, 4096.], [255, 0, 0, 128], [1, 256]),
        ] {
            let [w, h] = size;
            let mut board = json!({
                "width": w, "height": h, "colorSpace": "srgb",
                "layers": [{"kind":"pixel","id":"strip","visible":true,"opacity":1,"maskEnabled":false,
                    "strokes":[{"uv":true,"rect":rect.map(|n| n / 4096.),
                        "opacity":if w == 1 {0.5} else {1.0}, "color":"#ff0000", "erase":false}]}]
            });
            for side in [8192, 4096] {
                board["width"] = json!(w.min(side));
                board["height"] = json!(h.min(side));
                let docs = HashMap::from([("strip".to_owned(), board.clone())]);
                let raster = texture("strip", &docs, &IndexMap::new(), 256).unwrap();
                assert_eq!(raster.size, shape);
                for pixel in raster.pixels {
                    assert_eq!(pixel, expected);
                }
                board["frame"] = json!(default_frame(w as f64, h as f64));
            }
        }
    }
}
