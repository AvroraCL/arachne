//! Interchange of raster layers, clipping and groups in RGB Photoshop
//! documents. Decode one scanline at a time in the short-lived intake process.
use super::{check_size, Layer, Result, Stack, MAX_DEPTH, MAX_LAYERS, MAX_PIXELS};
use crate::document_png;
use ag_psd::{
    psd::{BlendMode, Layer as Source, LayerAdditionalInfo, Psd, ReadOptions, WriteOptions},
    PixelData,
};
use std::{
    fs::{self, File},
    io::{BufWriter, Write},
    path::Path,
};
mod composite;
mod plane;
mod reader;
mod resources;
mod samples;
use super::Mask;
#[cfg(test)]
mod tests;

const BLENDS: &[(&str, BlendMode)] = &[
    ("normal", BlendMode::Normal),
    ("passThrough", BlendMode::PassThrough),
    ("multiply", BlendMode::Multiply),
    ("screen", BlendMode::Screen),
    ("overlay", BlendMode::Overlay),
    ("hardLight", BlendMode::HardLight),
    ("softLight", BlendMode::SoftLight),
    ("darken", BlendMode::Darken),
    ("lighten", BlendMode::Lighten),
    ("colorBurn", BlendMode::ColorBurn),
    ("colorDodge", BlendMode::ColorDodge),
    ("linearBurn", BlendMode::LinearBurn),
    ("linearDodge", BlendMode::LinearDodge),
    ("difference", BlendMode::Difference),
    ("exclusion", BlendMode::Exclusion),
    ("subtract", BlendMode::Subtract),
    ("divide", BlendMode::Divide),
    ("color", BlendMode::Color),
    ("luminosity", BlendMode::Luminosity),
    ("hue", BlendMode::Hue),
    ("saturation", BlendMode::Saturation),
];

fn bitmap(path: &Path, crop: bool) -> Result<(i32, i32, PixelData)> {
    let mut reader = document_png::open_raster(path)?;
    let (w, h) = reader.info().size();
    check_size(w, h)?;
    let mut pixels = document_png::read_png_rgba(&mut reader, false)?;
    let width = w as usize;
    if !crop {
        return Ok((
            0,
            0,
            PixelData {
                width: w,
                height: h,
                data: pixels.into_flattened(),
            },
        ));
    }
    // Trimming before handing pixels to the writer saves a full canvas per
    // small element. Keep an explicit transparent pixel for an empty layer.
    let (mut x0, mut y0, mut x1, mut y1) = (width, h as usize, 0, 0);
    for (y, row) in pixels.chunks_exact(width).enumerate() {
        if let Some(left) = row.iter().position(|p| p[3] != 0) {
            x0 = x0.min(left);
            y0 = y0.min(y);
            x1 = x1.max(row.iter().rposition(|p| p[3] != 0).unwrap() + 1);
            y1 = y + 1;
        }
    }
    if x1 == 0 {
        return Ok((
            0,
            0,
            PixelData {
                width: 1,
                height: 1,
                data: vec![0; 4],
            },
        ));
    }
    let (w, h) = (x1 - x0, y1 - y0);
    if w != width || h * width != pixels.len() {
        for y in 0..h {
            let start = (y0 + y) * width + x0;
            pixels.copy_within(start..start + w, y * w);
        }
        pixels.truncate(w * h);
        pixels.shrink_to_fit();
    }
    Ok((
        x0 as i32,
        y0 as i32,
        PixelData {
            width: w as u32,
            height: h as u32,
            data: pixels.into_flattened(),
        },
    ))
}

