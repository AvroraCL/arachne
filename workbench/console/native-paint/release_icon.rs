//! Build the Windows release icon from the bundled brand PNG.

use crate::bicubic_resize::{fit_square, lanczos_rgba, premultiply, unpremultiply};
use crate::document_png::{encode, open_raster, read_png_rgba};
use png::{ColorType, Info};
use std::fs::File;
use std::io::{BufWriter, Write};
use std::path::Path;

const SIZES: [usize; 7] = [16, 24, 32, 48, 64, 128, 256];

pub fn write_release_ico(
    source: &Path,
    destination: &Path,
) -> Result<(), Box<dyn std::error::Error>> {
    encode_icon(source, destination, false)
}

pub fn write_desktop_ico(source: &Path, destination: &Path) -> Result<(), Box<dyn std::error::Error>> {
    encode_icon(source, destination, true)
}

fn encode_icon(source: &Path, destination: &Path, desktop: bool) -> Result<(), Box<dyn std::error::Error>> {
    let mut image = open_raster(source)?;
    let info = image.info();
    let shape =
        crate::glb_image::checked_size(info.width, info.height).map_err(|_| "图标源 PNG 太大")?;
    let [width, height] = shape;
    let targets: Vec<_> = if desktop {
        [16, 20, 24, 28, 32, 36, 40, 48, 64, 128, 256].map(|side| [side, side]).to_vec()
    } else if width.min(height) < SIZES[0] && width.max(height) <= 256 {
        vec![shape]
    } else {
        SIZES
            .into_iter()
            .filter(|&side| side <= width.min(height))
            .map(|side| fit_square(shape, side))
            .collect()
    };
    if targets.is_empty() {
        return Err("图标源 PNG 的尺寸无法生成 Windows 图标".into());
    }
    let profile = match info.color_type {
        ColorType::Rgb | ColorType::Rgba | ColorType::Indexed => info.icc_profile.clone(),
        _ => None,
    };
    let pixels = read_png_rgba(&mut image, true)?;
    let premultiplied: Vec<_> = pixels.iter().copied().map(premultiply).collect();
    let full = [0.0, 0.0, width as f32, height as f32];
    let region = if desktop {
        if width != height { return Err("桌面品牌图标需要正方形源图".into()); }
        // Trim only the common transparent border, preserving the original center and shadow.
        let margin = pixels.iter().enumerate().filter(|(_, p)| p[3] != 0)
            .map(|(i, _)| {
                let (x, y) = (i % width, i / width);
                x.min(y).min(width - 1 - x).min(height - 1 - y)
            }).min().ok_or("桌面品牌图标完全透明")?;
        [margin as f32, margin as f32, (width-margin) as f32, (height-margin) as f32]
    } else { full };
    let mut frames = Vec::with_capacity(targets.len());
    for target @ [w, h] in targets {
        let resized;
        let pixels = if target == shape && region == full {
            &pixels[..]
        } else {
            let mut frame = lanczos_rgba(&premultiplied, shape, target, region);
            frame
                .iter_mut()
                .for_each(|pixel| *pixel = unpremultiply(*pixel));
            resized = frame;
            &resized
        };
        let mut info = Info::with_size(w as u32, h as u32);
        info.color_type = ColorType::Rgba;
        info.icc_profile = profile.clone();
        let frame = encode(info, false, |y| pixels[y * w..(y + 1) * w].as_flattened())?;
        frames.push((target, frame));
    }

    let mut output = BufWriter::new(File::create(destination)?);
    output.write_all(&[0, 0, 1, 0])?; // ICONDIR, type 1 (icon)
    output.write_all(&(frames.len() as u16).to_le_bytes())?;
    let mut offset = 6 + 16 * frames.len() as u32;
    for ([width, height], frame) in &frames {
        // ICO stores a 256px dimension as zero. These PNG frames contain their alpha mask.
        output.write_all(&[*width as u8, *height as u8, 0, 0, 0, 0, 32, 0])?;
        let length = frame.len() as u32;
        output.write_all(&length.to_le_bytes())?;
        output.write_all(&offset.to_le_bytes())?;
        offset += length;
    }
    for (_, frame) in frames {
        output.write_all(&frame)?;
    }
    output.flush()?;
    Ok(())
}
