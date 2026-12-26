// High resolution documents keep the editable stroke coordinates and rasterize
// directly at the delivery density. No 8-bit staging image for 16-bit PNGs.
use super::*;
use crate::document_png::{document_png_info, working_png_tags};
use crate::icc::{profile, profile_bytes};
use crate::transfer::gray_space;
use lcms2::{Flags, Intent, PixelFormat, Transform};
use std::io::Write;

struct Encoder {
    transfer: WorkingTransfer,
    gray: bool,
    wide: bool,
}
impl Encoder {
    fn store(&self, px: Pixel, out: &mut [u8]) {
        let a = px[3].clamp(0., 1.);
        let [r, g, b] = if a > 0. {
            self.transfer.encode([px[0] / a, px[1] / a, px[2] / a])
        } else {
            [0.; 3]
        };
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
    let mut renderer = embedded::Renderer::new(&input.embedded_documents, &input.assets);
    let raw = renderer.prepare_document(&input.image_document_id)?;
    let document = Document::deserialize(raw)?;
    let ([w, h], bounds) = document.canvas()?;
    if !wide && w.max(h) <= EDITING_SIDE {
        return Ok(false);
    }
    let layers = embedded::layers(raw)?;
    let prepared = prepare_layers(layers, document.color_space)?;
    let space = document.color_space;
    let gray = gray_space(space);
    let encoder = Encoder {
        transfer: WorkingTransfer::new(space),
        gray,
        wide,
    };
    let target = target.unwrap_or(space);
    let target_gray = gray_space(target);
    let conversion: Option<Transform<u8, u8>> = if target != space {
        if !wide {
            return Ok(false);
        }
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
    png.set_filter(png::Filter::Sub);
    png.set_deflate_compression(png::DeflateCompression::Level(3));
    let mut writer = png.write_header()?;
    let mut stream = writer.stream_writer()?;
    let bpp = (if wide { 2 } else { 1 }) * (if gray { 2 } else { 4 });
    let mut converted = Vec::new();
    let mut write_rows = |rows: &[u8]| -> std::io::Result<()> {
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
    let density = if w.max(h) > EDITING_SIDE { 2 } else { 1 };
    let [x, y, width, height] = bounds.map(|v| v * density as f64);
    let drawn: Vec<_> = crate::document_stack::drawn_layers(&prepared)
        .map(|index| &layers[index])
        .collect();
    let sources: Vec<_> = drawn
        .iter()
        .filter(|l| l["kind"] == "image" && l["asset"].is_string())
        .collect();
    let local = sources.len() <= 1
        && width == w as f64
        && height == h as f64
        && x.fract() == 0.
        && y.fract() == 0.
        && drawn.iter().all(|l| {
            l["raster"].is_null()
                && l["styles"].is_null()
                && l["warp"].is_null()
                && l["edgeDecontaminate"].is_null()
        })
        && padded_window([0, 0, 512], layers, &prepared) == Some([0, 0, 512]);
    if local {
        const TILE: usize = 512;
        let res = EDITING_SIDE * density;
        let cached = if let Some(l) = sources.first() {
            let path = input
                .assets
                .get(l["asset"].as_str().ok_or("图像素材缺失")?)
                .ok_or("图像素材缺失")?;
            let (size, pixels) = document_raster_plane(path, space, !l["text"].is_null(), None)?;
            Some(CachedImage {
                id: l["id"].as_str().ok_or("图层编号缺失")?.to_owned(),
                size,
                pixels,
            })
        } else {
            None
        };
        let masks = std::cell::RefCell::new(crate::feather_mask::BitmapCache::new());
        let mut canvas = Canvas {
            image_cache: cached.as_ref(),
            mask_cache: Some(&masks),
            tile_cache: None,
            grid: [TILE, res, 0, 0],
            window: None,
            space,
            transfer: WorkingTransfer::new(space),
            assets: &input.assets,
            embedded: renderer.prepare(drawn, space)?,
        };
        let mut scratch = DrawingScratch::anonymous(TILE * TILE)?;
        let mut rows = vec![0; TILE * w * bpp];
        for row in (0..h).step_by(TILE) {
            let n = TILE.min(h - row);
            let top = (y as usize + row).min(res - TILE);
            for col in (0..w).step_by(TILE) {
                let left = (x as usize + col).min(res - TILE);
                canvas.grid = [TILE, res, left, res - top - TILE];
                let pixels = scratch.pixels();
                pixels.fill([0.; 4]);
                canvas.composite(layers, &prepared, pixels)?;
                for j in 0..n {
                    let src = (TILE - 1 - (y as usize + row + j - top)) * TILE
                        + (x as usize + col - left);
                    let dst = (j * w + col) * bpp;
                    for (i, output) in rows[dst..dst + bpp * TILE.min(w - col)]
                        .chunks_exact_mut(bpp)
                        .enumerate()
                    {
                        encoder.store(pixels[src + i], output);
                    }
                }
            }
            write_rows(&rows[..n * w * bpp])?;
        }
    } else {
        // Spatial effects and raster checkpoints require global neighborhoods.
        render(
            &mut renderer,
            raw,
            OutputFrame::Canvas,
            |px, side, frame, _| {
                encode_region(
                    px,
                    side,
                    frame,
                    [0, 0, w, h],
                    &encoder,
                    bpp,
                    &mut write_rows,
                )?;
                Ok(())
            },
        )?;
    }
    stream.finish()?;
    writer.finish()?;
    Ok(true)
}

// The eyedropper and PNG export must use the same reconstruction filter for
// fractional frames. Only encode the requested rows and columns.
fn encode_region(
    px: &[Pixel],
    side: usize,
    frame: &PreviewFrame,
    [x, y, width, height]: [usize; 4],
    encoder: &Encoder,
    bpp: usize,
    mut write_row: impl FnMut(&[u8]) -> std::io::Result<()>,
) -> Result<()> {
    let mut row = vec![0; width * bpp];
    let [w, h] = frame.target;
    let [l, t] = frame.origin;
    let [a, b, c, d] = frame.region;
    for j in y..y + height {
        let sy = ((j as f32 + 0.5) * (d - b) / h as f32 + b - 0.5)
            .clamp(0., (frame.shape[1] - 1) as f32);
        let i0 = side - 1 - t - sy as usize;
        let i1 = if sy as usize + 1 < frame.shape[1] {
            i0 - 1
        } else {
            i0
        };
        for (i, out) in row.chunks_exact_mut(bpp).enumerate() {
            let i = i + x;
            let sx = ((i as f32 + 0.5) * (c - a) / w as f32 + a - 0.5)
                .clamp(0., (frame.shape[0] - 1) as f32);
            let x0 = sx as usize;
            let x1 = (x0 + 1).min(frame.shape[0] - 1);
            let sample = |r: usize, k: usize| {
                px[r * side + l + x0][k] * (1. - sx.fract()) + px[r * side + l + x1][k] * sx.fract()
            };
            encoder.store(
                std::array::from_fn(|k| {
                    sample(i0, k) * (1. - sy.fract()) + sample(i1, k) * sy.fract()
                }),
                out,
            );
        }
        write_row(&row)?;
    }

    Ok(())
}

// Explicit samples only. Zoom previews must never trigger a full composition.
pub(crate) fn sample(input: &DocumentInput, region: [usize; 4], mut out: impl Write) -> Result<()> {
    render_document(
        &input.image_document_id,
        &input.embedded_documents,
        &input.assets,
        OutputFrame::Canvas,
        |pixels, side, frame, space| {
            let [x, y, w, h] = region;
            if !(1..=101).contains(&w)
                || !(1..=101).contains(&h)
                || x.saturating_add(w) > frame.target[0]
                || y.saturating_add(h) > frame.target[1]
            {
                return Err("原生取样范围无效".into());
            }
            let encoder = Encoder {
                transfer: WorkingTransfer::new(space),
                gray: false,
                wide: false,
            };
            out.write_all(b"N")?;
            encode_region(pixels, side, frame, region, &encoder, 4, |row| {
                out.write_all(row)
            })
        },
    )
}