fn records(dir: &Path, layers: &[Layer], spaces: &mut Vec<bool>) -> Result<Vec<Source>> {
    layers
        .iter()
        .map(|l| {
            let mode = BLENDS
                .iter()
                .find(|(key, _)| *key == l.blend)
                .ok_or("PSD 不支持此图层混合模式")?
                .1;
            spaces.push(l.srgb_blend);
            let mut record = Source {
                additional_info: LayerAdditionalInfo {
                    name: Some(l.name.clone()),
                    id: Some(spaces.len() as f64),
                    ..Default::default()
                },
                hidden: Some(!l.visible),
                opacity: Some(l.opacity),
                clipping: Some(l.clipped),
                blend_mode: Some(mode),
                ..Default::default()
            };
            if let Some(mask) = &l.mask {
                let (_, _, data) = bitmap(&dir.join(&mask.file), false)?;
                record.additional_info.mask = Some(ag_psd::psd::LayerMaskData {
                    top: Some(f64::from(mask.y)),
                    left: Some(f64::from(mask.x)),
                    disabled: Some(!mask.enabled),
                    default_color: Some(if mask.base < 0.5 { 0.0 } else { 255.0 }),
                    user_mask_density: (mask.density != 1.0).then_some(mask.density),
                    user_mask_feather: (mask.feather != 0.0).then_some(mask.feather),
                    image_data: Some(data),
                    ..Default::default()
                });
            }
            if let Some(children) = &l.children {
                record.children = Some(records(dir, children, spaces)?);
                record.opened = Some(true);
            } else {
                let (x, y, data) =
                    bitmap(&dir.join(l.file.as_deref().ok_or("找不到图层文件")?), true)?;
                record.left = Some(f64::from(l.x + x));
                record.top = Some(f64::from(l.y + y));
                record.image_data = Some(data);
            }
            Ok(record)
        })
        .collect()
}

pub(super) fn write(stack: &Stack, dir: &Path, output: &Path) -> Result<()> {
    let mut spaces = Vec::new();
    let children = records(dir, &stack.layers, &mut spaces)?;
    let psd = Psd {
        width: f64::from(stack.width),
        height: f64::from(stack.height),
        image_data: Some(bitmap(&dir.join("merged.png"), false)?.2),
        children: Some(children),
        image_resources: Some(ag_psd::psd::ImageResources {
            xmp_metadata: resources::blend_xmp(&spaces),
            ..Default::default()
        }),
        ..Default::default()
    };
    let bytes = ag_psd::write_psd(
        &psd,
        &WriteOptions {
            no_background: Some(true),
            compress: Some(true),
            ..Default::default()
        },
    );
    drop(psd);
    resources::with_profile(&bytes, BufWriter::new(File::create_new(output)?))
}

#[cfg(test)]
fn read(source: &Path, dir: &Path, warnings: &mut Vec<String>) -> Result<Stack> {
    open(source, dir, warnings, false)
}

#[cfg(test)]
fn open(source: &Path, dir: &Path, warnings: &mut Vec<String>, merged: bool) -> Result<Stack> {
    open_in_space(source, dir, warnings, merged, "srgb")
}

pub(super) fn open_in_space(
    source: &Path,
    dir: &Path,
    warnings: &mut Vec<String>,
    merged: bool,
    working: &str,
) -> Result<Stack> {
    let mut bytes = fs::read(source)?;
    if bytes.len() < 30 || bytes.get(..6) != Some(b"8BPS\0\x01") {
        return Err("请提供有效的 PSD 文件，暂不支持大型 PSB".into());
    }
    if !matches!(bytes[22..26], [0, 8 | 16, 0, 3]) {
        return Err("请先保存为 RGB 模式的 8 位或 16 位 PSD 副本".into());
    }
    let bit_depth = bytes[23];
    let height = u32::from_be_bytes(bytes[14..18].try_into()?);
    let width = u32::from_be_bytes(bytes[18..22].try_into()?);
    check_size(width, height)?;
    let (document, metadata) = resources::prepare(&mut bytes)?;
    let preview = composite::Preview::locate(document, &metadata);
    let mut decoder = reader::Decoder::new(dir, &metadata, warnings, working, bit_depth == 16);
    if merged {
        let data = preview?.decode(width, height)?;
        return Ok(Stack {
            bit_depth,
            width,
            height,
            layers: vec![Layer::composite(decoder.save(data)?)],
        });
    }
    let psd = ag_psd::read_psd(
        document,
        &ReadOptions {
            use_raw_data: Some(true),
            skip_thumbnail: Some(true),
            skip_linked_files_data: Some(true),
            skip_composite_image_data: Some(true),
            strict: Some(true),
            total_memory_limit: Some(512 << 20),
            ..Default::default()
        },
    )?;
    let resolved = psd.children.as_deref().unwrap_or_default();
    let layers = if resolved.is_empty() {
        drop(psd);
        let data = preview?.decode(width, height)?;
        vec![decoder.composite(data)?]
    } else {
        let available = preview.is_ok();
        drop(preview);
        drop(bytes);
        decoder
            .layers(resolved, 0)
            .map_err(|e| if available { e } else { super::no_composite(e) })?
    };
    Ok(Stack {
        bit_depth,
        width,
        height,
        layers,
    })
}
