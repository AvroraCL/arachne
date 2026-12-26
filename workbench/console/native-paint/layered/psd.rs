//! Interchange of raster layers, clipping and groups in RGB Photoshop
//! documents. Decode one scanline at a time in the short-lived intake process.
use super::{check_size, Layer, Result, Stack, MAX_DEPTH, MAX_LAYERS, MAX_PIXELS};
use crate::document_png;
use ag_psd::{
    psd::{BlendMode, Layer as Source, LayerAdditionalInfo, Psd, ReadOptions, WriteOptions},
    PixelData,
};
#[cfg(test)]
use std::io::Write;
use std::{fs, path::Path};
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

mod encoded;
mod output;
pub(super) use output::write;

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
